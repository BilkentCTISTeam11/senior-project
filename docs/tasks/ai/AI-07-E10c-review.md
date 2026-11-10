# AI-07 E10c independent code and security review

Scope: uncommitted diff on `feature/ai-assistant` over `abe2118c` (14 files under `apps/api/src/ai` and `apps/api/test/live`),
against `AI-07-E10-spec.md` 4.1 (with sections 3, 7, 11) and `AI-07-E10-spec-review.md` finding 10 / Q4 / Q5. Validation doc:
`AI-07-E10c-validation.md`. Reviewer: independent Claude sub-agent (code + security), read-only.

Evidence: `pnpm --config.verify-deps-before-run=false --filter @keyif/api exec vitest run src/ai` -> 44 files, 769 tests passed
(matches the validation doc). `tsc` and the replay gate were not re-run by this review.

## Verdict

**Approve with minor changes.** There are no blockers. The logging path is value-free by construction, and a regex re-check
backs that up. `issues` cannot reach the database. The small-set rule matches spec 4.1.3 and the architect's Q5. The findings
below are about tests that do not fully assert what they claim, plus two Low observability and housekeeping points. None of them
changes runtime behaviour.

## Security (value-freeness): verified

- `RelationsUnusableError` (`stages/relations.ts:97-109`) stores only `codes`. It does not keep a reference to the parse
  object, so no alias, `dropped[].item` or `trimmed[].item` survives on the error, its `stack` or any serialisation of it.
  `stack` carries only the fixed message.
- The codes are built from `DropCode` values (typed, closed), `RELATION_KEYS` field names and the literal `forgotten`. Any
  field not in `RELATION_KEYS` becomes `?` (`:104`). This covers the only model-controlled string that reaches `trimmed[].fields`,
  the invented-key `bad.push(key)` at `:160-162`. `conformRelations`' SHAPE re-trim (`pipeline.ts:251-253`) runs after a
  successful parse, so the error never sees it.
- `parseFailureIssues` (`ai-parse-diagnostics.ts:42,52-55`) checks each code again against an anchored regex built from the
  same closed lists: `^( … | … | forgotten)$`, with the alternation fully grouped and `\?` escaped. `RELATION_KEYS` are plain
  identifiers, so building the regex from them cannot inject anything. A forged code becomes `$:relations:?`. A forged message
  falls through to `$:custom` (the `PARSE_FAILURE_MESSAGES` check) or `$:message:relations unusable` with no codes. The cap is
  applied to the whole list.
- There is no import cycle: `relations.ts` imports only zod, `provider-schema` and `common` (which imports `ai.types` as a type
  only). So the module-level `RELATION_CODE` cannot see an undefined `RELATION_KEYS`.
- The DB path is safe. `AiUsageService.insert` (`ai-usage.service.ts:110-125`) lists its columns explicitly. `operationUsage`
  (`:34-37`) selects explicitly, so DB rows never carry `issues`. Only `RecordingUsage` (`test/live/live-support.ts:37`) fills
  it, and `ledgerStats` (`score.ts:228-231`) copies it only when it is non-empty. HTTP is unchanged: `toAiHttpException` maps
  the code only (`ai.errors.ts:22-27`).
- The production log (`ai.client.ts:182`) already logged `issues`. It now also logs the relation codes, which are value-free.
- The P0 output (`out/e10c-diag/cells.jsonl`, gitignored by `apps/api/.gitignore:1`) shows exactly
  `["$:message:relations unusable","$:relations:forgotten","$:relations:trim:zone:SHAPE"]`.

## Correctness: verified

- **Small-set rule.** `a5MinUsableShare(n) = n <= 2 ? 0 : 0.5` (`relations.ts:116-118`), used with `sets.items.size`
  (`pipeline.ts:801`), which equals `a5Instances.length`. With share 0 the check `usable < 0` never fires. A malformed container
  (`Container.parse`, `:132`) still throws, and so does `conformRelations`' `'relations schema'`. Each A5 item that is missing or
  bare becomes `{ item }` in `translate` (`pipeline.ts:940`) and is anchored at `primaryAnchor`. This is how forgotten items in
  large sets and the repair parser (share 0, `:868`) already work. The repair stage still runs for items that fail to place, so
  accepting a stripped answer does not lose the repair round.
- **Could it accept a useless answer, or skip a retry that would help?** Yes, by design. Two items with both relations stripped,
  or `{relations: []}`, now place both items bare instead of retrying. The provider schema keeps `min(1)` (`relations.ts:33`),
  so a structurally empty answer is unlikely. The retry was most likely to help when the model used a wrong alias scheme for
  both items (e.g. `A1`/names, which gives `UNKNOWN_ITEM` x2). The architect accepted this trade (Q5, finding 10), and the
  validation's reach count (21 of 537 cells) bounds it. P0 did not exercise it: c04 passed on the first call 3/3. See
  finding 4 for making it visible.
- **`forgotten` before the throw** (`relations.ts:221-222`) is correct. Assigning it earlier does not change the returned
  parse, and the error copies only the `forgotten` code.
- **Message and back-compat.** The message is still `'relations unusable'`, and the `PARSE_FAILURE_MESSAGES` entry is kept.
  A plain `new Error('relations unusable')` still maps to the message alone (existing spec `ai-parse-diagnostics.spec.ts:49`).
  No production or test code matches on the message text, apart from that set and the specs: `stage-runner.ts:150` branches on
  `error.code === 'AI_INVALID_OUTPUT'`. `RelationsUnusableError extends Error`, so existing `toThrow()` callers still pass.
- **Retry policy.** It is unchanged for 3 or more items. The changed E6b pipeline test checks itself: if the 3-item brief ever
  shrank to 2 items, the answer would be accepted and the `RETRIES_EXHAUSTED` expectation would fail.

## Findings

1. **Low (test claim): the diagnostics fuzz does not put the noise word in reference, zone or opening positions.**
   `ai-parse-diagnostics.spec.ts:67-82`. The comment says "in every position the model controls: keys, references, zones,
   openings". In fact `word` appears only as an invented key's name and value, as an `item` value and as a bare element. The
   reference, zone and opening values are fixed strings (`e9`, `z-nw`, `o7`, `a99`). So noise words such as `z-gizli`, `o9` and
   `e42` are never in the positions they imitate. The output is still value-free, because the vocabulary is closed and
   re-checked. The test just proves less than it says.
   *Fix:* also use `word` as a value: `{ item: 'a1', facing: word, zone: word }`, `{ item: 'a2', onWindow: word, above: word,
   centeredOn: { type: 'item', itemId: word } }`, `{ item: 'a3', under: [word] }`. Keep the existing `not.toContain` loop. Either
   that, or narrow the comment.

2. **Low (test claim): the small-set pipeline test does not check that the stripped items are "placed bare".**
   `pipeline.spec.ts:877-888`. It asserts one relations call, a non-empty `RELATION_TRIMMED` and a valid scene. Those would
   still hold if the stripped items ended up unplaced, or kept a stale relation.
   *Fix:* also assert that both A5 request ids are in `out.aiItemIds` (or in the solver input's placed ids, as the spy at
   `:1008` does). Assert that their translated relation items are bare `{ item }`, or that the solver input relation items for
   them have no operator.

3. **Low (test gap): no test of the cap with real parser output, and the cap drops the most diagnostic codes first.**
   `ai-parse-diagnostics.ts:38-39,54` and `relations.ts:107`. The codes are sorted, so after `$:message:…` the order is
   `drop:*`, then `forgotten`, then `trim:*`. With more than 11 distinct codes (possible for a 14-item c32-like answer), the
   `trim:<field>:<code>` entries are cut first, and those are the ones the E10c diagnosis needs. The cap test uses a
   hand-built error, which is fine for the arithmetic.
   *Fix (optional):* order the codes `forgotten`, `drop:*`, then `trim:*` (or sort `trim:` first). Either way, say in the
   doc comment that the `+N` tail can hide trims. No privacy impact.

4. **Low (observability): an answer accepted only because of the small-set rule cannot be told apart in the eval.**
   `pipeline.ts:801,817-821`. After this change, a 1-2 item answer that would have failed the 0.5 floor is recorded as a
   `success` call with `trimmed`/`forgotten` counts. Nothing marks it as "accepted below the old floor", and that is exactly
   the c04 hypothesis that P0 could not observe.
   *Fix (optional, eval-only):* add `belowFloor: boolean` to `RelationStats` / `observe.relations`, computed as
   `usable < ceil(n * 0.5)` with the parser's own count (the parser could return `usable` on `RelationsParse`). It is $0 and
   lets P1 confirm or refute the hypothesis without another paid diagnostic.

5. **Nit (housekeeping): the untracked `apps/api/test/live/eval/judge-history/` (`e9`, `e9e`) is not part of E10c.**
   Spec 11 commits it with E10a2. Keep it out of the E10c commit: stage the 14 listed files and the two E10c docs only.

6. **Nit: the regex allows `trim:?:<any code>`, although only `trim:?:SHAPE` can be produced.**
   `ai-parse-diagnostics.ts:42`. This does not matter for privacy (it is still a closed vocabulary). If you want the regex to
   mirror the producer exactly, use `trim:(?:<keys>):<codes>|trim:\?:SHAPE`.

## Spec conformance

- 4.1.1 (record, never persisted, `stageCosts[].issues`, cell type): met.
- 4.1.2 (closed vocabulary, sorted and de-duplicated, message unchanged, `$:relations:<entry>`, capped): met. `trim:?:SHAPE`
  is a documented, safe deviation.
- 4.1.3 (≤ 2 items use share 0, a malformed container still throws, larger sets keep 0.5): met. It lives in a helper rather
  than in the parser (documented deviation, fine).
- Tests listed in 4.1: all present. Findings 1-2 tighten two of them.
- Section 7 (logged issues are value-free; `out/` additive only): met (`out/e10c-diag` is a new directory).

## Review fixes (implementation sub-agent, 2026-10-31, $0, uncommitted)

1. **Finding 1 (fuzz):** `ai-parse-diagnostics.spec.ts` now places the noise word as the value of `facing`, `zone`,
   `centeredOn` (zone and item), `above`, `onWindow`, `beside.itemId` and `under[]`, as well as an invented key, its value, an
   `item` and a bare element. The no-leak loop checks `SECRET`, `a77`, `e42`, `o9`, `z-`, `çekmeceli`, `Şifre`, `1234` and
   `ignore`. Every entry after the message must be vocabulary or the `+N` tail, the first one must be a `trim:*`, and a
   `trim:facing:*` must be present.
2. **Finding 2 (pipeline test):** the small-set test uses a layout spy. Each `RELATION_TRIMMED` id (as many as `a5Items`)
   reaches the first solver input as a bare `{ item }` and is in `out.aiItemIds`. The test also asserts `belowFloor: 1`.
3. **Finding 3 (order):** `RelationsUnusableError.codes` now lists `trim:*` first, then `drop:*`, then `forgotten`, each group
   sorted and de-duplicated. The doc comment says the `+N` tail cuts drops and forgotten before any trim. The cap test asserts
   that only trims survive in front of the tail, and the stages test expects the new order.
4. **Finding 4 (observability):** **new** `usableRelations(parse)` in `relations.ts` uses the parser's own step-7 count
   (relations with a model field, plus `bare`). The pipeline applies it to the raw A5 parse before `conformRelations`.
   `RelationStats` and `observe.relations` gain `belowFloor` (1 when `usable < ceil(a5Items x 0.5)` with `a5Items > 0`, else 0).
   It is carried through `RelationStatsView`, `CellRelations.belowFloor?` (absent in older cells) and `cellRelations`
   (default 0). Existing stats assertions were updated, and a `usableRelations` unit test was added.
5. **Finding 5:** `judge-history/` untouched; stage only the E10c files and docs.
6. **Finding 6 (done):** the regex now allows `trim:<RELATION_KEYS>:<DropCode>` and exactly `trim:\?:SHAPE`. The forged-code
   test checks that `trim:?:UNKNOWN_REF` is masked to `?` while `trim:?:SHAPE` passes.

Checks: `vitest run src/ai` (`@keyif/api`) 44 files, **770 passed** (769 + 1 `usableRelations` test); `tsc --noEmit`
`@keyif/api` clean. No paid call; the replay gate was not re-run, because no solver or capture code changed.
