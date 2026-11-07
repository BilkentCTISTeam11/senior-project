# AI-07 E10e-w1 validation: door and window products only when asked

**Spec:** `AI-07-E10e-w-spec.md` (revised after `AI-07-E10e-w-spec-review.md`, see §9).

**Scope:** part w1 only, the server rule. The prompt is unchanged.

**Cost:** $0.
- No provider call was made. Every eval run used `AI_EVAL_CACHE_ONLY=1`, and every cell records 0 calls and 0 tokens.
- The API key was never read or printed. A scan of the new run directories and logs for `sk-ant` found 0 hits.

**Write discipline:**
- Nothing that already existed under `out/` was modified. Only the four new run directories `e10ew-cand-*` were added.
- The brief cache still has 1945 files.
- Not committed.

## 1. What changed

### Production code

| file | change |
| --- | --- |
| `apps/api/src/ai/propose/vocabulary.ts` | `isOpeningCategory(slug)`: the layer is DOOR or WINDOW, which today means `kapi` and `pencere`. |
| `apps/api/src/ai/propose/slots.ts` | See below. |
| `apps/api/src/ai/propose/stages/brief.ts` | `BriefTrimStats.openings`. `trimBrief`'s return type omits `openings`. The prefix is unchanged. |
| `apps/api/src/ai/propose/pipeline.ts` | See below. |

`slots.ts`:
- **The rule.** After the merge, an unnamed door/window slot is skipped. This happens before `NO_WINDOW`, the cap, the quota, id
  minting and expansion. It is silent: the slot is in neither `slots` nor `dropped`.
- New fields:
  - `SlotPlan.omittedOpenings`;
  - `PlanInput.openings?: 'NAMED_ONLY' | 'ALL'` (default `NAMED_ONLY`; `ALL` is for eval legacy matching only).
- `isItemSlot` and the expansion use the helper.

`pipeline.ts`:
- `plan: SlotPlan`.
- `observe.brief` gets `openings`.
- A content-free `AI_OPENINGS_OMITTED` log (F9), written only when something was omitted. Its fields are `count` and an
  approximate `mentionsOpening` boolean.

### Eval tooling

| file | change |
| --- | --- |
| `apps/api/test/live/eval/density-sim.ts` | F1: `briefKeys` registers each brief under two keys, and `metaOf` tries `NAMED_ONLY` then `ALL` per brief. A legacy match sets `SlotMeta.legacyOpenings` and increments `BriefIndex.legacyMatches`. |
| `apps/api/test/live/eval/recorder.ts`, `cell-types.ts` | Optional `briefTrim.openings`. |
| `apps/api/test/live/eval/run-cell.ts` | `EMPTY_PLAN.omittedOpenings: 0`. |

### Tests

New:
- `slots.spec.ts`, 9 tests:
  - the helper;
  - silent removal and the count;
  - a named window is expanded;
  - the merge rescues a named slot;
  - the rule runs before the cap;
  - curtains and blinds are untouched;
  - a cached brief without `named` loses its opening;
  - `ALL` gives the pre-w1 plan;
  - the budget share is rescaled.
- `pipeline.spec.ts`, 4 tests:
  - FULL_ROOM and PICK_ONLY: no query, slot, unplaced row or suggestion, and the count is 1;
  - a named window is filled;
  - a pinned door is untouched.
- `stages.spec.ts`, 1 test (F4): `sha256(briefPrefix())` equals `f02aa39e…c8be`, the e10e hash.
- `eval-layout.spec.ts`, 1 test (F1): a post-w1 capture matches `exact`, and a pre-w1 capture matches `exact` with
  `legacyOpenings`.

Updated (F3):
- **Named openings in the fixtures:**
  - the contract fixture's `pencere` and `kapi`;
  - the shared `eval/support.ts` and local `pipeline.spec.ts` door in `briefOut`;
  - `slots.spec` `:56`/`:96`;
  - the S1 target test;
  - the E6f window brief;
  - `eval-score.spec`.
- **`openings: 0`** in the E8 observer test and in the run-cell `briefTrim` `toEqual`.
- **Two consequences of named ⇒ mustHave on the fixture door.** The door is now kept and priced instead of leaving as
  `OVER_BUDGET`:
  - the `belowMin` test's band min moves from 85 000 to 88 000 (total 87 382.4);
  - the `eval-render` snapshot: total 77 882.4 → 87 382.4, and the `kapi OVER_BUDGET` line goes.

## 2. Checks

All run with `--config.verify-deps-before-run=false`.

| check | result |
| --- | --- |
| `apps/api` `tsc --noEmit -p tsconfig.json` (src + test) | exit 0, no output |
| `eslint --max-warnings 0` on the 16 changed `.ts` files | exit 0 |
| `apps/api` `vitest run` (all) | **105 files, 1482 tests passed, 0 failed** (15 new) |
| contract fixture | `contract-fixture.spec.ts` passes without `UPDATE_AI_CONTRACT_FIXTURE`; `apps/web` untouched (`git status` clean), so `proposal.full-room.json` is byte-identical |
| `apps/web` `vitest run src/editor/ai` | 6 files, 89 tests passed |
| `layout-replay e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical` | exit 0; 495/495 byte for byte; 495/495 deterministic; 0 inputs losing items or essentials |
| `layout-replay e10e-ta e10e-tb e10e-v e10e-hs --gate --expect-identical` | exit 0; 486/486 byte for byte; 486/486 deterministic; 0 losses |
| `layout-replay e9e-hs --importance --gate` vs the P2-diag replay (pre-w1 code) | coverage exact 89 / ambiguous 8 / none 0 in both; report identical apart from solve times |
| F1 `metaOf` new vs pre-w1 (§3) | 0 differing results in 24 corpora × 2 indexes |
| F4 prefix hash | equal; the cache-only runs below had 0 misses on cells that had a brief |

## 3. `metaOf` (F1, F8)

The scratch script is `scratchpad/e10ew/metaof.ts`. It is a re-implementation of the pre-w1 `metaOf`: full category key and
the `ALL` plan, over the same brief files. Results:
- **Frozen index** (the `capacity-calibrate`/`layout-replay` path):
  - 24 corpora: every `e9a`, `e9b`, `e9c0`, `e9d`, `e9e` corpus and `e10e-*`;
  - identical match histograms and slot metadata;
  - legacy 0.
  - So `capacity-calibrate`'s frozen-index rows are unchanged.
- **Full cache** (all 1945 files):
  - identical everywhere;
  - legacy matches: `e10e-hs` 8 and `e10e-v` 1. These are exactly the 9 pre-w1 captures with an unnamed opening.

## 4. $0 candidates run (spec §5.2): `AI_EVAL_MODE=candidates AI_EVAL_CACHE_ONLY=1`

**Pre-flight:**
- Cache-only was verified in the code:
  - `eval.live.ts:169` sets `cacheOnly`;
  - `run-cell.ts:107` passes `real: null`;
  - `ReplayAi.live` (`replay-ai.ts:122-123`) throws on any non-cached call;
  - in candidates mode the selection call throws `EvalStop` first.
- The new run ids were checked not to exist (`eval-shard.sh` refuses existing ones too).
- No eval, replay or `eval:db` process was running. `psql` is not installed, so `pg_stat_activity` could not be checked; the
  check was by process list.
- The runs were sequential through `eval-shard.sh`: `AI_LIVE_MAX_USD=0.05`, the e10e brief lists, matrix `full`/`hardsuite`,
  repeat 3.

| run | cells | outcomes | calls / tokens / cost | `briefTrim.openings` |
| --- | --- | --- | --- | --- |
| `e10ew-cand-ta` | 144 | 128 STOPPED_AT_SELECTION, 16 BTL | 0 / 0 / $0 | 0 |
| `e10ew-cand-tb` | 144 | 143 STOPPED, 1 ERROR | 0 / 0 / $0 | 0 |
| `e10ew-cand-v` | 144 | 124 STOPPED, 19 BTL, 1 ERROR | 0 / 0 / $0 | 2 (b10\|3 `bedroom-small`) |
| `e10ew-cand-hs` | 105 | 98 STOPPED, 5 BTL, 2 ERROR | 0 / 0 / $0 | 14 |

The 4 ERROR cells are tb b23\|1, v b07\|2, hs c15\|2 and hs c28\|1. In `e10e` their brief call itself failed
(`AI_TIMEOUT` / `RETRIES_EXHAUSTED`), so no cache entry exists. Cache-only then refused, as designed.

Comparison with the same `e10e` cells, paired by brief, room and repeat. The script is `scratchpad/e10ew/cmp.py`.

**Openings count (F7).**
- The expected value per cell was computed from the e10e cell alone: the distinct `kapi`/`pencere` in its DOOR/WINDOW
  coverage rows, `unplacedByCategory` and `noMatch`.
- It matches `briefTrim.openings` in **533/533** cells (all but the 4 ERROR cells): 0 mismatches.
- 9 cells are affected: c06\|1, c06\|3, c17\|1-3, c25\|1, c26\|3, c30\|1 and b10\|3.

**Opening queries.**
- 0 opening slots were queried; there is no `kapi`/`pencere` row in any w1 cell.
- A3 queries: 5539 → 5483 (−56), all in the 9 affected cells. Examples: c17 27 → 16 and c06\|1 18 → 14.

**`BUDGET_TOO_LOW`:** 40 → 40, with the same cells. This is A3b, which the candidates mode does reach.

**Non-affected cells:** 484 compared (BTL and ERROR cells excluded). They show:
- identical non-opening `NO_MATCH` by category;
- an identical A3 query count;
- identical tight-room offered lists (`candidateFootprints`).

**Affected cells:**
- Non-opening `NO_MATCH` is unchanged.
- The budget rescale (F6, paired by category) changed the tight-room offered lists in 3 cells. All of them gained dearer
  products inside the larger unit budget:
  - b10\|3: `gardirop` [22000] → [22000, 25400]; `yatak-basligi` [5200] → [12500, 5200];
  - c06\|1: `gardirop` [22000, 25400] → [22000, 25400, 35500];
  - c06\|3: `gardirop` [22000] → [22000, 25400].
- No product was lost from any list.
- The A4 pick and the layout of these cells are not measured at $0 (F5).

**Simulated (F5).**
- Hard `NO_FIT` 23 → 8 and e10e-hs `resizeSuggestions` 9 → 0 come from the spec's §5.1 simulation, not from a propose run.
- The A3 data above agrees with it: the 15 `pencere` rows are gone before A3.
- Totals, budgetFit, coverage and the solver results of the 9 affected cells must be restated, or those cells left out, until
  the next paid propose run.

## 5. Open before push

- **F2 probe, current-prompt arm.** About 24 brief-stage calls, ≈ $0.04, cap $0.10; the orchestrator schedules it.
  - The gate is ≥ 11/12 positive recall with 0/12 named on the negatives.
  - Otherwise w2 is required before the push.
  - The result goes here.
- **Code review** of the w1 diff.
- **`aggregate.ts` follow-up:** report `Σ briefTrim.openings` per split. It is not done in this part.

## 6. F2 recall probe, current-prompt arm (2026-11-01)

**Verdict: FAIL.** Positive recall is **7/12**, below the ≥ 11/12 gate. Negatives give **0/12** named opening slots, which
passes. Per review F2, **w2 is required before w1 is pushed**. w1 must not ship alone.

**Setup** (spec §5.3, current prompt only, no prompt change):
- Script: `apps/api/test/live/eval/opening-probe.live.ts` (new, eval-only, outside `judge-*`, `aggregate.ts` and
  `layout-replay.ts`). It is gated by `RUN_AI_LIVE=1` + `RUN_AI_OPENING_PROBE=1` + `AI_PROBE_OUT`, and the key comes only
  through `guard.ts` (`liveAi()`).
- It runs the real `ProposalPipeline`, FULL_ROOM, with the eval's fixed inputs: empty scene, `MAX_NEW_ITEMS` 15, the curated
  styles and b07's band 37 500-150 000 TRY. Only A1 reaches the provider. Every other provider call throws `EvalStop`, and
  the candidate port answers empty. Result: 24 calls, 1 call per proposal, 0 non-brief calls, 24/24 briefs parsed.
- Model `claude-haiku-5-5`. `sha256(briefPrefix())` = `f02aa39e…c8be`, the e10e/w1 prefix, asserted before any call.
- Rooms: seed template `living-room` (1 door 1.0 m, 1 window 2.4 m). p3 used `bedroom-large` (door 0.9 m, window 1.8 m).
- Raw results: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10ew-probe/`
  (`calls.jsonl`, `meta.json`). Log: `…/scratchpad/e10ew-probe.log`.

**Results:** 3 repeats per text. N = named, M = mustHave.

| id | text | room | opening slots per repeat | named |
| --- | --- | --- | --- | --- |
| p1 | salonun kapısını değiştir, modern bir kapı olsun | living-room | kapi:NM, kapi:NM, kapi:NM | 3/3 |
| p2 | pencereleri yenile | living-room | pencere:NM, pencere:-M, pencere:-M | 1/3 |
| p3 | yatak odasına yeni kapı ve pencere | bedroom-large | kapi:NM+pencere:NM ×3 | 3/3 |
| p4 | replace the door | living-room | kapi:-M + pencere:--, kapi:-M, kapi:-M | 0/3 |
| n1 | pencerenin önüne çalışma masası | living-room | none | 0/3 |
| n2 | kapının yanına portmanto | living-room | none | 0/3 |
| n3 | perde ve stor istiyorum | living-room | none | 0/3 |
| n4 | b07 text (plain Scandinavian salon furnishing) | living-room | none | 0/3 |

- **Positive recall:** 7/12.
  - The misses are "replace" / "renew" wording (p4 0/3, p2 2 of 3 missed).
  - In every miss Haiku still planned the opening, with `mustHave: true` and `named: false`. Under w1 that slot is silently
    removed (`omittedOpenings` 1). This is exactly the F2 risk.
  - "Add new" wording (p1 "değiştir … olsun", p3 "yeni kapı ve pencere") was named 6/6.
- **False positives:** 0/12. The negatives planned no opening slot at all. Their named slots were the requested
  objects only (`calisma-masasi`, `ayakkabilik-portmanto`, `perde`+`stor`, the five b07 items).

**Spend:** **$0.011035** (11 035 µUSD) for 24 calls, against the $0.10 probe cap ($0.15 hard cap).
- Prefix caching applied: 160 080 cache-read, 6 960 cache-write, 11 772 input and 14 754 output tokens.
- Owner test allowance: $1.007 → **$1.018** of $50.
- No other paid call was made.

**Hygiene:**
- No key in any output. A literal scan of the key value and of `sk-ant` over the out files, the log and the script found 0 hits.
- `out/` was not touched and `eval:db` was not run.
- Not committed.
- Probe run with the outcome recorded as the exception class name. The script now records `reason` (a post-run edit, not
  re-run).

**Consequence:**
- §5's "F2 probe" item is closed with a fail.
- w2 (the §1.3 prompt sentence, which names "replace"/"renew" wording explicitly) is required before the push of w1.
- Its arm (same script, w2 prompt, 24 calls) should show ≥ 11/12 on the positives and 0/12 on the negatives.

## 6. Review fixes (`AI-07-E10e-w-review.md`, approve, 4 Low)

**F1: `mentionsOpening` is letter-bounded.**
- The new regex in `pipeline.ts` is
  `(?<!\p{L})(?:kap[ıi](?!t)\p{L}*|pencere\p{L}*|doors?(?!\p{L})|windows?(?!\p{L}))` with the flags `iu`.
- It is exported as `mentionsOpening`.
- A unit test checks sample strings:
  - true: "KAPIYI DEĞİŞTİR", "kapısını", "pencereleri", "replace the door", "new windows", "Yeni kapı.";
  - false: "kapitone", "indoor", "windowsill", "kapak", "kapital".

**F2: `BriefIndex.legacyMatches` counts distinct captures.**
- It is a `Set` keyed by cell key, so repeated `metaOf` calls no longer double-count.
- It is printed in the reports:
  - the `layout-replay` report line `frozen brief index: …, legacy opening-plan matches N` (with `--density` or `--importance`);
  - the `capacity-calibrate` summary line.
- `e9e-hs --importance` prints 0. Its coverage is unchanged: 89 exact / 8 ambiguous / 0 none.

**F3: the pinned-door test now gives the brief an unnamed `kapi` alongside the pinned door.** It asserts:
- the `kapi` slots are `['p1']`;
- `briefTrim.openings` is 0, because a pinned category is skipped, not omitted;
- there is no `AI_OPENINGS_OMITTED` log.

**F4:** no change (informational).

**F5: the log is spied on and muted inside the E10e-w tests.**
- `vi.spyOn(Logger.prototype, 'log')` replaces the log there.
- The FULL_ROOM and PICK_ONLY tests assert the log line `{ code, count: 1, mentionsOpening: false }`.
- The full test output now contains no `AI_OPENINGS_OMITTED` line.

Not touched: `stages/brief.ts` and `opening-probe.live.ts`.

**Re-run checks**

| check | result |
| --- | --- |
| `tsc --noEmit` | exit 0 |
| API `vitest` | 105 files, **1484 passed, 0 failed** (+2 since §2: +1 is the F1 regex test, the F3 change edits an existing test; the second +1 was not traced to this diff) |
| eslint on the changed `.ts` files | exit 0 |
| `layout-replay e9e-* --gate --expect-identical` | exit 0, 495/495 byte for byte and deterministic |
| `layout-replay e10e-* --gate --expect-identical` | exit 0, 486/486 byte for byte and deterministic |

## 7. w2 probe (2026-11-01)

**Verdict: PASS.** Original positives **12/12**, held-out positives **12/12**, negatives **0/18** named opening slots (and 0
opening slots planned at all). w2 meets the review-F2 gate, so w1 + w2 can be pushed together (push still needs the owner).

**Prompt change** (`stages/brief.ts`, the door/window line; the spec §1.3 wording without the quoted examples, so the probe
texts are not in the prompt):

> - Door and window categories (kapi, pencere) replace the room's existing doors or windows. Plan one only when the user explicitly asks to replace, renew, change or add a door or window (in Turkish or English), and then set named: true; do not plan doors or windows the user does not ask for. They are planned once; the server expands them to the room's openings.

- New `sha256(briefPrefix())` = `04041b197ac1404da77cb519e6a3bb1372492775d6c8d9feb47dc9d30beea685` (was `f02aa39e…c8be`).
  `stages.spec.ts` pins it; the test name and comment say the change was deliberate.
- **Consequence (accepted):** every cached e10e-* brief misses from now on; the next paid re-buy re-pays the brief stage.
  Layout replays read captures, not the brief cache, so they are unaffected.

**Setup:** same script as §6 (`opening-probe.live.ts`), now the w2 arm. Changes to it: the expected prefix is the w2 hash, each
text carries `set` (`original` / `heldout`), and a held-out set was added. The held-out texts were written after the sentence
and do not reuse its wording. Re-read before the run: key only via `guard.ts` `liveAi()`, own out dir must not exist, per-call
worst-case check against `AI_LIVE_MAX_USD` (≤ 0.15 asserted), only slot fields and the error `reason`/`code`/`name` recorded
(no message text). The `reason` edit works: outcomes are now `NO_CANDIDATES` (§6 recorded the class name).
- Run: `env -u CI RUN_AI_LIVE=1 RUN_AI_OPENING_PROBE=1 AI_LIVE_MAX_USD=0.15 AI_PROBE_OUT=<scratchpad>/e10ew2-probe vitest run --config vitest.ai-live.config.ts test/live/eval/opening-probe.live.ts`
- 42 calls (14 texts × 3), 42/42 briefs parsed, 0 non-brief calls, model `claude-haiku-5-5`.
- Raw: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10ew2-probe/`
  (`calls.jsonl`, `meta.json`); log `…/scratchpad/e10ew2-probe.log`.

**Results** (N = named, M = mustHave):

| id | set | text | opening slots (×3) | named |
| --- | --- | --- | --- | --- |
| p1 | original | salonun kapısını değiştir, modern bir kapı olsun | kapi:NM | 3/3 |
| p2 | original | pencereleri yenile | pencere:NM | 3/3 (§6: 1/3) |
| p3 | original | yatak odasına yeni kapı ve pencere | kapi:NM + pencere:NM | 3/3 |
| p4 | original | replace the door | kapi:NM | 3/3 (§6: 0/3) |
| n1 | original | pencerenin önüne çalışma masası | none | 0/3 |
| n2 | original | kapının yanına portmanto | none | 0/3 |
| n3 | original | perde ve stor istiyorum | none | 0/3 |
| n4 | original | b07 plain Scandinavian salon | none | 0/3 |
| h1 | held-out | banyo kapısı eskidi, yenisiyle değiştirelim | kapi:NM | 3/3 |
| h2 | held-out | eski pencereleri PVC pencerelerle değiştir | pencere:NM | 3/3 |
| h3 | held-out | swap the old windows for new ones | pencere:NM | 3/3 |
| h4 | held-out | giriş kapısını daha geniş bir kapıyla değiştir | kapi:NM | 3/3 |
| hn1 | held-out | kapının arkasına ayakkabılık koy | none | 0/3 |
| hn2 | held-out | near the window a reading chair | none | 0/3 |

- `planSlots` on the parsed briefs: 27 opening slots kept, **0 omitted** (§6 had silent omissions on p2/p4).
- The negatives' named slots are the requested objects only (`calisma-masasi`, `ayakkabilik-portmanto`, `perde`+`stor`, the
  five b07 items, `berjer`).
- Caveat: one run, 3 repeats per text; h1 says "banyo" but ran on the `living-room` template (the brief stage only).

**Spend:** **$0.018405** (18 405 µUSD) for 42 calls, cap $0.15. Tokens: 20 409 input, 25 157 output, 288 435 cache-read,
7 035 cache-write (one prefix write for the new hash). Owner test allowance: $1.018 → **$1.036** of $50. No other paid call.

**Checks**

| check | result |
| --- | --- |
| `tsc --noEmit -p tsconfig.json` (includes `test/**`) | exit 0 |
| API `vitest` | 105 files, **1484 passed, 0 failed** |
| `layout-replay e10e-ta e10e-tb e10e-v e10e-hs --gate --expect-identical` | exit 0, 486/486 byte for byte and deterministic (unchanged) |

**Hygiene:** a literal scan of the key value and of `sk-ant` over the probe out files, the logs and the script found 0 hits.
`out/` was not touched, `eval:db` was not run, nothing committed.

## 8. w3 renovation clause (2026-11-01)

**Verdict: PASS.** Owner decision (2026-11-01, review M1 option b): a general renovation request is not a door/window request;
doors and windows are planned only when the user explicitly asks about a door or window. On the w3 prompt: positives **30/30**
named (original 12/12, held-out 12/12, renovation positives 6/6), negatives **0/33** named and 0 opening slots of any kind
(original 0/12, held-out 0/6, renovation negatives 0/15).

**Prompt change** (`stages/brief.ts:136`, one sentence added after "do not plan doors or windows the user does not ask for."; no
probe text is quoted):

> A general request to renovate, redo or renew the whole room or everything in it is not a door or window request.

Full line now:

> - Door and window categories (kapi, pencere) replace the room's existing doors or windows. Plan one only when the user explicitly asks to replace, renew, change or add a door or window (in Turkish or English), and then set named: true; do not plan doors or windows the user does not ask for. A general request to renovate, redo or renew the whole room or everything in it is not a door or window request. They are planned once; the server expands them to the room's openings.

- New `sha256(briefPrefix())` = `aebd2352283e3d9a21a767f62475ed6a1c5e22e713389f8d6759129110490907` (w2 was `04041b19…`).
  `stages.spec.ts` pins it (test renamed to E10e-w3, comment records both earlier hashes). Cached e10e-* briefs already missed
  since w2; nothing new there.

**Probe polish (review L2–L4 + header):** `opening-probe.live.ts` now
- computes the gate itself (`gateOf`: per set and overall, positives named share ≥ 0.9, negatives 0 named, plus a count of calls
  with any opening slot), writes it to `meta.json` (`gate`, `positiveMin`), prints a `gate` table and `expect`s every row, plus
  `calls === texts × repeats` (L2);
- uses `WORST_CALL_USD = 0.008` with an accurate comment (2 attempts × ~7.5k prompt tokens at the cache-write rate + 3072/4096
  output ≈ 0.0055 USD) (L3);
- L4: on re-reading, spend already reaches the guard's shared stop: the probe's `AiClient` records through `RecordingUsage`, whose
  `record` calls `recordLiveSpend` for every billed call. A second explicit call would double-count, so the header now documents
  this instead; the file was added to `LIVE_FILES` in `src/vitest-config.spec.ts`;
- header: the run command is the one actually used (`env -u CI … AI_LIVE_MAX_USD=0.15 … pnpm exec vitest run --config
  vitest.ai-live.config.ts …`, "run this file alone"); the expected prefix is the w3 hash; a `renovation` set was added.

**Setup:** same pipeline and inputs as §7 (FULL_ROOM, empty scene, b07 band, `MAX_NEW_ITEMS`, only A1 reaches the provider).
21 texts × 3 = 63 calls, 63/63 briefs parsed, 0 non-brief calls, model `claude-haiku-5-5`.
- Run: `env -u CI RUN_AI_LIVE=1 RUN_AI_OPENING_PROBE=1 AI_LIVE_MAX_USD=0.15 AI_PROBE_OUT=<scratchpad>/e10ew3-probe pnpm --config.verify-deps-before-run=false exec vitest run --config vitest.ai-live.config.ts test/live/eval/opening-probe.live.ts` (exit 0, 1/1 passed incl. the gate asserts).
- Raw: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10ew3-probe/`
  (`calls.jsonl`, `meta.json` with `gate`, `aborted: null`); log `…/scratchpad/e10ew3-probe.log`.

**Results** (N = named, M = mustHave):

| id | set | text | opening slots (×3) | named |
| --- | --- | --- | --- | --- |
| p1 | original | salonun kapısını değiştir, modern bir kapı olsun | kapi:NM | 3/3 |
| p2 | original | pencereleri yenile | pencere:NM | 3/3 |
| p3 | original | yatak odasına yeni kapı ve pencere | kapi:NM + pencere:NM | 3/3 |
| p4 | original | replace the door | kapi:NM | 3/3 |
| n1 | original | pencerenin önüne çalışma masası | none | 0/3 |
| n2 | original | kapının yanına portmanto | none | 0/3 |
| n3 | original | perde ve stor istiyorum | none | 0/3 |
| n4 | original | b07 plain Scandinavian salon | none | 0/3 |
| h1 | held-out | banyo kapısı eskidi, yenisiyle değiştirelim | kapi:NM | 3/3 |
| h2 | held-out | eski pencereleri PVC pencerelerle değiştir | pencere:NM | 3/3 |
| h3 | held-out | swap the old windows for new ones | pencere:NM | 3/3 |
| h4 | held-out | giriş kapısını daha geniş bir kapıyla değiştir | kapi:NM | 3/3 |
| hn1 | held-out | kapının arkasına ayakkabılık koy | none | 0/3 |
| hn2 | held-out | near the window a reading chair | none | 0/3 |
| rn1 | renovation − | salonu komple yenilemek istiyorum, modern olsun | none | 0/3 |
| rn2 | renovation − | yatak odasını baştan tadilat ediyoruz (bedroom-large) | none | 0/3 |
| rn3 | renovation − | her şeyi yenileyelim, bütçe 80 bin | none | 0/3 |
| rn4 | renovation − | full makeover of the living room | none | 0/3 |
| rn5 | renovation − | odayı baştan aşağı yenile, her şey değişsin | none | 0/3 |
| rp1 | renovation + | komple yenileme, kapı ve pencereler dahil | kapi:NM + pencere:NM | 3/3 |
| rp2 | renovation + | tadilat yapıyoruz, pencereleri de değiştir | pencere:NM | 3/3 |

| gate group | calls | named | any opening slot | pass |
| --- | --- | --- | --- | --- |
| positive: original / held-out / renovation / all | 12 / 12 / 6 / 30 | 12 / 12 / 6 / 30 | 12 / 12 / 6 / 30 | yes (≥ 0.9) |
| negative: original / held-out / renovation / all | 12 / 6 / 15 / 33 | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 | yes (= 0) |

- `planSlots` on the parsed briefs: 36 opening slots kept, **0 omitted**.
- Renovation negatives still get full room plans (finishes `parke`/`boya`, `kanepe`/`sehpa`/`hali`/`tv-unitesi`/`avize-sarkit`,
  `perde`; bedroom: `yatak`/`gardirop`/`komodin`…), all `named: false`. Curtains are not suppressed by the clause (`perde` in
  12/15 renovation-negative calls). rp2 ("pencereleri de değiştir") plans windows plus 1-5 other slots; rp1 plans both openings
  plus a furnished room.
- Caveats: one run, 3 repeats per text (3/3 per text bounds recall at ~0.44; 30/30 positives gives a 95% Wilson lower bound
  ≈ 0.89, 0/33 negatives an upper bound ≈ 0.10 on the false-named rate). No w2 control on the renovation texts, so it is not
  shown that w2 would have planned doors/windows for them; the result shows w3 behaves as the owner decided. Renovation texts
  written by the same author; one band, FULL_ROOM only; all but rn2 on `living-room`.

**Spend:** **$0.029769** (29 769 µUSD) for 63 calls, cap $0.15, not aborted. Tokens: 30 699 input, 42 812 output, 438 030
cache-read, 7 065 cache-write (one prefix write for the new hash). Owner test allowance: $1.036 → **$1.066** of $50. No other
paid call.

**Checks**

| check | result |
| --- | --- |
| `tsc --noEmit -p tsconfig.json` (includes `test/**`) | exit 0 |
| `vitest run src/ai/propose/stages src/vitest-config.spec.ts` | 2 files, 66 passed |
| API `vitest` | 105 files, **1484 passed, 0 failed** |

**Hygiene:** a literal scan of the key value and of `sk-ant` over the probe out files, the logs and the script found 0 hits.
`apps/api/test/live/eval/out/` was not touched, `eval:db` was not run, nothing committed.
