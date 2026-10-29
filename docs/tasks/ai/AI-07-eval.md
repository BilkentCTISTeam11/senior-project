# AI-07 — Offline eval harness for the proposal pipeline (and AI-05 drafts)

Status: specification only, 2026-10-29. No code, dependency, migration, commit or paid call is part of writing this file. Builds on AI-04 (`apps/api/src/ai/propose/**`) and AI-05 (`apps/api/src/ai/room-draft/**`) as committed on `feature/ai-assistant`. `AI-00-plan.md` row AI-07 ("25 briefs x 6 room templates, code-scored") is refined here; two of its numbers are overridden by the owner (see "Spend"): the cap is **$0.50 per run** (plan said $5) and the key is the one `liveConfig()` already loads.

## Why this exists (evidence from the first real run)

The only live proposal run so far (living-room, band 20 000 - 200 000 TRY, FULL_ROOM, a real Haiku brief) placed 2 of 8 slots plus wall paint; kanepe, tv-unitesi, avize-sarkit, lambader and parke came back `NO_MATCH`. The cause was deterministic and had nothing to do with the model: the per-slot price window built in `pipeline.ts:284-292` (`min = 0.3 x unitBudget`, `max = 1.25 x unitBudget`, surfaces via `surfaceUnitWindow`, `budget.ts:139-144`) excludes every real catalogue product (a 58 900 TRY sofa needs a 47 100+ TRY unit budget, i.e. 44% of the whole furniture layer; a 180 TRY/m2 parquet is below the 284 TRY/m2 floor that a 10% floor share creates over 22.7 m2). Every unit test and the existing live test missed it because `World` (`__fixtures__/world.ts:47-70`) prices a sofa at 9 000 - 38 000 TRY against a 30 000 - 90 000 band. An eval over a **realistic catalogue** and the **real `CandidateQueryService`** would have flagged it on the first run. That is the job of this harness: catch pipeline-quality regressions that mocks cannot, score them by code, and give the team a safe loop for tuning levers.

## Scope

In: a gated, local-only harness under `apps/api/test/live/eval/`; a brief corpus; a reproducible catalogue fixture and seeder; code scoring; an optional judge run by Claude Code subagents; spend/usage caps; JSON + markdown outputs; the improvement-loop protocol; two small production seams (below).
Out: any CI job, any new paid model or endpoint, any HTTP/mobile/web change, auto-applying changes, fine-tuning, and image-based grading.

## Reused pieces (verified in this worktree)

| Piece | Use |
| --- | --- |
| `test/live/guard.ts` | Import first; throws when `CI` is set; `describeLive` gate; `liveAi()` key/base-URL check; `liveMaxUsd()` reads `AI_LIVE_MAX_USD`; `recordLiveSpend` shared per-run total (file set by `global-setup.ts`); `printTable` for numbers-only stdout. |
| `test/live/live-support.ts` | `RecordingUsage` (in-memory ledger + `recordLiveSpend`, `operationUsage`), `MemoryLeaseStore`. |
| `vitest.ai-live.config.ts` | Unchanged. `include: test/live/**/*.live.ts` already matches `test/live/eval/eval.live.ts`; `fileParallelism: false`; `src/vitest-config.spec.ts` keeps the default and e2e configs from matching it. Script: the existing `test:ai-live`. |
| `ProposalPipeline`, `inlineLayoutRunner`, `AiClient`, `AiLeaseService` | Built exactly as `ai-propose.live.ts:30-36` and `ai.module.ts:30-45` do, but with DB-backed `CandidateQueryService`, `ProductsService`, `DesignsService` from a Nest application context. |
| `providerSchema` (`ai/provider-schema.ts`) | Used for the **judge output schema** (one zod schema -> validated JSON on merge) and to keep the rubric JSON strict; no provider call is made with it. |
| `World` (`__fixtures__/world.ts`) | Kept for unit-level eval smoke (zero-cost dry run of the harness itself, "fixture mode"); not the catalogue for scored runs. |
| `room-draft/__fixtures__/parity.ts` (`bodyErrors`, `storedByCreate`) | Code oracle for AI-05 drafts. |
| `seed/rooms/*.json` + `index.json` | The six templates: `bedroom-small` (3.2x3.6), `bedroom-large` (L, 6 vertices, 4.2x4.5), `living-room` (5.4x4.2), `studio` (4.8x5.6), `dining-room` (4.6x3.8), `home-office` (3.4x3.1). `World.livingRoom()` shows the loading pattern (`RoomDocumentSchema.parse`). |

## Safety gates (all must hold or the suite is skipped, never failed)

1. `RUN_AI_LIVE=1` (guard) **and** `RUN_AI_EVAL=1` (so `pnpm test:ai-live` alone never starts a 150-cell run) **and** `CI` unset (guard throws).
2. `AI_EVAL_DATABASE_URL` must be set explicitly (the harness never reads `DATABASE_URL` from `.env`) and its database name must match `/^keyif_ai_eval(_.+)?$/` or `keyif_ai_e2e`. `keyif`, `keyif_catalog*`, `keyif_mobile*` and anything else abort before connecting.
3. `liveAi()` passes (real `api.anthropic.com`, key from `config.ai` only). Nothing prints a key, prompt, brief text, candidate row or model output to stdout; results files are local and git-ignored (`apps/api/test/live/eval/out/`, `AI_EVAL_OUT` overrides).
4. The user-facing limits (daily 10 proposals, per-user USD, allowance, throttle) are bypassed **by construction**: the harness calls `ProposalPipeline.run` directly, like `ai-propose.live.ts`, with `RecordingUsage` instead of `AiUsageService`. It therefore does not write `ai_calls` or receipts.

## Catalogue snapshot (decision)

**Decision: a reproducible fixture database `keyif_ai_eval`, built from a committed fixture file; neither `keyif_ai_e2e` as is nor `keyif_catalog`.**

| Candidate | Finding (queried read-only on 2026-10-29) | Verdict |
| --- | --- | --- |
| `keyif_ai_e2e` as is | 78 products (51 OBJECT, 27 SURFACE incl. 9 DRAFT) but polluted by other e2e suites (`leaf-ast-*`, `leaf-msg-*`, "Finish f-mvtwaj..." at 250 TRY, "Renamed"); 1 hali, 1 lambader, 0 `tv-unitesi`, no appliances/bath/kitchen; one surface vendor is `PENDING`; it mutates whenever an e2e run touches it, so two eval runs are not comparable. | Fine for the manual smoke already done. Not a measuring instrument. |
| `keyif_catalog` (another worktree) | 312 ACTIVE OBJECT products, 4+ per leaf category (kanepe 14, sehpa 9, hali 10, tv-unitesi 4, avize 7, lambader 7) but **its schema does not match**: 35 migrations vs 48 here; no `product_surface_specs` table (surface products cannot exist, `parke` and `boya` have 0 ACTIVE products), no `ai_calls`/receipt/allowance tables, `20261023080000_product_kind_foundation` and `20261027213000_surface_draft_admission` differ from this branch's chain. | **Read-only source for prices and names only.** Never the eval target; never written; a mismatching schema would make `ProductsService` SQL fail or silently skip surface logic. |
| New fixture DB (chosen) | Built with this branch's `prisma migrate deploy`, then seeded by `apps/api/test/live/eval/seed-catalogue.ts` from `catalogue.fixture.json` (committed). | Reproducible, schema-exact, comparable across runs. |

Fixture content rules:
- One approved vendor per 3 price tiers; **>= 3 ACTIVE products per leaf category the briefs can plan** (kanepe, koltuk, berjer, sehpa, yan-sehpa, tv-unitesi, hali, avize-sarkit, lambader, masa-lambasi, duvar-aplik, yatak, komodin, gardirop, calisma-masasi, calisma-koltugu, yemek-masasi, sandalye, kitaplik, konsol-dresuar, perde, ayna, tablo, bitki; surfaces parke x4, boya x6, duvar-kagidi x2, fayans x2; kapi x3, pencere x3), each category spanning **budget / mid / premium** prices taken from the `keyif_catalog` distribution (percentiles 15/50/85, rounded). Surfaces use realistic TRY per m2 / per litre (parke 180 - 900, boya 330 - 900 per litre).
- Every OBJECT has a current VALIDATED asset with an inert GLB URL (as `ai-candidates.e2e.ts` does), real-looking dims, correct `anchorType`, `room_types` from the category seed, style/colour/material tags drawn from the vocabularies in `propose/vocabulary.ts`; 1 in 3 products has 2 - 3 variants with positive `priceDelta`. A handful of deliberate traps: one product with no validated asset, one `PENDING` vendor product, one oversize sofa (3.4 m) that cannot fit `bedroom-small`, one bundle (`set`).
- `catalogue.hash` = sha256 over the sorted tuples (slug, name, kind, price, currency, status, vendor status, asset version, variant deltas, roomTypes, tags). Printed into every results file; two results files are comparable only when hashes (and the `config.hash`) match.
- The seeder is idempotent (drops and recreates `keyif_ai_eval` objects it owns, deterministic UUIDv5 ids) and refuses any other database name.

## Brief corpus

`apps/api/test/live/eval/briefs.json`: **24 Turkish briefs** (each `{ id, text, roomHint, styleHint, bandTier, band:{min,max}, expect, split }`), written by hand, <= 400 chars, no personal data. Coverage matrix (every cell at least once):

- Room intent: salon x6, yatak odası x4, yemek odası x3, çalışma/ofis x3, stüdyo x3, genç/çocuk x1, belirsiz ("evimi güzelleştir") x2, an English-mixed brief x1, a brief that names a product/colour/material that does not exist x1.
- Style: İskandinav, japandi, modern, endüstriyel, klasik, rustik, bohem, minimalist, "belli değil".
- Budget tier (TRY, total band max): **tight** 25 000 - 45 000 (x6, includes 2 `expect: 'BUDGET_TOO_LOW'` that must fail cleanly), **mid** 90 000 - 200 000 (x10), **generous** 400 000 - 900 000 (x8). Band min = 25% of max. The tight and generous tiers are what exposes window/budget-split bugs; do not drop them.
- `expect`: `PLACED` (default), `TOO_LOW`, `PARTIAL_OK` (brief asks for categories deliberately missing from the fixture, e.g. a TV unit in a catalogue slice without one).
- `split`: `train` for 16, `validation` for 8, stratified by roomHint and bandTier, assigned once by `sha256(id) mod 3` adjusted by hand to keep strata, **frozen in the file**. A brief never changes split.

The matrix `full` = 24 briefs x 6 templates = **144 cells**. The matrix `core` = each brief x its 2 best-matching templates (`roomHint` mapping stored in the file) = 48 cells (32 train, 16 validation) and is the unit of the improvement loop. `AI_EVAL_MATRIX=core|full`, `AI_EVAL_SPLIT=train|validation|all`, `AI_EVAL_REPEAT=n` (default 1).

## Drivers and modes

All modes run the same cell function `runCell(brief, template, config) -> CellResult` and append one JSON line per cell as soon as it finishes (crash- and cap-safe; a re-run with the same `runId` skips cells already present for the same `cellKey = sha256(briefId, templateKey, config.hash, catalogue.hash, repeat)`).

1. **`MODE=candidates` (zero Haiku cost for later cells).** Runs A1 once per (brief, template) and caches the validated brief JSON in `out/brief-cache/<promptHash>/<cellKey>.json`; every later run with the same prompt/model/effort hash reuses it. Then `planSlots` -> `unitBudgets` -> candidate query for each slot -> stop. Scores pre-selection coverage and NO_MATCH causes. This is the loop for any lever that is pure code (window, budget split, ranking, `CANDIDATE_LIMIT`): after the cache is warm, an experiment costs $0. Requires seam S1.
2. **`MODE=propose` (default).** Full `FULL_ROOM` pipeline (A1, A4, A5, optional repair). `allowMoveManual:false`, `pinned:[]`, empty scene, `maxNewItems:15`, styles `DEFAULT_STYLE_VOCABULARY` (as the live test).
3. **`MODE=draft` (AI-05).** 20 Turkish room descriptions (extend the five in `ai-room-draft.live.ts` `CASES`; add cm units, L-shapes, columns, ambiguous orientation, contradictory input, an empty-ish input) through the real `RoomDraftService` with stubbed entitlements/limits exactly as that file does. Each case carries an oracle (kind, width/depth, ceiling, opening wall indexes and types) so it is scored by code only; no judge.

**Seams in production code (the only two, both behaviour-neutral, each with a unit test):**
- **S1** — extract the pure `candidateSlotFor(slot, budget, room, roomType)` from `pipeline.ts:284-293` (window + `CandidateSlot`) and export it, so the harness and the pipeline cannot drift. If the NO_MATCH fix lands first, S1 is part of that fix.
- **S2** — make `ProposalPipeline`'s candidates port decorable (it already is: `ports.candidates`); the harness wraps it to record every `(CandidateSlot, CandidateResult)`; no production change needed beyond S1.

## Code scoring (per cell)

Inputs: the `ProposalCore` (or the `AiProposalFailedException` code), the ledger from `RecordingUsage.operationUsage`, wall time, and an **independent re-evaluation** of `core.scene` with `designs.evaluate` + `layoutUnreachableOpenings` (the pipeline already enforces both; the harness re-checks so a regression in the pipeline's own gate is caught).

| Metric | Definition |
| --- | --- |
| `outcome` | `OK`, or the failure code (`NO_CANDIDATES`, `NOTHING_PLACED`, `BUDGET_TOO_LOW`, `SAVE_RULES:<stage>`, `BASELINE_BLOCKED`, `RETRIES_EXHAUSTED`, `AI_REFUSAL`, `TIMEOUT`, ...). A failure matching `brief.expect` (`TOO_LOW`) counts as a pass of `expectMet`, never as coverage. |
| `slotCoverage` | `placed / requested` over `core.slots`, `placed` = status `PLACED`, `PICKED` or `FINISH`, `requested` = all slot rows (dropped ones included). Also per layer (`FLOOR WALL CEILING DOOR WINDOW LIGHTING APPLIANCE TEXTILE FURNITURE`). |
| `layerCoverage` | layers with >= 1 placed slot / layers with >= 1 requested slot. |
| `slotCoverageAdj` | same as `slotCoverage` but slots whose `noMatchCause = CATEGORY_EMPTY` (below) are removed from the denominator: a missing catalogue row is not a lever the code can pull. |
| `budgetFit` | `1` when `min <= proposalTotal <= max`; `proposalTotal/min` when below min; `0` for a failed cell. `withinMax` must be true (hard gate). Also `utilisation = total/max`. |
| `blockIssues` | count of `BLOCK` issues in the re-evaluation (hard gate: must be 0). `warnCodes` are histogrammed, not gated. |
| `walkwayOk` | `layoutUnreachableOpenings(...).length === 0` (hard gate). |
| `unplacedHistogram` | counts of `core.unplaced[].reason` (global and per category). |
| `noMatchRate` | slots with reason `NO_MATCH` / `requested`, globally and per category. |
| `noMatchCause` | for each `NO_MATCH` slot, classified from the recorded `CandidateSlot` and a read-only SQL probe against the fixture DB: `CATEGORY_EMPTY` (no ACTIVE, approved, asset-valid product of the category/roomType at any price), `OVER_BAND` (exists but dearer than the band max), `PRICE_WINDOW` (exists inside the band but outside `[priceMin, priceMax]` of the recorded query), `FIT` (exists but fails `fitsRoomAndMax`), `OTHER`. `PRICE_WINDOW` is exactly the bug above and has no legitimate cause once fixed; its rate has a target of 0. |
| `costUsd`, `calls`, `tokens`, `stageCosts` | from the ledger (`costMicroUsd` summed per operation); cache read/write tokens recorded. |
| `latencyMs` | wall time of `pipeline.run`; per-stage `durationMs`; aggregate p50/p95. |
| `downgrades`, `repairUsed` | counts, for context. |

**Composite code score** (used by the loop): `score = gate x (0.55 x slotCoverage + 0.25 x layerCoverage + 0.20 x budgetFit)` with `gate = 1` only when `outcome = OK`, `blockIssues = 0`, `walkwayOk` and `withinMax`; failed cells score 0 unless `expectMet`, which scores 1 for that cell. `scoreAdj` substitutes `slotCoverageAdj`. Cost and latency are **constraints**, never part of the score. Aggregates: mean and bootstrap 95% CI (1 000 resamples, fixed seed) per split, per room, per tier.

Cap/noise facts for planning: `AI-04` expects $0.003 - 0.005 per proposal; the one real run cost $0.0014 with a warm cache. `full` is 144 cells = about **$0.20 - 0.70**, so `$0.50` can truncate it. Truncation is a legal outcome (`aborted: SPEND_CAP`, partial results, the report states `n/144`); the default run is `core` (48 cells, about $0.07 - 0.25).

## Optional quality judge (no paid API)

The judge is **not** part of the vitest run and never calls a provider. It uses Claude Code subagents on the owner's subscription, driven by the orchestrator session (the human-facing Claude Code), with a hard usage stop.

1. **Export.** After a scored run, `judge-export` (a vitest step or a small `tsx` script) writes for every `OK` cell a text file `out/<runId>/judge/inbox/<cellId>.txt` via the pure function `renderProposalText(core, room, names)` and a `rubric.md`. A seeded shuffle assigns cells to batches of 8 (+2 anchors, below). Files carry **no** code score, config label, model name or run id.
2. **Rendering (<= 2 500 chars, deterministic):** brief text; band; room: template name, W x D, ceiling, each opening (type, wall index + compass, width, offset); finishes (floor, walls, ceiling, lighting preset); per placed item `category "name" price, WxDxH m, position (x,z), rotation, nearest wall + distance, facing, distance to its 2 nearest neighbours, relation (against/under/above)`; unplaced slots with reason; then a coarse top-down ASCII grid (0.3 m per character, items as their first letter, openings as `D`/`W` on the border).
3. **Rubric (fixed, versioned `rubric.v1`).** Scores 1 - 5, anchors written out: `styleCoherence` (chosen products, colours, finishes vs the stated style), `placementSense` (seating/TV/table relations, circulation to doors, nothing in front of windows or openings, rug under the group, lighting where it is useful), `briefFidelity` (what the brief asked for vs what the room contains, honestly counting unplaced), `overall`; plus `issues[]` from a closed enum (`BLOCKS_DOOR`, `FLOATING_ITEM`, `CRAMPED`, `WRONG_STYLE`, `MISSING_ESSENTIAL`, `ODD_PRICE_BALANCE`, `UNLIT`, `NONE`) and a <= 140 character Turkish or English comment. Output is one JSON file per batch validated with a zod schema (converted with `providerSchema` so it is also usable as a structured-output schema later); invalid files are rejected, not repaired.
4. **Calibration.** Each batch includes 2 **anchor** renderings with known scores (one deliberately good, one deliberately bad: sofa across the door, rug under nothing, 3 unrelated lamps in a row). A batch whose anchor scores deviate by more than 1 point on average from the known values is discarded and re-run once; two failures stop the judge phase.
5. **Subagents.** One subagent per batch, read-only tools plus Write for its single output file, the cheapest Claude Code model adequate for the task (recorded in `judge.meta.json`); never more than 3 running at once; a subagent reads only its batch files and `rubric.md`.
6. **Usage guard (orchestrator duty, written into the run instructions).** Before the first batch, open the weekly usage figure in the owner's browser (claude-in-chrome: navigate to the Claude settings usage page, read the weekly limit percentage with `get_page_text`) and store it as `usageBefore`. **If it is already >= 85% do not start.** Re-read it after every wave of batches; **stop spawning at >= 85%** (leave the rest ungraded and report `judged k/N`). Read once more at the end as `usageAfter`; `judge.meta.json` records before/after/delta and the batches done. If the browser/usage page cannot be read, the judge phase does not start (fail closed).
7. **Merge.** `judge-merge` validates and merges outboxes into `results.json` (`judge.scores`, `judge.agreement` = mean absolute difference on 10% of cells judged twice by different batches, `judge.coverage = k/N`). Judge numbers never feed `score`; they are a second column used to veto a change that raises the code score but lowers `overall` by >= 0.3 on the validation set.

## Spend and runtime caps

- `AI_LIVE_MAX_USD` is the only dollar knob; recommended `0.50` (default of the guard remains `0.10`, so a bare run is safe). `recordLiveSpend` throws at the first excess; the cell loop also stops **before** starting a cell when `spent + max(0.01, p95 cost so far) > cap`.
- `liveConfig()` already sets `AI_MONTHLY_BUDGET_USD=0.25` for the in-memory ledger: the eval raises it to `AI_LIVE_MAX_USD` for its own process only so the client's ceiling never trips first; this is the one config deviation from the other live tests and is covered by a unit test.
- Per-cell deadline: the pipeline's own 60 s; `testTimeout` override to 90 s per cell via `it(..., 90_000)`; `AI_EVAL_CONCURRENCY=1` (leases are per user and one user id is used per cell id `eval-<cellKey>`).
- Draft mode shares the same cap (`MODE=draft`, about $0.005 - 0.015 per case, 20 cases about $0.10 - 0.30).

## Outputs

`out/<runId>/` (git-ignored; `runId = <utc timestamp>-<config.hash[0..7]>`):
- `results.json`: `{ runId, mode, matrix, split, repeat, catalogue:{hash,products}, config:{hash, model, effort per stage, maxTokens per stage, CANDIDATE_LIMIT, share defaults, window constants, prompt hashes, git sha, dirty files list}, spend:{usd, cap, aborted?}, cells:[CellResult], aggregates:{overall, perRoom, perTier, perLayer, unplacedHistogram, noMatchByCause, cost:{mean,p95}, latency:{p50,p95}}, judge? }`.
- `cells.jsonl` (append-only, the resume log), `report.md` (tables: headline score with CI, per-split, per-room x tier heat table, per-layer coverage, unplaced reasons and NO_MATCH causes top 10 categories, worst 5 cells with their ids so they can be rendered and read, cost and latency, judge section when present), `judge/` as above.
- stdout: numbers and fixed labels only, via `printTable`.

## Improvement loop (offline, one lever at a time)

Levers and where they live: candidate window (`pipeline.ts:284-293`, `budget.ts:139-144`), `CANDIDATE_LIMIT` (`pipeline.ts:82`), candidate ordering (`candidate-query.service.ts:86`), budget split defaults and normalisation (`vocabulary.ts:177`, `slots.ts:35`), unit-budget weighting (`budget.ts:122-137`), prompts (`briefPrefix`, selection and relations prefixes), `effort` per stage (`pipeline.ts:138, 317, 418`), `firstMaxTokens` / `retryMaxTokens` per stage, the repair policy.

Protocol:
1. **Baseline** on the frozen catalogue: `core`, `train`, `repeat=2` (gives run-to-run noise `sigma`, since Haiku 5.5 takes no temperature) and `validation`, `repeat=1`. Record `baseline.json`.
2. **One experiment = one lever = one commit-less working-tree change.** The harness stores `git diff --stat` in `config` and refuses to label a run "single-lever" if the diff touches files outside the lever's declared list. Pure-code levers use `MODE=candidates` first (free), then one `MODE=propose` confirmation.
3. **Accept** only if all hold on `train` (`core`): `scoreAdj` improves by at least `max(0.02, 2 x sigma)` with the bootstrap CI of the paired difference excluding 0; **mean cost per proposal does not rise by more than 20%** over the baseline (cost over all cells, failed ones included); failure rate (non-`expectMet` failures) does not rise by more than 2 pp; hard-gate violations stay 0; `PRICE_WINDOW` NO_MATCH count does not rise. Then run **once** on `validation` (`core`): `scoreAdj` must not drop by more than `sigma` and the same cost and gate rules apply; if the judge ran, `overall` must not drop by >= 0.3. Only then is the change kept (committed by a human, with the run id in the message); otherwise reverted.
4. **Overfitting control.** Validation is touched at most once per accepted candidate and at most 5 times between baselines; after 5 accepted changes (or any change to the briefs) re-baseline on `full` including validation, and, when budget allows, replace 4 validation briefs by newly written ones (the replaced ones move to train). Briefs are never edited to make a run pass.
5. **Order of work suggested by the first evidence** (each is its own experiment): (E1) surfaces: `priceMin = 0`; (E2) objects: a second, relaxed query (`[0, min(available, 4 x unitBudget)]`) only for slots whose strict window returned nothing, leaving `candidatesFor` contract ("never relaxes a filter") untouched; (E3) `NOTHING_PLACED` when only finishes were chosen (`pipeline.ts:233`) as a policy decision, not a lever; (E4) budget-share smoothing; later prompt and effort levers.

## Tests of the harness itself (run in normal `pnpm test`, no network)

- `renderProposalText` snapshot over a `World` proposal (deterministic, <= 2 500 chars, contains no ids/emails).
- Scoring unit tests with hand-built `ProposalCore`s: coverage/adjusted coverage, gate, `expectMet`, histograms, `noMatchCause` classifier with a fake probe.
- Aggregation/bootstrap determinism (fixed seed), resume-skip by `cellKey`, split freeze (hash of `briefs.json` asserted), DB-name guard (rejects `keyif`, `keyif_catalog`), spend-cap pre-check, judge-output zod schema (accepts valid, rejects out-of-range / unknown issue), batch shuffle determinism.
- The live file contains no assertion on model output content; it asserts only that results were written and that no hard-gate violation exists (a violation fails the run and is printed as a count).

## Files

New: `apps/api/test/live/eval/{eval.live.ts, run-cell.ts, score.ts, aggregate.ts, report.ts, judge-export.ts, judge-merge.ts, render-proposal.ts, briefs.json, draft-cases.json, catalogue.fixture.json, seed-catalogue.ts}`, unit specs next to them in `apps/api/src/ai/eval/` or `test/live/eval/*.spec.ts` (the default vitest config must keep not matching `test/live/**`; place specs under `src/ai/eval/`), `.gitignore` entry for `out/`. Modified: `pipeline.ts` (S1), `apps/api/package.json` (optional `eval:seed` script), `.env.example` (document `RUN_AI_EVAL`, `AI_EVAL_*`).

## Acceptance

1. Without `RUN_AI_LIVE=1`/`RUN_AI_EVAL=1`, or with `CI`, or without `AI_EVAL_DATABASE_URL`, the suite is skipped (or throws on `CI`) and nothing connects anywhere.
2. `MODE=candidates` baseline on the fixture reproduces the 2026-10-29 failure: `PRICE_WINDOW` NO_MATCH > 0 for kanepe/avize-sarkit/lambader/parke in the generous tier. After E1/E2 it is 0 and nothing else regresses.
3. A `core` propose run under `AI_LIVE_MAX_USD=0.50` finishes or truncates cleanly with a valid `results.json` and `report.md`; spend never exceeds the cap by more than one cell.
4. Two runs with the same config and catalogue hash differ only in model nondeterminism; the report prints `sigma` from the repeat.
5. The judge phase refuses to start at >= 85% weekly usage or when the usage cannot be read, and records before/after.
6. Unit tests above pass in the normal suite; no new dependency.

## Verification commands (implementation stage only)

```
createdb keyif_ai_eval && DATABASE_URL=.../keyif_ai_eval pnpm --filter @keyif/api exec prisma migrate deploy
AI_EVAL_DATABASE_URL=.../keyif_ai_eval pnpm --filter @keyif/api exec tsx test/live/eval/seed-catalogue.ts
RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL=... MODE=candidates AI_EVAL_MATRIX=core pnpm --filter @keyif/api test:ai-live -- test/live/eval
RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL=... AI_LIVE_MAX_USD=0.50 MODE=propose AI_EVAL_MATRIX=core AI_EVAL_SPLIT=train AI_EVAL_REPEAT=2 pnpm --filter @keyif/api test:ai-live -- test/live/eval
pnpm --filter @keyif/api test            # harness unit tests, no network
```

## Open decisions for the owner

1. Fixture DB (chosen) versus keeping `keyif_ai_e2e` after a one-off clean-up: the first costs one seeding script, the second would stay polluted by other suites.
2. Whether `full` (144 cells, may truncate at $0.50) or `core` is the default report; this spec defaults to `core`.
3. Which Claude Code model the judge subagents use (cheapest adequate; recorded per run).

## Owner decisions (2026-10-29)

1. **Finishes-only outcome:** when the band funds only finishes (floor/wall/ceiling) and no object can be placed, the proposal returns the finishes (allowance debited) and lists the objects as unplaced with an over-budget reason; `NOTHING_PLACED` is kept only when neither objects nor finishes could be chosen.
2. **Eval catalogue:** a new reproducible fixture DB `keyif_ai_eval`, built from a committed JSON with a content hash; realistic prices may be read from `keyif_catalog` read-only.
3. **Judge:** Claude Code subagents on **Sonnet** (owner's subscription, not the API credit); the orchestrator reads weekly usage before/after each wave and stops at 85%.
4. **Budget:** `AI_MONTHLY_BUDGET_USD` stays at 20; the owner has USD 100/month on the Console and will raise limits later if needed.
