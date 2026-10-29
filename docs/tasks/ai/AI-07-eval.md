# AI-07 — Offline eval harness for the proposal pipeline

Status: specification only, 2026-10-29, revised after `AI-07-spec-review.md` (see "Review disposition"). No code, dependency, migration, commit or paid call is part of writing this file. Builds on AI-04 (`apps/api/src/ai/propose/**`) as committed on `feature/ai-assistant` plus the **NO_MATCH fix** that is in flight in the working tree (surface floor removed, relaxed object query, `unplaced[].cause`, finishes-only proposals, exported `candidateSlotFor`); wherever this file says "the fix" it means that change, and the implementation of AI-07 starts only after the fix is committed (its sha is written into "Already done by the NO_MATCH fix"). `AI-00-plan.md` row AI-07 ("25 briefs x 6 room templates, code-scored") is refined here; two of its numbers are overridden by the owner (see "Spend"): the cap is **$0.50 per run** (plan said $5) and the key is the one `liveConfig()` already loads. AI-05 room-draft evaluation is **not** part of AI-07 (deferred to AI-07b, see "Out").

## Why this exists (evidence from the first real run)

The only live proposal run so far (living-room, band 20 000 - 200 000 TRY, FULL_ROOM, a real Haiku brief) placed 2 of 8 slots plus wall paint; kanepe, tv-unitesi, avize-sarkit, lambader and parke came back `NO_MATCH`. The cause was deterministic and had nothing to do with the model: the per-slot price window built in `ProposalPipeline` (`min = 0.3 x unitBudget`, `max = 1.25 x unitBudget`, surfaces via `surfaceUnitWindow`) excluded every real catalogue product (a 58 900 TRY sofa needs a 47 100+ TRY unit budget, i.e. 44% of the whole furniture layer; a 180 TRY/m2 parquet is below the 284 TRY/m2 floor that a 10% floor share creates over 22.7 m2). Every unit test and the existing live test missed it because `World` (`__fixtures__/world.ts`) prices a sofa at 9 000 - 38 000 TRY against a 30 000 - 90 000 band. An eval over a **realistic catalogue** and the **real `CandidateQueryService`** would have flagged it on the first run. That is the job of this harness: catch pipeline-quality regressions that mocks cannot, score them by code, and give the team a safe loop for tuning levers.

## Already done by the NO_MATCH fix (commit `ff6d052`, fill in when committed)

The levers that the first evidence pointed at ship in the fix, before the harness exists. The harness measures them; it does not implement them.

| Change in the fix | Consequence for AI-07 |
| --- | --- |
| `candidateSlotFor(slot, budget, room, roomType)` exported from `pipeline.ts` (strict window: objects 0.3x - 1.25x unit budget; surfaces via `surfaceUnitWindow`) | Seam S1 exists. It is only the **strict** window and is used by unit tests only, never re-composed by the harness (see M3 in "Drivers"). |
| `surfaceUnitWindow` has `min = 0` | Former experiment E1 is done. |
| `relaxedSlotFor` + private `nearestToBudget` + `RELAXED_POOL` and a second `candidatesFor` inside private `fetchCandidates`: one relaxed query `[0, min(available, RELAXED_UNIT_FACTOR x unitBudget)]` for an object slot whose strict window was empty and whose category is not empty | Former experiment E2 is done. The relaxed step lives in the private method, which is why `MODE=candidates` runs the real pipeline. |
| `CandidateResult.emptyCause: 'CATEGORY_EMPTY' \| 'PRICE_WINDOW'` from `anyAtAnyPrice` (keeps the `roomType`, `has3d` and `surfaceTarget` filters), carried into `ProposalCore.unplaced[].cause` | A first-level cause comes for free. It is coarser than what scoring needs (it conflates a roomType filter with an empty catalogue, and after the relaxed query it describes the relaxed query), so scoring re-classifies (see `noMatchCause`). |
| `NOTHING_PLACED` only when neither objects nor finishes were chosen | Owner decision 1 is implemented. Finishes-only OK cells enter scoring (see "Code scoring"). Former experiment E3 is deleted. |

## Scope

In: a gated, local-only harness under `apps/api/test/live/eval/`; a brief corpus; a reproducible catalogue fixture and a guarded database entry point; code scoring; an optional judge restricted to the validation gate, run by Claude Code subagents; spend/usage caps; JSON + markdown outputs; the improvement-loop protocol; one behaviour-neutral production seam already shipped by the fix.
Out: any CI job, any new paid model or endpoint, any HTTP/mobile/web change, auto-applying changes, fine-tuning, image-based grading, and AI-05 room-draft evaluation (own task AI-07b, with its own cap knob, if wanted).

## Reused pieces (verified in this worktree)

| Piece | Use |
| --- | --- |
| `test/live/guard.ts` | Import first; throws when `CI` is set; `describeLive` gate; `liveAi()` key/base-URL check; `liveMaxUsd()` reads `AI_LIVE_MAX_USD`; `recordLiveSpend` shared per-run total (file set by `global-setup.ts`); `printTable` for numbers-only stdout. Used unchanged (`liveConfig()` is not altered). |
| `test/live/live-support.ts` | `RecordingUsage` (in-memory ledger + `recordLiveSpend`, `operationUsage`), `MemoryLeaseStore`. One `RecordingUsage` per cell. |
| `vitest.ai-live.config.ts` | Unchanged. `include: test/live/**/*.live.ts` already matches `test/live/eval/eval.live.ts`; `fileParallelism: false`; `src/vitest-config.spec.ts` keeps the default and e2e configs from matching it. Script: the existing `test:ai-live`. |
| `ProposalPipeline`, `inlineLayoutRunner`, `AiClient`, `AiLeaseService` | Built as `ai-propose.live.ts` (`rig()`) does, with `CandidateQueryService`, `ProductsService`, `DesignsService` constructed **by hand** over a `PrismaService` pinned to the eval database (see "Safety gates" 2). No Nest application context. |
| `World` (`__fixtures__/world.ts`) | Zero-cost "fixture mode" smoke of the harness itself (no DB, no network); not the catalogue for scored runs. |
| `seed/rooms/*.json` + `index.json` | The six templates: `bedroom-small` (3.2x3.6), `bedroom-large` (L, 6 vertices, 4.2x4.5), `living-room` (5.4x4.2), `studio` (4.8x5.6), `dining-room` (4.6x3.8), `home-office` (3.4x3.1). Parsed with `RoomDocumentSchema.parse` (see `World.livingRoom()`), seeded as real room rows (see "Catalogue snapshot"). |

## Safety gates (all must hold or the suite is skipped, never failed)

1. `RUN_AI_LIVE=1` (guard) **and** `RUN_AI_EVAL=1` (so `pnpm test:ai-live` alone never starts a multi-cell run) **and** `CI` unset (guard throws).
2. **The database connection is pinned by mechanism, not by promise.**
   - `AI_EVAL_DATABASE_URL` must be set explicitly. Before any import that reads config, the harness sets `process.env.DATABASE_URL = AI_EVAL_DATABASE_URL` (dotenv never overrides variables that are already set, so the dev `.env` `DATABASE_URL` cannot win).
   - The parsed database name must match `/^keyif_ai_eval(_[a-z0-9]+)?$/` and the host must be `localhost`, `127.0.0.1` or `::1`. `keyif`, `keyif_catalog*`, `keyif_mobile*`, `keyif_ai_e2e` and anything else abort before connecting. (`keyif_ai_e2e` is not allowed: it has no fixture and other suites truncate it. Fixture mode uses `World` and needs no database.)
   - The harness builds **no** Nest application context and imports neither `AppModule` nor `AiUsageService`. It constructs `PrismaService(cfg)`, `ProductsService(prisma, cfg)`, `CandidateQueryService(products)` and `DesignsService(prisma, entitlementsStub, cfg)` by hand, so Redis, queues and the real usage ledger are never instantiated.
   - Immediately after `$connect()` it runs `SELECT current_database()` and aborts unless the result matches the same regex.
3. `liveAi()` passes (real `api.anthropic.com`, key from `config.ai` only). Nothing prints a key, prompt, brief text, candidate row or model output to stdout; results files are local and git-ignored (`apps/api/test/live/eval/out/`, `AI_EVAL_OUT` overrides).
4. The user-facing limits (daily 10 proposals, per-user USD, allowance, throttle) are bypassed **by construction**: the harness calls `ProposalPipeline.run` directly, like `ai-propose.live.ts`, with `RecordingUsage` instead of `AiUsageService`. It therefore does not write `ai_calls` or receipts.

## Catalogue snapshot (decision)

**Decision: a reproducible fixture database `keyif_ai_eval`, built from a committed fixture file; neither `keyif_ai_e2e` as is nor `keyif_catalog`.**

| Candidate | Finding (queried read-only on 2026-10-29) | Verdict |
| --- | --- | --- |
| `keyif_ai_e2e` as is | 78 products (51 OBJECT, 27 SURFACE incl. 9 DRAFT) but polluted by other e2e suites (`leaf-ast-*`, `leaf-msg-*`, "Finish f-mvtwaj..." at 250 TRY, "Renamed"); 1 hali, 1 lambader, 0 `tv-unitesi`, no appliances/bath/kitchen; one surface vendor is `PENDING`; it mutates whenever an e2e run touches it, so two eval runs are not comparable. | Fine for the manual smoke already done. Not a measuring instrument. |
| `keyif_catalog` (another worktree) | 312 ACTIVE OBJECT products, 4+ per leaf category (kanepe 14, sehpa 9, hali 10, tv-unitesi 4, avize 7, lambader 7) but **its schema does not match**: 35 migrations vs 48 here; no `product_surface_specs` table (surface products cannot exist, `parke` and `boya` have 0 ACTIVE products), no `ai_calls`/receipt/allowance tables, `20261023080000_product_kind_foundation` and `20261027213000_surface_draft_admission` differ from this branch's chain. | **Read-only price source, once** (see "Price extraction"). Never the eval target; never written by the harness or the seeder. |
| New fixture DB (chosen) | Built by the guarded `eval:db` entry point with this branch's migrations, then seeded from `catalogue.fixture.json` (committed). | Reproducible, schema-exact, comparable across runs. |

**`eval:db` (the only way the database is created).** One guarded tsx entry point, `pnpm --filter @keyif/api eval:db`, reads `AI_EVAL_DATABASE_URL`, refuses unless the parsed name matches `/^keyif_ai_eval(_[a-z0-9]+)?$/` **and** the host is local, then does `DROP DATABASE IF EXISTS` / `CREATE DATABASE` / `prisma migrate deploy` (child process with `DATABASE_URL` set explicitly to the checked URL) / seed, and finally re-checks `current_database()`. The database is dedicated, so the seeder owns the whole database: it is dropped and recreated, with no per-object ownership bookkeeping. There is no other documented way to migrate or seed it.

**Fixture content rules.**
- One approved vendor per 3 price tiers.
- **>= 5 ACTIVE products** for kanepe, sehpa, hali, avize-sarkit, lambader, yatak, yemek-masasi (thin categories overstate window misses with `CANDIDATE_LIMIT` and `PRICE_ASC`) and **>= 3** for every other leaf category the briefs can plan: koltuk, berjer, yan-sehpa, tv-unitesi, masa-lambasi, duvar-aplik, komodin, gardirop, calisma-masasi, calisma-koltugu, sandalye, kitaplik, konsol-dresuar, perde, tablo; surfaces parke x4, boya x6, duvar-kagidi x2, fayans x2; kapi x3, pencere x3. Two categories listed in `emptyCategories` of the fixture (proposed: `bitki`, `ayna`) have **zero** ACTIVE products on purpose; they are the only source of `PARTIAL_OK` briefs and of `CATEGORY_EMPTY_STATIC`.
- Each category spans **budget / mid / premium** prices (percentiles 15/50/85, rounded). Surfaces use realistic TRY per m2 / per litre (parke 180 - 900, boya 330 - 900 per litre).
- Every OBJECT has a current VALIDATED asset with an inert GLB URL (as `ai-candidates.e2e.ts` does), real-looking dims, correct `anchorType`, style/colour/material tags drawn from the vocabularies in `propose/vocabulary.ts`; 1 in 3 products has 2 - 3 variants with positive `priceDelta`. `room_types` live on **categories** (`schema.prisma`) and come from the migrations, so the fixture sets nothing there. A handful of deliberate traps: one product with no validated asset, one `PENDING` vendor product, one oversize sofa (3.4 m) that cannot fit `bedroom-small`, one bundle (`set`).
- **Rooms and user.** The seeder also creates one eval user (UUIDv5) and the six template rooms (`seed/rooms/*.json`, `RoomDocumentSchema.parse`, UUIDv5 ids keyed by template key). `designs.evaluate(roomId, ...)` reads the room row (`findUniqueOrThrow`), and so do the pipeline's final validation and the harness's re-evaluation; `runCell` uses these room ids.
- `catalogue.hash` = sha256 over the sorted tuples (slug, name, kind, price, currency, status, vendor status, asset version, variant deltas, tags) plus `emptyCategories`. Printed into every results file; two results files are comparable only when `catalogue.hash` and `config.hash` match.

**Price extraction (one-off, read-only).** `extract-prices.ts` connects to `keyif_catalog` with `PGOPTIONS='-c default_transaction_read_only=on'`, runs a single `SELECT` of `(category slug, price)` for ACTIVE OBJECT products, and **fails on any slug unknown to this branch's category tree** (`20261022101000_catalog_v2_tree`). It writes percentiles only into `catalogue.fixture.json` with `source: { db: 'keyif_catalog', at, rowCount }`. Surface, door and window prices are hand-set (ranges above) and marked `source: 'manual'`. Product names are synthetic, not copied (no licence or ID questions, and names do not leak style hints). The harness and the seeder never connect to `keyif_catalog`.

## Brief corpus

`apps/api/test/live/eval/briefs.json`: **24 Turkish briefs** (each `{ id, text, roomHint, styleHint, bandTier, band:{min,max}, expect, essentials, split }`), written by hand, <= 400 chars, no personal data. Coverage matrix (every cell at least once):

- Room intent: salon x6, yatak odası x4, yemek odası x3, çalışma/ofis x3, stüdyo x3, genç/çocuk x1, belirsiz ("evimi güzelleştir") x2, an English-mixed brief x1, a brief that names a product/colour/material that does not exist x1.
- Style: İskandinav, japandi, modern, endüstriyel, klasik, rustik, bohem, minimalist, "belli değil".
- Budget tier (TRY, total band max): **tight** 25 000 - 45 000 (x6, includes 2 `expect: 'BUDGET_TOO_LOW'` that must fail cleanly), **mid** 90 000 - 200 000 (x10), **generous** 400 000 - 900 000 (x8). Band min = 25% of max. The tight and generous tiers are what exposes window/budget-split bugs; do not drop them.
- `expect` ∈ {`PLACED` (default), `BUDGET_TOO_LOW`, `PARTIAL_OK`}. `PARTIAL_OK`: the brief asks for categories deliberately missing from the fixture (`emptyCategories`); it is scored like `PLACED`, and those categories form the static exclusion set for the `Adj` metrics. After owner decision 1 (finishes-only outcome), a `MODE=candidates` dry run must confirm that the two tight `BUDGET_TOO_LOW` briefs still end in `BUDGET_TOO_LOW` (a must-have object above the band max) and not in a finishes-only OK; if one does not, the brief is rewritten **before** the first baseline.
- `essentials`: 2 - 4 object category slugs per brief, hand-written and frozen (what a person asking this brief would call a failure to miss, e.g. salon: kanepe, sehpa, hali). They are independent of what the model plans. An essential never names an `emptyCategories` slug except in `PARTIAL_OK` briefs (where it is removed from the `Adj` denominator).
- `split`: `train` for 16, `validation` for 8. **Validation is hand-picked and stratified by tier: 2 tight (one of them `BUDGET_TOO_LOW`), 3 mid, 3 generous**, and by room as far as possible (at least salon x2, yatak x1, ofis or stüdyo x1, belirsiz x1). Assigned once by hand, **frozen in the file**, protected by a `briefs.json` hash assertion in a unit test. A brief never changes split except by the replacement rule in the loop.

The matrix `full` = 24 briefs x 6 templates = **144 cells**. The matrix `core` = each brief x its 2 best-matching templates (`roomHint` mapping stored in the file) = 48 cells (32 train, 16 validation) and is the unit of the improvement loop. `AI_EVAL_MATRIX=core|full`, `AI_EVAL_SPLIT=train|validation|all`, `AI_EVAL_REPEAT=n` (default 1).

## Drivers and modes

All modes run the same cell function `runCell(brief, template, config) -> CellResult` and append one JSON line per cell as soon as it finishes (crash- and cap-safe; a re-run with the same `AI_EVAL_RUN_ID` skips cells already present for the same `cellKey = sha256(briefId, templateKey, config.hash, catalogue.hash, repeat)`).

1. **`MODE=candidates` (A1 only, then stop).** Runs the **real `ProposalPipeline.run`** with a **replay AI port** in `ports.ai`:
   - `feature: 'brief'` is answered from the brief cache through `request.parse(cachedJson)` (so the zod check still runs); on a cache miss it makes the real A1 call and stores the validated JSON.
   - `feature: 'selection'` throws a sentinel `EvalStop`, which the harness maps to outcome `STOPPED_AT_SELECTION` (never a failure; it must propagate through `StageRunner`, which rethrows non-`AiError`s, and a unit test asserts it).
   - The S2 recorder (a decorator around `ports.candidates`) records every `(CandidateSlot, CandidateContext, CandidateResult)`, strict and relaxed. Nothing is re-composed from `candidateSlotFor`: the relaxed retry, the re-sorting and slicing, the phase deadline and the `BUDGET_TOO_LOW` feasibility check are exercised exactly as in production, and a lever applied to the pipeline needs no second implementation in the harness.
   - Scores pre-selection coverage and NO_MATCH causes. After the cache is warm, any pure-code lever (window, budget split, ranking, `CANDIDATE_LIMIT`, relaxed policy) costs $0.
   - **Brief cache key (cache-neutral to code levers):** `briefKey = sha256(briefId, templateKey, repeatIndex, sha256(briefPrefix()), sha256(JSON of the brief provider schema), sha256(styles), model, effort, firstMaxTokens, retryMaxTokens, priceBand, maxNewItems)`; path `out/brief-cache/<briefKey>.json`. `config.hash` is **not** part of it.
2. **`MODE=propose` (default).** Full `FULL_ROOM` pipeline (A1, A4, A5, optional repair). `allowMoveManual:false`, `pinned:[]`, empty scene, `maxNewItems:15`, styles `DEFAULT_STYLE_VOCABULARY` (as the live test). `AI_EVAL_REUSE_BRIEF=1` replays the cached A1 brief here too (same replay port, no `EvalStop`), which removes A1 noise from selection/relations/effort experiments and makes the paired comparison tighter; A1 cost is then $0.

**Seams in production code.**
- **S1** — `candidateSlotFor(slot, budget, room, roomType)` exported from `pipeline.ts` (shipped by the fix, behaviour-neutral). Used by unit tests only.
- **S2** — none needed in production: `ProposalPipeline`'s candidates port is already decorable (`ports.candidates`); the harness wraps it with the recorder and replaces `ports.ai` with the replay port in `MODE=candidates`.

**Warm-up.** Before the first cell the harness warms the database (one `candidatesFor` per category). A slot with no recorded result is `PHASE_TIMEOUT` (the 5 s candidate phase leaves unfinished slots as `NO_MATCH`; the fix adds a count query and a relaxed query per empty slot, which lengthens the phase). A cell with any `PHASE_TIMEOUT` is `invalid` (see "Invalid cells").

## Code scoring (per cell)

Inputs: the `ProposalCore` (or the `AiProposalFailedException` code), the ledger from `RecordingUsage.operationUsage`, wall time, the S2 recording, and an **independent re-evaluation** `reEval` of `core.scene` with `designs.evaluate` + `layoutUnreachableOpenings` (the pipeline already enforces both; the harness re-checks so a regression in the pipeline's own gate is caught). The harness trusts nothing the pipeline asserts about itself (`core.band.withinMax` is a literal `true`).

| Metric | Definition |
| --- | --- |
| `outcome` | `OK`, or the failure code (`NO_CANDIDATES`, `NOTHING_PLACED`, `BUDGET_TOO_LOW`, `SAVE_RULES:<stage>`, `BASELINE_BLOCKED`, `RETRIES_EXHAUSTED`, `AI_REFUSAL`, `TIMEOUT`, ...), or `STOPPED_AT_SELECTION` (candidates mode). |
| `essentialCoverage` | essential categories of the brief with >= 1 placed instance / essentials. Independent of what the model planned. Finishes-only OK cells count every object essential as unplaced. |
| `slotCoverage` | over **instances**: Σ min(placed instances, `count`) / Σ `count` for object slots (placed instances = items of the slot), and 1/0 for finish slots (`FLOOR WALL CEILING` and openings); `requested` includes dropped slots. Also per layer (`FLOOR WALL CEILING DOOR WINDOW LIGHTING APPLIANCE TEXTILE FURNITURE`). Placing 1 of 4 chairs earns 1/4. |
| `layerCoverage` | layers with >= 1 placed instance / layers with >= 1 requested slot. |
| `requestedInstances` | Σ `count` over object slots (guard against "coverage by planning less"). |
| `slotCoverageAdj`, `essentialCoverageAdj` | same, with slots (essentials) whose category is in **`CATEGORY_EMPTY_STATIC`** removed from the denominator. `CATEGORY_EMPTY_STATIC` is a property of `(category, kind, surfaceTarget, catalogue.hash)` only, **without roomType**, computed once per run from the fixture and stored in `results.json`. A NO_MATCH whose category is non-empty without the roomType filter is `ROOM_TYPE` (a pipeline defect, i.e. a lever) and **stays** in the denominator. |
| `budgetFit` | `1` when `min <= reEval.cost.total <= max`; `total/min` when below min; `0` for a failed cell. Also `utilisation = total/max`. |
| hard gates | (all must hold) `outcome = OK`; `blockIssues = 0` (count of `BLOCK` issues in `reEval`; `warnCodes` are histogrammed, not gated); `walkwayOk` (`layoutUnreachableOpenings(...).length === 0`); `withinMax` = `reEval.cost.total <= band.max + 1e-6` (the scene starts empty, so its total equals the proposal total); no AI-placed item in `reEval.cost.unpriced`; `|core.band.proposalTotal − reEval.cost.total| <= 0.01`. |
| `unplacedHistogram` | counts of `core.unplaced[].reason` (global and per category). |
| `noMatchRate` | slots with reason `NO_MATCH` / `requested`, globally and per category. |
| `noMatchCause` | for each `NO_MATCH` slot, from the S2 recording and **re-calls through the real `CandidateQueryService`** (no hand-written SQL probe, which would duplicate `ProductsService.list` + `evaluate` filters and drift). Order: `PHASE_TIMEOUT` (no recorded result for the slot) → `CATEGORY_EMPTY_STATIC` → `ROOM_TYPE` (re-call with the recorded slot minus roomType and minus price returns eligible products) → `OVER_AVAILABLE` (cheapest eligible product costs more than the band max, the harness's proxy for `available`) → `OVER_RELAXED` (cheapest eligible costs more than the recorded relaxed ceiling `min(available, 4 x unitBudget)`, or than the strict ceiling when no relaxed query ran) → `STRICT_WINDOW_ONLY` (an eligible product exists inside the relaxed window, yet the slot ended NO_MATCH). `NO_FIT` and `NO_USABLE_ASSET` come straight from `emptyReason`. Only **`STRICT_WINDOW_ONLY`** has a target of 0; `OVER_RELAXED` and `OVER_AVAILABLE` are legitimate (widening the window until junk fits is not a goal). |
| `cheapPickRate` | picks with `unitPrice < 0.25 x unitBudget` / picks (unit budgets from the exported pure `unitBudgets()` over the cell's recorded plan). Guards against "coverage by junk" from the relaxed query. |
| `finishesOnlyRate` | OK cells whose proposal holds finishes and no object, per tier. |
| `costUsd`, `tokenCostUsd`, `calls`, `tokens`, `stageCosts` | from the ledger. `tokenCostUsd` = (input + cacheRead + cacheWrite tokens) x input rate + output x output rate: **cache-neutral**, used by the cost rule. Actual `costUsd` (with cache read/write tokens) is reported next to it. |
| `latencyMs` | wall time of `pipeline.run`; per-stage `durationMs`; aggregate p50/p95. |
| `downgrades`, `repairUsed` | counts, for context. |

**Composite code score** (used by the loop):
`score = gate x (0.40 x essentialCoverage + 0.30 x slotCoverage + 0.15 x layerCoverage + 0.15 x budgetFit)`, with `gate = 1` only when all hard gates hold; a failed cell scores 0. `scoreAdj` substitutes `essentialCoverageAdj` and `slotCoverageAdj`. Cost and latency are **constraints**, never part of the score.

**Cells with `expect != PLACED` are excluded from `score`.** They are reported as `expectMetRate` (`BUDGET_TOO_LOW` briefs must end in that failure code; it must not fall), so a constant-1 cell never dilutes a difference.

**Invalid cells.** A spend-stop error (`recordLiveSpend`), `AI_BUDGET_EXCEEDED`, `COST_CAP`, a `PHASE_TIMEOUT` slot, or a candidate-phase deadline hit is mapped by `runCell` to `aborted`/`invalid`. Such cells are written to `cells.jsonl` with `excluded: true` and never enter scores, the failure rate or paired comparisons (the pair is dropped). A run containing any `invalid` cell is marked **not comparable** in `results.json` and the report.

Aggregates: mean and bootstrap 95% CI (1 000 resamples, fixed seed) **per split only**; per-room and per-tier tables show the mean with `n` and no CI (2 - 5 cells each). The paired difference between two runs uses a paired bootstrap on cells.

Cap/noise facts for planning: `AI-04` expects $0.003 - 0.005 per proposal; the one real run cost $0.0014 with a warm cache. `full` is 144 cells = about **$0.20 - 0.70**, so `$0.50` can truncate it. Truncation is a legal outcome (`aborted: SPEND_CAP`, partial results, the report states `n/144`); the default run is `core` (48 cells, about $0.07 - 0.25).

## Optional quality judge (no paid API; validation gate only)

The judge is **not** part of the vitest run and never calls a provider. It uses Claude Code subagents on **Sonnet** (owner decision 3) on the owner's subscription, driven by the orchestrator session, with a hard usage stop. **Scope: the validation gate only.** It grades the validation cells of the baseline (once per baseline) and of each candidate that already passed train. It never grades train cells, `full` runs or every `OK` cell of a run. It exists only to veto, never to score.

1. **Export.** `judge-export` writes, for the `OK` validation cells of the baseline run and of the candidate run, a text file `out/<candidateRunId>/judge/inbox/<opaqueId>.txt` via the pure function `renderProposalText(core, room, names)` and a `rubric.md`. **Baseline and candidate renderings are shuffled together into the same batches** (seeded shuffle, batches of 10 + 2 anchors, below), which cancels batch drift. Files carry **no** code score, config label, model name, run id or baseline/candidate marker; the opaque-id to (run, cell) mapping is kept in orchestrator-only `judge/key.json`, outside the inbox.
2. **Rendering (<= 2 500 chars, deterministic):** brief text; band; room: template name, W x D, ceiling, each opening (type, wall index + compass, width, offset); finishes (floor, walls, ceiling, lighting preset); per placed item `category "name" price, WxDxH m, position (x,z), rotation, nearest wall + distance, facing, distance to its 2 nearest neighbours, relation (against/under/above)`; unplaced slots with reason; then a coarse top-down ASCII grid (0.3 m per character, items as their first letter, openings as `D`/`W` on the border). **Truncation order** when over budget: content is kept in the order brief, room, grid, items (sorted by size), unplaced slots; cutting starts from the end, and cut items are replaced by a "+k more" marker.
3. **Rubric (fixed, versioned `rubric.v1`).** Scores 1 - 5, anchors written out: `styleCoherence` (chosen products, colours, finishes vs the stated style), `placementSense` (seating/TV/table relations, circulation to doors, nothing in front of windows or openings, rug under the group, lighting where it is useful), `briefFidelity` (what the brief asked for vs what the room contains, honestly counting unplaced), `overall`; plus `issues[]` from a closed enum (`BLOCKS_DOOR`, `FLOATING_ITEM`, `CRAMPED`, `WRONG_STYLE`, `MISSING_ESSENTIAL`, `ODD_PRICE_BALANCE`, `UNLIT`, `NONE`) and a <= 140 character Turkish or English comment. Output is one JSON file per batch validated with a plain zod schema; invalid files are rejected, not repaired.
4. **Calibration.** Each batch includes 2 **anchor** renderings with known scores (one deliberately good, one deliberately bad: sofa across the door, rug under nothing, 3 unrelated lamps in a row). A batch whose anchor scores deviate by more than 1 point on average from the known values is discarded and re-run once; two failures stop the judge phase.
5. **Subagents.** One **Sonnet** subagent per batch (recorded in `judge.meta.json`), read-only tools plus Write for its single output file; never more than 3 running at once; **at most 8 subagents per judge phase** (re-runs included); a subagent reads only its batch files and `rubric.md`. The validation gate is about 32 renderings plus about 10% double-graded, i.e. 3 - 4 batches.
6. **Usage guard (orchestrator duty, written into the run instructions).** Open the weekly usage figure in the owner's browser (claude-in-chrome: navigate to the Claude settings usage page, read the weekly limit percentage with `get_page_text`) and store it as `usageBefore`. **If it is already >= 85% do not start.** Read it once more at the end as `usageAfter`; `judge.meta.json` records before, after, delta, the subagent count and the batches done. There are **no per-wave reads** (the page reports whole percent, so one phase shows a delta of 0 - 1% and waves cannot be resolved); the cap of 8 subagents is the in-phase bound. If the page cannot be read, the owner may type the figure; otherwise the judge phase does not start (fail closed). If the cap or a double failure leaves the phase incomplete, the report states `judged k/N` and the veto is **inconclusive**: it is shown, not applied, and the human decides.
7. **Merge.** `judge-merge` validates and merges outboxes into `results.json` (`judge.scores`, `judge.agreement` = mean absolute difference and per-cell SD on cells judged twice by different batches, `judge.coverage = k/N`). Judge numbers never feed `score`; they are a second column. **Veto:** the paired mean drop of `overall` (candidate minus baseline, per cell) is at least `max(0.3, 2 x sd / √16)`, where `sd` is the measured judge per-cell SD from `judge.agreement`.

## Spend and runtime caps

- `AI_LIVE_MAX_USD` is the only dollar knob; recommended `0.50` (default of the guard remains `0.10`, so a bare run is safe). It caps the **runId**, not the invocation: on start the harness reads `cells.jsonl` of `AI_EVAL_RUN_ID`, sums `costUsd`, and writes that sum into `AI_LIVE_SPEND_FILE` before the first cell (the guard otherwise starts a fresh spend file per vitest invocation). A resume therefore needs `AI_EVAL_RUN_ID` set explicitly; without it a new runId is minted.
- Before each cell the loop stops when `spent + PROPOSE_COST_CAP_MICRO_USD / 1e6 > cap` (that is $0.02, the pipeline's hard per-proposal ceiling, enforced by worst-case projection before every provider call). With that rule the cap is never exceeded (up to projection error); the report states the margin.
- **No config deviation.** `liveConfig()` is used unchanged (it keeps `AI_MONTHLY_BUDGET_USD=0.25`). One `RecordingUsage` and one `AiClient` per cell keep the client's monthly ceiling at 0.25 per cell, far above $0.02, so the client never trips before the run-level stop. Owner decision 4 concerns the real environment and is untouched.
- Per-cell deadline: the pipeline's own 60 s; `testTimeout` override to 90 s per cell via `it(..., 90_000)`; `AI_EVAL_CONCURRENCY=1` (leases are per user and one user id is used per cell id `eval-<cellKey>`).

## Outputs

`out/<runId>/` (git-ignored; `runId = <utc timestamp>-<config.hash[0..7]>`, or `AI_EVAL_RUN_ID`):
- `results.json`: `{ runId, label, mode, matrix, split, repeat, comparable, catalogue:{hash,products,emptyCategories,categoryEmptyStatic}, config:{hash, diffHash, diffStat, headSha, model, effort per stage, maxTokens per stage, env knobs, prompt hashes, briefsHash}, spend:{usd, cap, aborted?}, cells:[CellResult], noise:{sigmaC, sigmaDelta32, sigmaDelta16}, aggregates:{overall, perSplit(with CI), perRoom(n), perTier(n), perLayer, unplacedHistogram, noMatchByCause, expectMetRate, finishesOnlyRate, cheapPickRate, requestedInstances, cost:{mean,p95,tokenCostMean}, latency:{p50,p95}}, judge? }`.
- `config.hash = sha256(HEAD sha, sha256(git diff HEAD -- apps/api/src packages/scene-engine packages/scene-schema, excluding apps/api/src/ai/eval/**), env knobs, prompt hashes, model, briefs.json hash)`. Two experiments that edit the same file therefore never collide on `cellKey`, and a resume never skips a new experiment's cells. `AI_EVAL_LABEL` is a free label set by the human for the lever under test; the diff hash and `git diff --stat` are the evidence (the harness does not enforce a single-lever rule).
- `cells.jsonl` (append-only, the resume log), `report.md` (tables: headline score with CI, per-split, per-room x tier heat table with `n`, per-layer coverage, unplaced reasons and NO_MATCH causes top 10 categories, worst 5 cells with their ids so they can be rendered and read, cost and latency, `sigmaC`, `sigmaDelta32`, `sigmaDelta16`, judge section when present), `judge/` as above.
- stdout: numbers and fixed labels only, via `printTable`.

## Improvement loop (offline, one lever at a time)

Levers and where they live (symbols, not line numbers): candidate window (`candidateSlotFor`, `surfaceUnitWindow`), the relaxed step (`relaxedSlotFor`, `RELAXED_POOL`, `RELAXED_UNIT_FACTOR`), `CANDIDATE_LIMIT`, candidate ordering (`PRICE_ASC` in `candidate-query.service.ts`; `nearestToBudget` on the relaxed path only), budget split defaults and normalisation (`vocabulary.ts`, `planSlots` in `slots.ts`), unit-budget weighting (`unitBudgets`), prompts (`briefPrefix`, selection and relations prefixes), `effort` per stage, `firstMaxTokens` / `retryMaxTokens` per stage, the repair policy.

Protocol:
1. **Baseline** on the frozen catalogue, on the branch with the fix: `core`, `train`, `repeat=2` and `validation`, `repeat=1`. Record `baseline.json`. From the two train repeats compute the noise scale (below).
2. **One experiment = one lever = one commit-less working-tree change**, labelled by the human with `AI_EVAL_LABEL`. Pure-code levers use `MODE=candidates` first (free), then one `MODE=propose` confirmation (with `AI_EVAL_REUSE_BRIEF=1` for selection/relations/effort levers).
3. **Noise definition.** Let `d_i = score(rep1) − score(rep2)` per scored train cell. `σc = sd(d_i) / √2` (per-cell noise). For an n-cell paired comparison: `σΔ(n) = σc · √(2/n)` when both runs have 1 repeat, and `σc · √(1.5/n)` when the experiment (1 repeat) is compared with the mean of 2 baseline repeats; n = number of scored paired cells. `MODE=candidates` is deterministic given the cached brief, so `σc = 0` there and the 0.02 floor alone applies. `report.md` prints `σc`, `σΔ(32)` and `σΔ(16)`.
4. **Accept** only if all hold on `train` (`core`): `Δ scoreAdj >= max(0.02, 2 x σΔ(32))` **and** the paired bootstrap 95% CI of the difference excludes 0; **mean `tokenCostUsd` per proposal does not rise by more than 20%** over the baseline (over all cells, failed ones included; cache-neutral so a prompt lever that invalidates the prefix cache or a resumed run does not trip it on timing alone); failure rate (non-`expectMet` failures) does not rise by more than 2 pp; `expectMetRate` does not fall; hard-gate violations stay 0; `STRICT_WINDOW_ONLY` count does not rise; mean `requestedInstances` does not fall by more than 10%; `cheapPickRate` does not rise by more than 10 pp; `finishesOnlyRate` does not rise. Then run **once** on `validation` (`core`, compared with the validation baseline run once): `Δ scoreAdj >= −2 x σΔ(16)` and the same cost and gate rules; if the judge ran, its veto (see "Optional quality judge") must not fire. Only then is the change kept (committed by a human, with the run id in the message); otherwise reverted.
5. **Overfitting control.** Validation is touched at most once per accepted candidate and at most 5 times between baselines; after 5 accepted changes (or any change to the briefs) re-baseline on `full` including validation, and, when budget allows, replace 4 validation briefs by newly written ones (the replaced ones move to train). Briefs are never edited to make a run pass.
6. **Order of work.** The first lever is **E4: budget-share smoothing**; then prompt and effort levers, candidate ordering and `CANDIDATE_LIMIT`. E1 (surface floor), E2 (relaxed object query) and E3 (finishes-only outcome) are done by the fix; the baseline measures them.

## Tests of the harness itself (run in normal `pnpm test`, no network, no database)

- `renderProposalText` snapshot over a `World` proposal (deterministic, <= 2 500 chars, contains no ids/emails); truncation order test.
- Scoring unit tests with hand-built `ProposalCore`s: instance-based coverage and `Adj` variants, `essentialCoverage`, hard gates incl. the re-evaluated `withinMax`/`unpriced`/total-mismatch, `expect != PLACED` exclusion and `expectMetRate`, finishes-only cell, histograms, the `noMatchCause` classifier over a fake candidates port (each cause and the order), `CATEGORY_EMPTY_STATIC` without roomType.
- Replay-port test: driving the pipeline over `World` with the replay AI port (`MODE=candidates`) records slots equal to what a normal `World` run sends, and `EvalStop` propagates through `StageRunner` as `STOPPED_AT_SELECTION`.
- Aggregation/bootstrap determinism (fixed seed), `σc`/`σΔ(n)` formulas on hand-made repeats, resume-skip by `cellKey`, spend seeding from `cells.jsonl` on resume, pre-cell check `spent + 0.02 > cap`, invalid-cell exclusion and `comparable: false`, `config.hash` changes when two different diffs touch the same file, brief-cache key unchanged by a code-only lever, split freeze (hash of `briefs.json` asserted, validation stratification asserted), judge-output zod schema (accepts valid, rejects out-of-range / unknown issue), batch shuffle determinism and baseline/candidate mixing, veto formula.
- **DB guard test** covering these URLs: `keyif`, `keyif_catalog`, `keyif_catalog_v2`, `keyif_mobile_m8`, `keyif_ai_e2e` (all rejected), a non-local host with the right name (rejected), and a URL whose path is `keyif_ai_eval` but whose `current_database()` differs (fake; rejected). Accepts `keyif_ai_eval` and `keyif_ai_eval_x1` on localhost.
- **Wiring grep spec** (like `vitest-config.spec.ts`): the harness wiring never imports `AiUsageService`, `AppModule` or `keyif_catalog`.
- The live file contains no assertion on model output content; it asserts only that results were written and that no hard-gate violation exists (a violation fails the run and is printed as a count).

## Files

New: `apps/api/test/live/eval/{eval.live.ts, run-cell.ts, replay-ai.ts, classify.ts, score.ts, aggregate.ts, report.ts, judge-export.ts, judge-merge.ts, render-proposal.ts, briefs.json, catalogue.fixture.json, seed-catalogue.ts, eval-db.ts, extract-prices.ts}`, unit specs under `apps/api/src/ai/eval/` (the default vitest config must keep not matching `test/live/**`), `.gitignore` entry for `out/`. Modified: `apps/api/package.json` (`eval:db` script), `.env.example` (document `RUN_AI_EVAL`, `AI_EVAL_*`, `AI_EVAL_RUN_ID`, `AI_EVAL_LABEL`, `AI_EVAL_REUSE_BRIEF`). No change to `pipeline.ts` (S1 ships with the fix) and none to `guard.ts`.

## Acceptance

1. Without `RUN_AI_LIVE=1`/`RUN_AI_EVAL=1`, or with `CI`, or without `AI_EVAL_DATABASE_URL`, the suite is skipped (or throws on `CI`) and nothing connects anywhere. A forbidden database name or host aborts before connecting; `current_database()` is checked after connecting.
2. (a) **One-off reproduction of the original failure:** in a temporary worktree at `3c81b1c` (pre-fix), `MODE=candidates` on the fixture shows NO_MATCH for kanepe/avize-sarkit/lambader/parke in the generous tier; the result is recorded in the AI-07 PR, not kept as a CI-style test. (b) **On the branch with the fix,** the classifier reports `STRICT_WINDOW_ONLY = 0`: no NO_MATCH slot for which an eligible product exists inside `[0, min(available, 4 x unitBudget)]`.
3. A `core` propose run under `AI_LIVE_MAX_USD=0.50` finishes or truncates cleanly with a valid `results.json` and `report.md`; spend never exceeds the cap. A resumed run with the same `AI_EVAL_RUN_ID` continues from the recorded spend.
4. Two runs with the same config and catalogue hash have an identical `cellKey` set; the report prints `σc` from the repeat.
5. The judge phase refuses to start at >= 85% weekly usage or when the usage cannot be read (and no figure is typed), runs at most 8 Sonnet subagents on validation-gate renderings only, and records before/after.
6. Unit tests above pass in the normal suite; no new dependency.

## Verification commands (implementation stage only)

```
AI_EVAL_DATABASE_URL=postgresql://localhost:5432/keyif_ai_eval pnpm --filter @keyif/api eval:db
RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL=... MODE=candidates AI_EVAL_MATRIX=core pnpm --filter @keyif/api test:ai-live -- test/live/eval
RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL=... AI_LIVE_MAX_USD=0.50 MODE=propose AI_EVAL_MATRIX=core AI_EVAL_SPLIT=train AI_EVAL_REPEAT=2 AI_EVAL_RUN_ID=... AI_EVAL_LABEL=baseline pnpm --filter @keyif/api test:ai-live -- test/live/eval
pnpm --filter @keyif/api test            # harness unit tests, no network, no database
```

## Open decisions for the owner

Resolved by "Owner decisions (2026-10-29)" below: (1) fixture DB (decision 2); (2) default report `core` versus `full`: `core` stays the default (the unit of the loop), `full` only for re-baselines; (3) judge model: Sonnet (decision 3).

No new open decision.

## Review disposition

Source: `AI-07-spec-review.md` (verdict: approve with changes). Owner decisions are unchanged. All must-fix and should-fix items are applied; nits applied as listed; v1 cuts applied.

| Item | Disposition |
| --- | --- |
| M1 | Applied. New section "Already done by the NO_MATCH fix"; Acceptance 2 split into (a) one-off pre-fix reproduction at `3c81b1c` and (b) `STRICT_WINDOW_ONLY = 0`; causes renamed; E1/E2/E3 moved out of the loop, first lever is E4. |
| M2 | Applied. Safety gate 2: `DATABASE_URL` set before config, hand-built services, no Nest context, `current_database()` check; wiring grep spec. |
| M3 | Applied. `MODE=candidates` runs the real `ProposalPipeline.run` with a replay AI port that stops at selection (`EvalStop`); S1 is for unit tests only; replay-port test added. |
| M4 | Applied. `briefKey` excludes `config.hash`. |
| M5 | Applied. `essentials`, instance-based `slotCoverage`, new composite weights, `requestedInstances` and `cheapPickRate` guardrails. |
| M6 | Applied. `CATEGORY_EMPTY_STATIC` without roomType, `ROOM_TYPE` stays in the denominator, classifier order, re-calls via `CandidateQueryService`. The classifier's `OVER_AVAILABLE` uses the band max as a proxy for the pipeline's internal `available`. |
| M7 | Applied. Seeder creates the eval user and six template rooms; guarded `eval:db` (localhost, `keyif_ai_eval*` only, `keyif_ai_e2e` removed); verification commands rewritten; guard test list. |
| M8 | Applied. `σc`, `σΔ(n)` definitions, train and validation thresholds, `σ = 0` in candidates mode. |
| S1 | Applied. Spend seeded from `cells.jsonl`; `AI_EVAL_RUN_ID` for resume. |
| S2 | Applied. Pre-cell check uses `PROPOSE_COST_CAP_MICRO_USD`; "never exceeds the cap". |
| S3 | Applied. No config deviation; one `RecordingUsage`/`AiClient` per cell. |
| S4 | Applied. Invalid cells, `excluded: true`, `comparable: false`. |
| S5 | Applied. Cost rule on cache-neutral `tokenCostUsd`. |
| S6 | Applied. `config.hash` includes the diff hash; single-lever enforcement cut (human label `AI_EVAL_LABEL`). The diff pathspec excludes `apps/api/src/ai/eval/**` so editing the harness's own specs does not change the hash. |
| S7 | Applied. Hard gates use `reEval`, not `core.band.withinMax`. |
| S8 | Applied. `expect != PLACED` cells excluded from the score; `expect` values renamed; dry-run check of the tight briefs. |
| S9 | Applied. Finishes-only cells pass the gate, `finishesOnlyRate` reported and guarded; E3 deleted. |
| S10 | Applied. Validation hand-picked and stratified by tier; `sha256 mod 3` dropped. |
| S11 | Applied. Warm-up; `PHASE_TIMEOUT` makes a cell invalid. |
| S12 | Applied. One-off read-only `extract-prices.ts`; synthetic names; `room_types` on categories. |
| S13 | Applied. Judge only on the validation gate, mixed batches, 10 + 2 anchors, at most 8 Sonnet subagents, usage read before/after only (refuse at >= 85%), measured veto threshold, truncation order. The owner-decision-3 wording "before/after each wave" is left verbatim; this spec reads it as before/after the judge phase because the usage page cannot resolve waves (needs the owner's nod, no behaviour change otherwise). |
| N1 | Applied (symbols, not line numbers). |
| N2 | Applied (CI per split only, `n` in the heat table). |
| N3 | Applied (plain zod schema, no `providerSchema`). |
| N4 | Applied (draft mode and `draft-cases.json` dropped, deferred to AI-07b with its own cap knob). |
| N5 | Applied (5 - 6 products for thin categories; the spec says >= 5). |
| N6 | Applied (open decisions marked resolved, "Sonnet"). |
| N7 | Applied (Acceptance 4 rewritten). |
| N8 | Applied (`AI_EVAL_REUSE_BRIEF=1`). |
| N9 | Applied (drop and recreate the database). |
| N10 | Not a spec change. For the fix's author: `anyAtAnyPrice` counts listing rows, so a category whose only out-of-window rows are bundles, non-TRY or unusable assets reports `PRICE_WINDOW` instead of `CATEGORY_EMPTY`. Harmless in production; the classifier here re-calls `candidatesFor`, so it is exact. |
| v1 cuts | Draft mode, single-lever diff enforcement, judging every cell, per-wave usage reads, per-room/tier CIs, `providerSchema` for the judge, `sha256 mod 3` split, hand-written SQL probe, per-object seeder ownership: all removed. |

Points still dependent on the fix landing (check when its sha is filled in): `unplaced[].cause` values (`CATEGORY_EMPTY` / `PRICE_WINDOW`) are used only as a hint; `ProposalCore` slot rows must expose `count` and placed item ids for the instance-based coverage (they do today); the exported `unitBudgets()` is used by `cheapPickRate`.

## Owner decisions (2026-10-29)

1. **Finishes-only outcome:** when the band funds only finishes (floor/wall/ceiling) and no object can be placed, the proposal returns the finishes (allowance debited) and lists the objects as unplaced with an over-budget reason; `NOTHING_PLACED` is kept only when neither objects nor finishes could be chosen.
2. **Eval catalogue:** a new reproducible fixture DB `keyif_ai_eval`, built from a committed JSON with a content hash; realistic prices may be read from `keyif_catalog` read-only.
3. **Judge:** Claude Code subagents on **Sonnet** (owner's subscription, not the API credit); the orchestrator reads weekly usage before and after the judge phase (the usage page shows whole percent, so per-wave reads measure nothing) and refuses to start or stops spawning at 85%.
4. **Budget:** `AI_MONTHLY_BUDGET_USD` stays at 20; the owner has USD 100/month on the Console and will raise limits later if needed.
