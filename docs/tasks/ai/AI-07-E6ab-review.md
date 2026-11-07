# AI-07 E6a + E6b code review (independent, read-only)

Reviewed 2026-10-30. This covers the uncommitted working tree of `/Users/ulasctmac/projects/keyif-ai` (`feature/ai-assistant`, HEAD `1e3f04c`), checked against `AI-07-E6-spec.md` (E6a, E6b, "Eval comparability", "Review resolution") and `AI-07-E6-spec-review.md` (M3 and M6 in particular). `apps/api/src/ai/room-draft/**` and the locale files were out of scope and were not reviewed.

Checks run:
- `pnpm --filter @keyif/api exec vitest run src/ai`: 40 files, **619 passed**.
- `pnpm --filter @keyif/web exec vitest run src/editor/ai`: 5 files, **73 passed**.
- `tsc --noEmit -p apps/api/tsconfig.json`: **clean**. This config includes `test/**`, so the harness is type-checked too.

No edits, commits, installs, stashes or API calls were made.

Severity: **B** = blocker, **S** = should fix (before the part's acceptance runs), **N** = nit or consider.

---

## E6a: eval instrument, renderer, hard probes

**Verdict: approve with changes.** There are no blockers. The renderer, the metrics and the hard-probe plumbing match the spec. E6a can be committed on its own, before E6b: the harness types the observer port locally, so it compiles and passes tests without E6b. Fix A1–A3 before the first E6b acceptance run uses `AI_EVAL_COMPARE_RUN` / `AI_EVAL_ANCHOR_RUN` or a resumed hard run.

What is good:
- **Legend.** `categorySymbols` is deterministic and unique. It skips `.`, space, `D` and `W`. The legend sits inside the grid block, so truncation spares it before the items.
- **Accent walls.** They appear in FINISHES with their compass direction, and there is a guard for an out-of-range wall index.
- **Render version.** `render.v2` is written to `judge.meta.json`, and a test pins it.
- **`relationDropRate`.** It comes from the observer counts, not from the capped `warnings` (this was M3c). Its denominator counts A5 items only, and the report prints the note that it shrinks after E6c (M3d).
- **Hard cells stay out of the acceptance math.** They are hard-excluded from `scored` (`run-cell.ts:173`), and `compareRuns` filters split `hard`. So a hard cell can never enter `pairedDifference`, the noise estimate, or the acceptance math (S8).
- **Older receipts.** Cells and cores written before E6a read as zeros, and tests cover this.

| # | Sev | File:line | Finding |
| --- | --- | --- | --- |
| A1 | S | `test/live/eval/aggregate.ts:182`, `eval.live.ts:166` | **`compareRuns` does not check that the two runs are comparable.** It pairs by `briefId\|templateKey` and never checks the baseline run's mode, `catalogue.hash`, `briefsHash`, model, or `comparable` flag. A propose run can therefore be "compared" with a candidates-mode run, or with a run whose `briefs.json` content differs under the same ids, and the report prints a confident Δ/σΔ. There is a second problem: `readCells` returns `[]` for a missing file, so a mistyped `AI_EVAL_*_RUN` id produces `n=0, non-inferior: NO` instead of an error. M6 acceptance depends on these numbers. Fix: load the baseline's `results.json`, refuse (or loudly mark) a mismatch in mode, catalogue hash, briefs hash or model, or a baseline with `comparable: false`, and throw when the cells file is missing. `config.hash` is legitimately different, because the anchor is a different code state. |
| A2 | S | `config-hash.ts:11` (`DIFF_PATHS`), `briefs.ts` `loadHardBriefs`, `seed-catalogue.ts` `hardRooms` | **The hard-probe content is in no hash.** `hard-briefs.json` and `hard-rooms/*.json` live under `test/live/eval`, outside `DIFF_PATHS`, and `config.briefsHash` covers only `briefs.json`. This does **not** let hard cells be paired in the acceptance math (they are filtered out, see above). It does break two things. First, resuming a hard run with the same `AI_EVAL_RUN_ID` after editing a hard brief or room reuses the old cells, because `cellKey` is unchanged. Second, the before/after hard runs of a part carry no record of which probe set they used. Fix: add `hardProbesHash = hashOf({ briefs: loadHardBriefs(), rooms: hardRooms() })`, fold it into `config.hash` when `matrix === 'hard'`, and write it into `results.json` `config`. |
| A3 | S | `eval.live.ts:110`, `seed-catalogue.ts` `evalRooms` | **The eval database is checked only against the catalogue hash, not the rooms.** An eval database seeded before E6a has no hard rooms. `DesignsService.evaluate` does `room.findUniqueOrThrow` (`designs.service.ts:457`), so every hard cell pays for A1/A4/A5 and then fails at evaluate. If a hard-room file is edited later, the pipeline uses the file's document while validation uses the stale database copy. Fix: preflight that every `evalRooms()` id exists in the database with an equal `document` (or store a rooms hash next to `CATALOGUE_HASH_KEY`), and fail with "run eval:db" before any paid call. |
| A4 | N | `run-cell.ts:98`, `recorder.ts:33` | `RelationStatsView` duplicates `RelationStats`, and the ports use an intersection type. Both are fine for committing E6a before E6b. After E6b lands, import `RelationStats` from `pipeline.ts` and drop the intersection, so that a new stats field becomes a compile error instead of silent drift. |
| A5 | N | `eval-run-cell.spec.ts:134` | The hard-cell test asserts `truncated` and `retried` but not `a5Items > 0`, so it does not prove that the observer is wired through `runCell`. With E6b present, add `expect(out.cell.relations!.a5Items).toBeGreaterThan(0)` (or a dedicated test). |
| A6 | N | `aggregate.ts:150` (`dropRate`) | The numerator can double-count one item. An item whose first relation was kept but trimmed, and whose duplicate was dropped, counts twice. An unknown-alias drop (`nullItemDrops`) for an item the model therefore "forgot" also counts twice. This makes the guard conservative, not lenient, so it is acceptable. Note it in the report legend or the experiments doc. |
| A7 | N | `render-proposal.ts` `categorySymbols` | The `'?'` fallback could repeat after 62 categories. That cannot happen in practice (at most 64 items). A comment would do. |
| A8 | N | `eval.live.ts` `wantRender` | Hard cells are rendered (good, for the judge). There is no judge-merge guard that refuses mixing `render.v1` and `render.v2` outboxes. The spec only asks for the meta field, so this is optional. |

Deviations judged:
- **Hard probes built from the scratchpad drafts: accepted.** The documents parse, are `CONFIGURATOR_*` sources (valid `RoomSource` values) and keep their 1.2 m windows (pinned by a test), and h1 has its column.
- **`band.min` 0 and 600-character text: accepted.** They are confined to `HardBriefSchema`, and the core schema is untouched.
- **Hard cells never scored: accepted.** This is exactly S8.
- **Hard-briefs hash not in `config.hash`: not accepted as is.** See A2. It causes no acceptance-math contamination, but it causes resume and provenance problems.
- **`AI_EVAL_COMPARE_RUN` / `AI_EVAL_ANCHOR_RUN`: accepted as the M6 mechanism**, subject to A1.

---

## E6b: tolerant relations parsing

**Verdict: approve with changes.** There are no blockers. The parser follows the spec's steps 1–7, the provider schemas and prefix are unchanged (1 union / 10 optional, still asserted), and the response contract stays compatible:
- `warnings[].code` is `z.string()` with no count limit (`propose.types.ts:71`).
- The web parses it as a string with defaults (`ai.api.ts:180`) and reads only `REPAIR_SKIPPED` (`AiReview.tsx:352`).
- The web AI tests pass.

The M3 points hold:
- **Usability.** It counts only relations that keep model content (`relations.ts:187`). A model-sent bare `{ item }` counts as usable.
- **Stats.** They come from the parse, not from warnings (`pipeline.ts:548`).
- **Repair.** It never fails, and a repair entry trimmed to `{ item }` cannot erase the A5 relation (`pipeline.ts:590`).
- **Neutralisation.** It maps a zod path to an alias through the translated request id (`pipeline.ts:172`).

| # | Sev | File:line | Finding |
| --- | --- | --- | --- |
| B1 | S | `pipeline.spec.ts:604` | **The finding-2 mechanism is still unconfirmed.** The spot/`onWindow` test uses `avize-sarkit`, whose allowed anchors are `['CEILING']`. Before E6b, that path ended `ANCHOR_NOT_ALLOWED`. It did not hang the light on the wall. The eval fixture's `spot` rows are also CEILING-only (`allowedAnchors` absent → `[CEILING]`). So the h1 symptom (`WALL_ITEM_DETACHED` on a spot) cannot come from this path unless the live product allowed WALL. The spec asked to confirm the cause "by replaying the stored h1 relations". The substitute test is valid for what it pins (trim, then CEILING placement), and the parser unit test covers `['CEILING','WALL']` with `onWindow` + `above`. Do one of two things. Either add a pipeline case with a CEILING+WALL ceiling fixture given `onWindow` alone (it must end CEILING, not WALL), or replay the stored h1 relations (aliases only). Then record in the E6b experiment row whether finding 2 is explained or carried into E6c. |
| B2 | S | `relations.ts:187`, `pipeline.ts:548` | **Blind spot: bare relations.** A model-sent bare `{ item }` counts as usable and adds nothing to dropped, trimmed or forgotten. So a prompt or schema regression that makes Haiku answer every item as `{ item }` passes the 50 % rule **and** shows `relationDropRate = 0`. The old parser accepted this too, so it is not a new hole, but the new guard cannot see it, and "tolerance hides regressions" is the spec's first risk. Fix: add a `bare` count (relations the model sent with no fields) to `RelationStats`, `CellRelations` and the report, and record its rate next to `relationDropRate`. It need not be a gate. |
| B3 | N | `relations.ts:187-190` | **Behaviour change: forgotten items now count against usability.** An answer that names only 2 of 6 items (all valid) now throws and uses the retry. Before E6b it passed, and the server defaulted the rest. This matches spec step 7 and acceptance item 2 ("fewer than half of the items get a usable relation"), so it is consistent. It does contradict the pipeline-test wording "unchanged policy". Confirm that it is intended, and add one parser test ("2 of 6 named, all valid → throws") so the choice is pinned. |
| B4 | N | `relations.ts:134`, `pipeline.ts:736` | A `DUPLICATE` drop puts the item into `RELATION_DROPPED` even though its first relation was applied. The pipeline test codifies this. It is harmless (diagnostics only), but the warning text "relation discarded" is misleading for that item. Consider leaving duplicates out of the warning, or say so in the warning-code doc. |
| B5 | N | `pipeline.ts:172-195` | `conformRelations` neutralises after the usability check and does not re-check it. It also pushes a `trimmed` entry with `fields: []` when the relation was already bare. Both are only reachable if the parser misses an AI-03 refinement, which it should not (self-reference, positional conflict and wall conflict are all handled). Either re-run the usability count after neutralisation, or add a comment that it is unreachable by construction. |
| B6 | N | `relations.ts:49` | `checkRelationAliases` now has no production caller (only `stages.spec.ts`), and its rules are duplicated field by field inside the tolerant parser. The spec said it "stays exported for the repair-line builder", but that builder does not use it. Delete it, or have both the parser and the strict check share one rule table, so the two cannot drift. |
| B7 | N | `pipeline.ts:548` | The observer is called unguarded. A throwing observer would fail a production proposal. Today it is harness-only and the production port is unset, so wrapping it in `try { } catch { }` is cheap insurance. |

Deviations judged:
- **`relationsParser` replaced by `relationsParserTolerant`: accepted.** The A5 and repair paths both use it, there are no remaining production imports of the old parser, and `tsc` is clean.
- **Self-reference rule before the conflict rule: accepted, and it is better than the spec order.** Take `{ above: self, beside: b }`. Under the spec order, priority keeps `above`, drops `beside`, and then the self-reference rule removes `above`, leaving nothing. Under the implemented order, `beside` survives. The result still always passes `LayoutRelationsSchema`. Update the spec's step 5 wording to match.
- **Spot/onWindow test uses `avize-sarkit`: accepted only as a substitute.** See B1. The fixture world has no `spot` product.
- **Observer via a typed ports variable: accepted.** It enables a separate E6a commit (see A4 for the cleanup).

Tests are meaningful. Every spec-listed parser case is present, including:
- 3 of 6 dropped returns, and 4 of 6 throws;
- 6 of 6 emptied by `UNKNOWN_REF` throws;
- bare relations count as usable;
- `OVER_LIMIT`;
- compatibility before conflict;
- an all-valid answer returns its input unchanged (regression).

Pipeline tests cover no retry plus the observer counts, a majority-unusable answer reaching `RETRIES_EXHAUSTED` with two calls, the repair-emptied case against the bare case, and the zod-path mapping. The existing duplicate test was correctly changed from "rejects" to "drops".

Determinism: the parser walks elements in order, `Set`/`Map` insertion order is stable, and the warning ids are de-duplicated in order. No source of non-determinism was found.

---

## Blocking items

None in E6a or E6b. Before the E6b acceptance runs, fix:
- **A1:** `compareRuns` comparability check.
- **A2:** hard-probe hash.
- **A3:** eval database rooms preflight.
- **B1:** confirm or re-scope the finding-2 mechanism.
- **B2:** `bare` count.
