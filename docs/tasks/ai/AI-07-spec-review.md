# AI-07 spec review (architecture, read-only)

Reviewed: `docs/tasks/ai/AI-07-eval.md` at `3c81b1c` (feature/ai-assistant), against the committed code and against the **uncommitted** NO_MATCH fix that another agent has in the working tree right now (`git diff`: `pipeline.ts`, `budget.ts`, `candidate-query.service.ts`, `candidate-query.types.ts`, `propose.types.ts`, `slots.ts`, `__fixtures__/world.ts`). The owner decisions of 2026-10-29 are taken as final. Line numbers marked "(wt)" are from that working tree. Everything else is from HEAD.

**Verdict: approve with changes.** The direction is right: a fixture DB, the real `CandidateQueryService`, code scoring, a cap per run, and a train/validation loop. Before implementation starts, eight points must change. Three of them come from the in-flight fix: it already implements E1/E2 and a `cause` field, so acceptance 2, the `PRICE_WINDOW = 0` target and the S1 seam described in the spec no longer hold. Two are DB-safety gaps: the dev `.env` `DATABASE_URL` reaches `PrismaService`, and the fixture has no rooms for `designs.evaluate`. The other three are about scoring and statistics: the denominator can be gamed, `CATEGORY_EMPTY` can be gamed, and the validation threshold is miscalibrated.

## Dependency on the in-flight NO_MATCH fix (`candidateSlotFor` seam)

What the working tree already does, and what that means for the spec:

| Working tree | Effect on the spec |
| --- | --- |
| `candidateSlotFor(slot, budget, room, roomType)` exported (`pipeline.ts:104` wt) | S1 exists. But it is only the **strict** window. |
| `relaxedSlotFor` + private `nearestToBudget` + `RELAXED_POOL = 20` and a second `candidatesFor` inside private `fetchCandidates` (`pipeline.ts:117-129, 325-331` wt) | A harness that composes `candidateSlotFor` + `candidatesFor` (spec: MODE=candidates) **misses the relaxed step** and drifts from production on the first day. See M3. |
| `surfaceUnitWindow` min = 0 (`budget.ts:147` wt) | E1 is done. |
| Relaxed object query `[0, min(available, 4 x unitBudget)]` (`budget.ts:151` wt, `pipeline.ts:325` wt) | E2 is done. |
| `CandidateResult.emptyCause: 'CATEGORY_EMPTY' \| 'PRICE_WINDOW'` from `anyAtAnyPrice` (`candidate-query.service.ts:135-145` wt), carried into `ProposalCore.unplaced[].cause` (`propose.types.ts` wt, `pipeline.ts:197` wt) | The harness gets a cause without a SQL probe. Note: `anyAtAnyPrice` keeps the `roomType`/`has3d`/`surfaceTarget` filters, so its `CATEGORY_EMPTY` means "empty **under this brief's roomType**". See M6. |
| `NOTHING_PLACED` only when neither objects nor finishes (`pipeline.ts:266` wt) | Owner decision 1 is implemented. The spec's E3 ("policy decision, not a lever") is stale, and finishes-only OK cells now enter scoring. See S9. |

## Must-fix

### M1. Acceptance 2 cannot be met after the fix lands, and the `PRICE_WINDOW` target of 0 is wrong
- Section: Acceptance 2; Code scoring `noMatchCause`; Improvement loop step 5 (E1/E2).
- Code: `budget.ts:147, 151` (wt), `pipeline.ts:325-331` (wt), `candidate-query.service.ts:135` (wt).
- Why: E1/E2 ship in the fix, before the harness exists. So "baseline reproduces the failure, after E1/E2 it is 0" cannot be run on HEAD. Also, after the relaxed query, an empty result carries the **relaxed** query's `emptyCause`. There, `PRICE_WINDOW` means "products exist only above `min(available, 4 x unitBudget)`", which is legitimate (over band or far over the slot's share). A target of 0 would push someone to widen the window until junk fits.
- Spec change: replace Acceptance 2 with: "(a) In a temporary worktree at `3c81b1c` (pre-fix), `MODE=candidates` on the fixture shows NO_MATCH for kanepe/avize-sarkit/lambader/parke in the generous tier (one-off reproduction, recorded in the AI-07 PR, not a CI-style test). (b) On the branch with the fix, the classifier reports `STRICT_WINDOW_ONLY = 0`, meaning no NO_MATCH slot for which an eligible product exists inside `[0, min(available, 4 x unitBudget)]`." Rename the causes to `CATEGORY_EMPTY_STATIC | ROOM_TYPE | OVER_RELAXED | OVER_AVAILABLE | NO_FIT | NO_USABLE_ASSET | PHASE_TIMEOUT` (see M6), and give only `STRICT_WINDOW_ONLY` a target of 0. Move E1/E2 out of "Order of work" into "Already done by the NO_MATCH fix (commit <sha>)". The first lever becomes E4.

### M2. The harness's DB connection is not pinned: `liveConfig()` loads the dev `.env` and `PrismaService` uses its `DATABASE_URL`
- Section: Safety gates 2; Reused pieces (`ProposalPipeline` row: "from a Nest application context").
- Code: `test/live/guard.ts:31-36` (loads repo `.env`, builds `AppConfigService` from `process.env`); `src/prisma/prisma.service.ts:8-9` (`config.get('DATABASE_URL')`); `designs.service.ts:107-111`, `products.service.ts:53-56` (both need `PrismaService` + `AppConfigService`).
- Why: "the harness never reads `DATABASE_URL` from `.env`" is a promise without a mechanism. Any `PrismaService` built from `liveConfig()` connects to `keyif` (dev). A Nest application context of `AppModule` would also boot Redis/queues and the real `AiUsageService`, which is the only path to a real ledger.
- Spec change: add to Safety gates: "Before any import that reads config, the harness sets `process.env.DATABASE_URL = AI_EVAL_DATABASE_URL`. dotenv does not override variables that are already set. It also asserts the guard (M7). It builds **no** Nest application context. It constructs `PrismaService(cfg)`, `ProductsService(prisma, cfg)`, `CandidateQueryService(products)` and `DesignsService(prisma, entitlementsStub, cfg)` by hand, so `AiUsageService`, Redis and queues are never instantiated. Immediately after `$connect()`, it runs `SELECT current_database()` and aborts unless the result matches `/^keyif_ai_eval(_[a-z0-9]+)?$/`." Replace "from a Nest application context" in the Reused-pieces table accordingly, and add a unit test: "the harness wiring module never imports `AiUsageService` or `AppModule`" (grep-style spec, like `vitest-config.spec.ts`).

### M3. MODE=candidates must run production's per-slot code path, not a re-composition of `candidateSlotFor`
- Section: Drivers and modes 1; Seams S1/S2.
- Code: `pipeline.ts:313-338` (wt; `fetchCandidates` is private and holds the relaxed step, `RELAXED_POOL`, `nearestToBudget` and the phase deadline).
- Why: the spec's claim that the harness and the pipeline "cannot drift" is already false with the fix. The relaxed retry, re-sorting and slicing live in the private method, not in `candidateSlotFor`. A copy in the harness is a second implementation, and every lever then has to be applied twice.
- Spec change: in MODE=candidates, call the real `ProposalPipeline.run` with a **replay AI port**. That port answers `feature: 'brief'` from the brief cache (via `request.parse`, so the zod check still runs) and throws a sentinel `EvalStop` on `feature: 'selection'`. The S2 recorder (decorated `ports.candidates`) captures every `(CandidateSlot, CandidateResult)`, and the `BUDGET_TOO_LOW` feasibility check (`pipeline.ts:203-204` wt) is exercised for free. S1 stays as the fix defines it, for unit tests only. Drop "Requires seam S1" from mode 1. Add a unit test that drives the replay port over `World` and asserts that the recorded slots equal what a normal `World` run sends.

### M4. The brief cache key includes `config.hash`, so every code lever misses the cache and pays for A1 again
- Section: Drivers and modes 1 ("caches ... `out/brief-cache/<promptHash>/<cellKey>.json`"); `cellKey` definition.
- Code: A1 inputs are only `briefPrefix()`, `briefStage(styles)` schema, `briefMessage({mode, priceBand, maxNewItems, room, brief, existing, pinned, catalogueStyles})` and `effort/firstMaxTokens/retryMaxTokens` (`pipeline.ts:136-147` HEAD).
- Why: `cellKey` contains `config.hash`, and `config.hash` contains the window constants, `CANDIDATE_LIMIT` and the share defaults. So a pure-code lever changes the key and A1 is called again. That breaks "after the cache is warm, an experiment costs $0".
- Spec change: "`briefKey = sha256(briefId, templateKey, repeatIndex, sha256(briefPrefix()), sha256(JSON of the brief provider schema), sha256(styles), model, effort, firstMaxTokens, retryMaxTokens, priceBand, maxNewItems)`. Cache path `out/brief-cache/<briefKey>.json`. `config.hash` is not part of it."

### M5. Slot coverage can be gamed through its denominator, and per-slot credit hides partly placed multi-count slots
- Section: Code scoring (`slotCoverage`, `layerCoverage`, composite score).
- Code: `requested` = `core.slots`, which comes from the model's own brief (`slots.ts:65-140` `planSlots`); object slot `status: 'PLACED'` when `itemIds.length > 0` (`pipeline.ts:586` HEAD), even when `count` = 4 and 1 instance was placed.
- Why: a prompt or effort lever that makes Haiku plan 4 slots instead of 9 raises `slotCoverage` and `layerCoverage` while the room gets emptier. Placing 1 of 4 chairs gets full credit. Placing a cheap item in an empty layer gets full layer credit. Neither the code score nor the optional judge catches these on train.
- Spec change: (a) Add `essentials: string[]` (2-4 category slugs, hand-written, frozen) to each brief in `briefs.json`. Add metric `essentialCoverage` = essentials with at least 1 placed instance / essentials. This is independent of what the model planned. (b) Define `slotCoverage` over **instances**: Σ min(placed instances, count) / Σ count for object slots, and 1/0 for finish slots. (c) New composite: `0.40 x essentialCoverage + 0.30 x slotCoverage(Adj) + 0.15 x layerCoverage + 0.15 x budgetFit`. (d) Add guardrails to acceptance step 3: "mean `requestedInstances` does not fall by more than 10%" and "`cheapPickRate` (picks with unitPrice < 0.25 x unitBudget) does not rise by more than 10 pp". The second one guards against "coverage by junk" from the relaxed query.

### M6. `CATEGORY_EMPTY` exclusion can be gamed and conflates roomType filtering with an empty catalogue
- Section: Code scoring (`slotCoverageAdj`, `noMatchCause`).
- Code: `candidate-query.service.ts:141-145` (wt; `anyAtAnyPrice` keeps `roomType`, `has3d`, `surfaceTarget`); `products.service.ts:87-99` (roomType filters through **category** `room_types`, `schema.prisma:445`); `pipeline.ts:325` (wt; no relaxed query when `CATEGORY_EMPTY`).
- Why: suppose the model picks a `roomType` whose category tree does not tag `kanepe`. The service answers `CATEGORY_EMPTY`, the slot leaves the adjusted denominator and `scoreAdj` rises. Any lever that makes roomType mismatches more frequent therefore improves the score. A roomType mismatch is a real pipeline defect, so it is a lever and not catalogue absence. The spec's classifier does the same thing ("no ... product of the category/roomType").
- Spec change: "`CATEGORY_EMPTY_STATIC` is a property of `(category, kind, surfaceTarget, catalogue.hash)` only, without roomType. It is computed once per run from the fixture and stored in `results.json`. Only slots in that set leave the `Adj` denominator. A NO_MATCH whose category is non-empty without the roomType filter is `ROOM_TYPE` and stays in the denominator. Classification order: `PHASE_TIMEOUT` (no recorded result for the slot) → `CATEGORY_EMPTY_STATIC` → `ROOM_TYPE` (re-call `candidatesFor` with the recorded slot minus roomType and minus price) → `OVER_AVAILABLE` (cheapest eligible > available) → `OVER_RELAXED` → `STRICT_WINDOW_ONLY`. All re-calls go through the real `CandidateQueryService` (no hand-written SQL probe, which would duplicate `ProductsService.list` + `evaluate` filters and drift). `NO_FIT`/`NO_USABLE_ASSET` come straight from `emptyReason`."

### M7. The fixture DB has no rooms, so `designs.evaluate` throws; the DB guard also needs tightening
- Section: Catalogue snapshot (fixture content rules, seeder); Safety gates 2; Verification commands.
- Code: `designs.service.ts:456-458` (`prisma.room.findUniqueOrThrow({ where: { id: roomId } })`); `ai.module.ts:37-39` (the production `catalog.evaluate` port is this method).
- Why: the pipeline's final validation and the spec's "independent re-evaluation" both call `evaluate(roomId, ...)`, which reads the room row. The seeder as specified creates vendors, products and assets only. Separately, the manual `DATABASE_URL=.../keyif_ai_eval prisma migrate deploy` is the one unguarded step: a typo applies this branch's migrations to `keyif`. `keyif_ai_e2e` is allowed as a target, yet it has no fixture and is truncated by e2e suites.
- Spec change: (a) "The seeder also creates one eval user (UUIDv5) and the six template rooms (`seed/rooms/*.json`, `RoomDocumentSchema.parse`, UUIDv5 ids keyed by template key). `runCell` uses those room ids." (b) "One guarded entry point `eval:db` (tsx) does `DROP DATABASE IF EXISTS` / `CREATE DATABASE` / `prisma migrate deploy` (child process with `DATABASE_URL` set explicitly) / seed. It refuses unless the parsed DB name matches `/^keyif_ai_eval(_[a-z0-9]+)?$/` **and** the host is `localhost|127.0.0.1|::1`. It then re-checks `current_database()`." Remove `keyif_ai_e2e` from the allowed names. The fixture mode uses `World` and needs no DB. (c) Rewrite the verification commands to use `eval:db` only. The guard test must cover `keyif`, `keyif_catalog`, `keyif_catalog_v2`, `keyif_mobile_m8`, `keyif_ai_e2e`, a non-local host, and a URL whose path is `keyif_ai_eval` but whose `current_database()` differs (fake).

### M8. The validation non-inferiority threshold uses the train noise scale, so a neutral change fails about 30% of the time; σ is undefined
- Section: Improvement loop 1 and 3.
- Why: baseline `train` repeat=2 gives per-cell differences `d_i` between the two repeats. The spec never says whether "σ" is the per-cell SD, the SD of a run mean, or the SD of a run-to-run difference. Take σ as the SD of a 32-cell run mean (σc/√32 ≈ 0.18σc). A paired difference on 16 validation cells has SD √2·σc/√16 ≈ 0.35σc. "Must not drop by more than σ" is then about 0.5 SD, and an unchanged pipeline fails validation with P(Z < −0.5) ≈ 31%. That wastes experiments and invites re-running validation, which is the overfitting the protocol tries to prevent.
- Spec change: "Let `d_i` = score(rep1) − score(rep2) per train cell. Let `σc = sd(d_i)/√2` (per-cell noise). For an n-cell paired comparison, `σΔ(n) = σc·√(2/n)` when the baseline has 1 repeat, and `σc·√(1.5/n)` when the experiment is compared with the mean of 2 baseline repeats. Train accept: `Δ ≥ max(0.02, 2·σΔ(32))` **and** the paired bootstrap 95% CI excludes 0. Validation (n = 16, compared with the validation baseline run once): `Δ ≥ −2·σΔ(16)`. MODE=candidates is deterministic given the cached brief, so σc = 0 and the 0.02 floor alone applies." Print `σc`, `σΔ(32)` and `σΔ(16)` in `report.md`.

## Should-fix

### S1. Spend: the per-run cap resets on every vitest invocation, so a resumed run gets a fresh $0.50
- Section: Spend and runtime caps; Drivers ("a re-run with the same runId skips cells").
- Code: `test/live/global-setup.ts:7-10` (new spend file per invocation); `guard.ts:54-60`.
- Spec change: "On start, the harness reads `cells.jsonl` of `AI_EVAL_RUN_ID`, sums `costUsd`, and writes that sum into `AI_LIVE_SPEND_FILE` before the first cell, so `AI_LIVE_MAX_USD` caps the **runId** and not the invocation. A resume therefore needs `AI_EVAL_RUN_ID` set explicitly; without it a new runId is minted."

### S2. Pre-cell projection: use the pipeline's hard per-proposal cap, not `max(0.01, p95)`
- Code: `stage-runner.ts:31` (`costCapMicroUsd: 20_000` = $0.02 per proposal, enforced by worst-case projection before every call, `stage-runner.ts:114-116`).
- Why: a p95 over the first few cells is unstable, and 0.01 is half the real per-cell ceiling. With `spent + 0.02 > cap ⇒ stop`, the cap is never exceeded (up to the projection error), instead of "by at most one cell".
- Spec change: "the loop stops before a cell when `spent + PROPOSE_COST_CAP_MICRO_USD/1e6 > cap` (draft mode: the room-draft per-operation cap)." Acceptance 3 becomes "spend never exceeds the cap".

### S3. Drop the monthly-ceiling deviation; use one `RecordingUsage` per cell
- Section: Spend ("raises it to `AI_LIVE_MAX_USD` for its own process only").
- Code: `guard.ts:35` hard-sets `AI_MONTHLY_BUDGET_USD=0.25` inside cached `liveConfig()`, so the harness could not raise it without editing `guard.ts`, which the Files list does not include. `ai.client.ts:79-83` sums `usage.monthlySpendMicroUsd()` of whatever `RecordingUsage` it was given.
- Why: a fresh in-memory `RecordingUsage` per cell keeps the client ceiling at 0.25 per cell (above $0.02) without any config change. `recordLiveSpend` and the pre-cell check remain the only run-level stop. Owner decision 4 (`AI_MONTHLY_BUDGET_USD` = 20) concerns the real env and is untouched either way. Nothing reaches `ai_calls`, because `AiUsageService` is never constructed (M2).
- Spec change: replace the bullet with: "one `RecordingUsage` and one `AiClient` per cell; `liveConfig()` is used unchanged; no config deviation."

### S4. Classify the spend stop and client budget errors as an abort, never as a scored failure
- Code: `recordLiveSpend` throws a plain `Error` inside `usage.record` (`ai.client.ts:172`). `StageRunner` rethrows non-`AiError`s (`stage-runner.ts:127`), so the pipeline rejects with a generic error. `AI_BUDGET_EXCEEDED` is an `AiError`.
- Spec change: "`runCell` maps a spend-stop error, `AI_BUDGET_EXCEEDED`, `COST_CAP` and `PHASE_TIMEOUT`-only failures to `aborted`/`invalid`. These cells are written to `cells.jsonl` with `excluded: true` and never enter scores or the failure rate. If any cell in a run is `invalid`, the run is marked not comparable."

### S5. Make the cost-rise rule independent of cache state
- Section: Improvement loop 3 ("mean cost per proposal does not rise by more than 20%").
- Code: `ai.client.ts:104` (`cache_control: ephemeral` on the system prefix, 5-minute TTL); `ai-pricing.ts:7` (write 1.25x, read 0.1x input).
- Why: a prompt lever invalidates the prefix cache. A resumed or paused run pays cache writes again. Cell order changes warm/cold patterns. A 20% band on dollars can therefore trip on cache timing alone.
- Spec change: "the cost rule compares `tokenCostUsd` = (input + cacheRead + cacheWrite tokens) x input rate + output x output rate, which is cache-neutral. Actual `costUsd`, with cache read/write tokens, is reported next to it."

### S6. `config.hash` must include the code, not only the list of dirty files
- Section: Outputs (`config`), Improvement loop 2, Reproducibility.
- Why: two experiments that both edit `pipeline.ts` have the same "dirty files list". The window constants are module-private (`CANDIDATE_LIMIT`, `RELAXED_POOL`, `RELAXED_UNIT_FACTOR`), so the harness cannot read them, and `cellKey` collides. Resume would then **skip** the new experiment's cells as already done.
- Spec change: "`config.hash = sha256(HEAD sha, sha256(git diff HEAD -- apps/api/src packages/scene-engine packages/scene-schema), env knobs, prompt hashes, model, briefs.json hash)`. `results.json` stores the diff hash and `git diff --stat`." Cut the "refuses to label a run single-lever if the diff touches files outside the lever's declared list" rule. The human labels the lever with `AI_EVAL_LABEL`, and the diff hash is the evidence.

### S7. "Independently re-checked" hard gates must not trust `core.band.withinMax`
- Code: `withinMax: true` is a literal (`pipeline.ts:615` HEAD; `propose.types.ts` schema `z.literal(true)`).
- Spec change: "`withinMax` = `reEval.cost.total <= band.max + 1e-6` over the re-evaluated scene (the scene starts empty, so its total equals the proposal total). Also gate `reEval.cost.unpriced` ∩ AI items = ∅, and `core.band.proposalTotal` within 0.01 of `reEval.cost.total`."

### S8. `expectMet` cells must not score 1 inside the mean, and `PARTIAL_OK` is unscored
- Section: Brief corpus (`expect`), composite score.
- Why: 2 `TOO_LOW` briefs x 2 templates = 4 of 48 core cells score a constant 1. That dilutes every difference by about 8% and hides regressions. `PARTIAL_OK` has no scoring rule. The names also disagree: `TOO_LOW` vs `'BUDGET_TOO_LOW'`.
- Spec change: "Cells with `expect != PLACED` are excluded from `score`. They are reported as `expectMetRate`, which must not fall. `expect` ∈ {`PLACED`, `BUDGET_TOO_LOW`, `PARTIAL_OK`}. `PARTIAL_OK` is scored like `PLACED`, but its deliberately missing categories form the static exclusion set." After owner decision 1 (finishes-only), re-check by a `MODE=candidates` dry run that the two tight briefs still end in `BUDGET_TOO_LOW` (a must-have object above the band max) and not in a finishes-only OK.

### S9. Finishes-only outcomes (owner decision 1) need an explicit rule in scoring
- Code: `pipeline.ts:266` (wt).
- Spec change: "A finishes-only OK cell passes the gate. Its object essentials count as unplaced in `essentialCoverage`. `finishesOnlyRate` is reported per tier and must not rise in an accepted change." Delete E3 from the improvement loop.

### S10. Brief split: 8 validation briefs cannot be stratified by 9 room intents x 3 tiers
- Section: Brief corpus (`split`).
- Spec change: "Validation = 8 hand-picked briefs, stratified by tier: 2 tight (1 `BUDGET_TOO_LOW`), 3 mid, 3 generous, and by room as far as possible (at least salon x2, yatak x1, ofis or stüdyo x1, belirsiz x1). Assigned by hand and frozen; the `sha256 mod 3` step is dropped." The `briefs.json` hash assertion stays.

### S11. Candidate-phase timeouts add non-model noise
- Code: `stage-runner.ts:31` (`candidatePhaseMs: 5_000`); `pipeline.ts:282, 300` HEAD (unfinished slots silently become `NO_MATCH`). The fix adds one count query per empty slot plus a relaxed query (`candidate-query.service.ts:141` wt), which lengthens the phase.
- Spec change: "The harness warms the DB (one `candidatesFor` per category) before the first cell. A slot with no recorded result is `PHASE_TIMEOUT`, and a cell with any `PHASE_TIMEOUT` is `invalid` (S4)."

### S12. keyif_catalog price extraction: one-off, read-only, mapped by slug
- Section: Catalogue snapshot (fixture content rules); owner decision 2.
- Why: `keyif_catalog` has a different migration chain and no `product_surface_specs`, so its category slugs may differ from this branch's tree (`20261022101000_catalog_v2_tree`). It has 0 parke/boya, so surface prices cannot come from it.
- Spec change: "A one-off script `extract-prices.ts` connects with `PGOPTIONS='-c default_transaction_read_only=on'`, runs a single `SELECT` of `(category slug, price)` for ACTIVE OBJECT products, and fails on any slug unknown to this branch's tree. It writes percentiles only into `catalogue.fixture.json` (`source: {db:'keyif_catalog', at, rowCount}`). The harness and seeder never connect to `keyif_catalog`. Surface, door and window prices are hand-set (ranges in this spec) and marked `source: 'manual'`. Product names are synthetic, not copied: this avoids licence and ID questions and stops names from leaking style hints." Also fix "`room_types` from the category seed" on products: `room_types` live on **categories** (`schema.prisma:445`) and come from the migrations, so the fixture sets nothing there.

### S13. Judge: scope it to the validation gate, mix baseline and candidate cells in the same batches, cut per-wave usage reads
Feasibility and cost (owner decision 3: Sonnet subagents on the Max plan). At 58% weekly usage with a reset on Saturday 2026-10-31 02:00, there are about 27 points of headroom before the 85% stop. That headroom is shared with all other agent work this week.

| Judge scope | Renderings | Subagents (8 + 2 anchors, +10% double) | Approx. Sonnet tokens* |
| --- | --- | --- | --- |
| As specified, every OK cell of a `core` run | about 44 + 4 double | 6-7 (up to 14 with discards) | about 0.2-0.25 M |
| `full` run | about 130 | 17-18 | about 0.6 M |
| **Proposed: validation gate only** (16 baseline once + 16 candidate per accepted change) | 32 | 3-4 | about 0.1 M |

*Per subagent: Claude Code system prompt and tool definitions (about 10-20k tokens), plus the rubric and 10 renderings of 2,500 characters or less (about 8-12k), plus about 2k of output. These are estimates. The first wave must record the real usage delta. The usage page reports whole percent, so a single core run will probably show a delta of 0-1% and per-wave reads cannot resolve it.

Spec change: (a) "The judge grades only the validation cells of the baseline (once per baseline) and of each candidate that passed train. Baseline and candidate renderings are shuffled together into the same batches, which cancels batch drift. The veto compares paired `overall` per cell." (b) "Usage guard: read the usage page once before (do not start at ≥ 85%) and once after. Hard limit of 8 subagents per judge phase. Per-wave reads are dropped. If the page cannot be read, the owner may type the figure; otherwise fail closed." (c) "Batches of 10 + 2 anchors." (d) Set the veto threshold from measured judge noise: `judge.agreement` gives a per-cell SD. Veto when the paired mean drop is at least `max(0.3, 2·sd/√16)`. (e) Define truncation order for the 2,500-character budget: brief, room, grid, items sorted by size, unplaced. When cut, items are dropped from the end with a "+k more" marker.

## Nits

- **N1** (Seams; Levers): cite symbols, not line numbers. `pipeline.ts:284-293` and `:82` move with the fix; use `candidateSlotFor`, `relaxedSlotFor`, `CANDIDATE_LIMIT`, `RELAXED_POOL`, `RELAXED_UNIT_FACTOR`, and note `nearestToBudget` (relaxed path only) next to the `PRICE_ASC` ordering lever (`candidate-query.service.ts:86`).
- **N2** (Aggregates): bootstrap CIs per room x tier have 2-5 cells each, so they are meaningless. Report CIs per split only, and show n with the means in the heat table.
- **N3** (Judge step 3): drop "converted with `providerSchema` so it is also usable as a structured-output schema later". A zod schema is enough, and no provider call exists.
- **N4** (Drivers 3, draft mode): defer AI-05 draft mode to AI-07b. It is independent of the proposal loop, shares the same cap, and has no lever protocol. If it stays, give it its own `AI_EVAL_MAX_USD_DRAFT`.
- **N5** (Fixture): at least 3 products per leaf category is thinner than `keyif_catalog` (kanepe 14, hali 10). With the strict window, PRICE_ASC and `CANDIDATE_LIMIT = 8`, thin categories overstate window misses. Use 5-6 products for kanepe/sehpa/hali/avize-sarkit/lambader/yatak/yemek-masasi.
- **N6** (Open decisions): decisions 1-3 are answered by the owner decisions. Mark them resolved, and replace "cheapest adequate model" in Judge step 5 with "Sonnet (owner decision 3)".
- **N7** (Acceptance 4): "differ only in model nondeterminism" cannot be tested. Write instead: "identical `cellKey` set, `catalogue.hash` and `config.hash`; the report prints σc".
- **N8** (Propose mode option): `AI_EVAL_REUSE_BRIEF=1` replays the cached A1 brief in propose mode too. This removes A1 noise from selection/relations/effort experiments; the paired comparison becomes tighter and A1 cost is $0.
- **N9** (Seeder): the DB is dedicated, so drop-and-recreate the database (M7) instead of "drops and recreates objects it owns". That removes the ownership bookkeeping.
- **N10** (for the fix's author, not the spec): `anyAtAnyPrice` counts listing rows, so a category whose only out-of-window rows are bundles, non-TRY, or have an unusable asset reports `PRICE_WINDOW` instead of `CATEGORY_EMPTY` (`candidate-query.service.ts:141-145` wt). This is harmless for production. M6's classifier re-calls `candidatesFor`, so it is exact.

## Cut list for v1 (summary)
Draft mode (N4). The single-lever diff enforcement (S6). Judging every core/full cell (S13: validation gate only). Usage re-reads after every wave (S13). Per-stratum CIs (N2). `providerSchema` for the judge (N3). The `sha256 mod 3` split step (S10). The hand-written SQL NO_MATCH probe (M6: reuse `CandidateQueryService`). Object-level seeder ownership (N9).
