# OC-17 P0: merging origin/main into feature/object-capture (merge plan, prepared 2026-12-13)

Prepared on branch `p0-merge-prep` (local only, never pushed) in an isolated worktree. It answers OC-15 §9 and the P0 row of
OC-17 §13. Main keeps moving, so the final merge is run again late; this file says how, and what was decided the first time.

## 1. What exists

| Commit | Content |
|---|---|
| `78edabc77` | The merge: `feature/object-capture` `2512bab22` + `origin/main` `e8e13731f` (base `21117212f`; 358 ahead, 1146 behind). 40 conflicted files resolved. **Does not typecheck alone.** |
| `2b61e6514` | Changes to files that merged without a textual conflict but had to change (section 4). Cherry-pick onto the final merge. |
| `0f76f0698` + the last commit | The migration rename (section 5); the last commit restores the ten `migration.sql` files to their old bytes. |
| `d1b5eb834` + the last commit | This plan and `tools/p0-merge/rename-capture-migrations.py`. |

Nothing was pushed, no database other than one throwaway container was touched, no paid call was made.

## 2. The 40 conflicted files and the rule used

"Union" means both sides' additions are kept, ours first unless said otherwise.

| File | Rule |
|---|---|
| `.env.example` | Union. Our vendor ceiling default (50) stays; main's line for it (5) is dropped; main's `AI_CHAT_MONTHLY_BUDGET_USD` is added. |
| `.gitignore`, `infra/.env.production.example`, `docs/ops/deploy-ai-server.md`, `apps/worker/scripts/copy-repair-scripts.mjs` | Union. |
| `apps/api/prisma/schema.prisma` (5 hunks) | Union of relations and models. `Asset3D`: main's column formatting plus our `captureFacts`. Duplicate `captureEvidence` relation lines dropped. |
| `apps/api/src/admin/admin-costs.controller.ts`, `admin.module.ts`, `users/users.module.ts`, `config/app-config.service.ts` | Union of imports and module lists. |
| `apps/api/src/users/users.controller.ts` | Both constructor parameters, ours (`consents`) at index 5, main's (`professional`) at 6. |
| `apps/api/src/openapi-export.ts` | Our placeholder module and `KEYIF_NO_DOTENV`; main's lazy `import('./app.module')` and `COMMERCE_ENABLED=on`. |
| `apps/api/src/ai/ai.types.ts` | Union: our build features and lease scopes, main's enrich features. `modelForFeature`: enrich first, then ours (refine falls back to the judge's model). |
| **`apps/api/src/ai/ai.client.ts`** (7 hunks) | Design merge, section 3. |
| `apps/api/src/ai/ai-pricing.ts`, `.spec.ts` | Design merge, section 3.4. |
| `apps/api/src/ai/ai.client.spec.ts`, `ai.client.capture.spec.ts` | Main's ledger stand-in (`MemoryBudgetStore`) with our build helper (`leaseScope: 'build'`), refine model and the 32 000 build cap. |
| `apps/api/src/config/env.schema.ts`, `.spec.ts` | Union: our capture settings and checks, main's chat, commerce, MFA and surface ones. Vendor ceiling default 50 (ours). |
| `apps/api/test/live/ai-capture-transport.live.ts` | Our `estimatePromptTokens` import, main's `memoryBudgets`. |
| `apps/mobile/package.json` | Main's (adds `expo-local-authentication`). |
| `apps/mobile/src/app/_layout.tsx`, `panel/usePanelBridge.ts`, `panel/PanelWebView.tsx` | Union: our `onPanelPath`, `onScanProduct`, `headerActions`, evidence housekeeping; main's `AppLockGate`, step-up prompt, `homeRoomCleared`, `buildingUnitOpen`. |
| `apps/mobile/modules/capabilities/tests/run-host-tests.sh` | Union of test names (ours + main's `devicekey`). |
| `apps/web/src/router.tsx` | **Main's.** Our one route moved to main's `routes/` (section 4). |
| `apps/web/src/api/client.ts` | Main's `apiRequest` flow plus our `retryAfterSeconds` on the `ApiError`. Then one `apiBlob` (section 4). |
| `apps/web/src/i18n/index.ts`, `test-i18n.ts` | Our `resources` module (it adds the shared capture advice texts), main's `humanizeMissingKey` and partner `?lng=`. |
| `apps/web/src/i18n/locales/en.json`, `tr.json` | Union; parsed and checked for duplicate keys (none). |
| `apps/web/src/embed/protocolParity.test.ts` | Union of samples. |
| `apps/worker/src/convert.ts` | Our timeout handling (`killed: true`, `limits.timeoutSeconds`) with main's `withBlenderDevice` and `KEYIF_BLENDER_DEVICE` log line. |
| `apps/worker/src/main.ts` | Main's `chatRetentionStopped` wait, our photo-model worker and queue in the close list. |
| `apps/worker/src/repair/render.ts` | Main's GPU version; our `VIEW_DIRECTIONS` re-export from `contracts.js`. |
| `infra/docker/web.Dockerfile` | Main's (surface hosts, render flag, landing build) with our `--filter '!@keyif/photo-model'` on the package build. |
| `packages/api-client/openapi.json`, `src/schema.d.ts` | **Regenerated**, never merged by hand: 537 operations, 605 schemas; every operation and schema of both parents is present, none differs from both. |
| `pnpm-lock.yaml` | Main's plus our `packages/photo-model` importer block (the only hunk). `pnpm install --frozen-lockfile` reports "Lockfile is up to date" for the merged manifests. |

## 3. The design merges

### 3.1 `ai.client.ts`: one ledger (decision)

Main replaced every per-process budget check with one shared Redis ledger (`AiBudgetReservations`: atomic across API
processes, worst-case reserve per scope, an epoch against the read/release race). Its own header says it replaces
`CaptureReserves`. Our branch had grown `CaptureReserves` meanwhile (build ceiling, the held-release rule, the look-ahead).

**Decision: main's ledger is the only budget mechanism. `CaptureReserves` is deleted, and our three additions are ported onto
the ledger.**

| Ours | After the merge |
|---|---|
| Build ceiling (`AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD`) | A fourth scope, `capture:build`, added by `captureScopes(vendorId, limits, buildBudget)` for `capture-build` and `capture-review` only. A missing ceiling is 0 and refuses, as before. |
| Reserve before the count, replaced after it | Main's `reserve` then `resize`, unchanged. The reserve's TTL is the call's deadline plus 5 min, so a 365 s build call is covered. |
| Held releases (`beginCheck`/`endCheck`) | Gone: the ledger's epoch does the same job (a release makes a concurrent check read the spend again). |
| `captureCeilings` look-ahead (judge, refine and photo-model runners) | Kept, same signature and answer shape. It now reads the ledger through a new read-only `AiBudgetReservations.inFlight(scopes)` (store method `held`): reserves first, spend second, so a call finishing in between is counted twice, never zero times. |
| Lease scopes and the 400 s build lease | Ours, unchanged. |
| `worstCaseCost` | Main's exported function; the class method calls it. |

Behaviour that changed, on purpose:

- The look-ahead and the reserve now see **all API processes**, and the whole-app answer also counts chat and
  existing-feature calls in flight (`appOthersInFlight`).
- A failing ledger store (Redis down) makes `captureCeilings` throw `AI_ACCOUNTING_FAILED`; before, only a failed spend
  read could throw. The judge runner (`capture-judge.runner.ts:287`) and the photo-model runner
  (`photo-model.runner.ts:1141`) catch it. **The refine runner (`refine.runner.ts:211`) does not**: read what its caller
  does with a throw before live (risk 2).

**The alternative not taken:** a look-ahead from the recorded spend alone, with no store change. It is weaker under
concurrency: with one build in flight it would tell a second run "fits" and the reserve would then refuse it. The read-only
store method is small and additive. **For the architect:** confirm `inFlight` belongs on main's ledger; it is new surface on
code another team owns.

### 3.2 `converse` (OC-17 A1) stays separate

`converse` is not on this branch yet. It lands as a separate method at the end of `AiClient`, and must be written against the
ledger, not against `CaptureReserves`:

```ts
const scopes = [this.appScope(appBudget), ...this.captureScopes(vendorId, limits, buildBudget)];
const held = await this.budgets.reserve(scopes, this.worstCaseCost(model, 0, maxTokens), timeoutMs + RESERVE_TTL_MARGIN_MS);
// after the count: await held.resize(this.worstCaseCost(model, counted, maxTokens));
// finally: await held.release();  (after the ledger row is written)
```

`converse` must also call `assertAiModelUsableForCapture(model)` after `assertAiModelPriced(model)`, or the OC-12 rule
(no capture call on Sonnet 5.5) is bypassed.

Simplest: Track A branches A1 from `p0-merge-prep` (or merges it in first), so `converse` never sees the old helpers.

### 3.3 Dropped and rewritten tests

- Dropped: `ai.client.build-scope.spec.ts` "review 1: releases are held for the look-ahead and for overlapping checks"
  (it tested the deleted class; `ai-budget-reservations.spec.ts` covers the epoch).
- Rewritten: "review 1: a reserve released while another check is between its reads and its comparison". Same race, same
  outcome (the second build is refused), but through the epoch re-read instead of a held release.
- All other reserve assertions read the ledger's stand-in through `apps/api/src/ai/__fixtures__/ledger-reserves.ts`.

### 3.4 Sonnet 5.5 pricing

Both sides priced `claude-sonnet-5-5`; main's chat runs on it, our branch marked it "priced, not approved".

- Price: **main's** (cache read 0.20 USD/M, version string `…+sonnet-5-5-2026-11-09`). Ours said 0.10 (read 2026-11-28).
  Main's is kept because live chat rows are already booked at it and the higher rate errs towards refusing.
- Approval: `assertAiModelPriced` is main's again (chat works). Our rule became capture-only:
  `assertAiModelUsableForCapture` in `generate` for capture features, and `isAiModelUsable` for the capture model settings.

## 4. Files that changed without a textual conflict (commit `2b61e6514`)

- `ai-budget-reservations.ts`, `ai-budget-memory-store.ts`: `held` / `inFlight` (section 3.1).
- `apps/web/src/routes/partner.tsx`, `routes/panels/vendorPanel.ts`, `routes/allRoutes.baseline.json`: the photo-model
  route (`/vendor/products/:id/photo-model`, APPROVED only) in main's lazy route table.
- `apps/web/src/api/client.ts`: **both sides added `apiBlob`** and git merged both in. One remains: main's request path
  (principal scope, step-up) with our two guarantees (no HTTP cache by default; a refusal without a JSON body still carries
  its status).
- `AdminAuditLogPage.actions.test.ts` (ours) requires a label for every audit action the API writes. Main added actions it
  could not read or that had no label. The reader now knows `professional.${action}`, camelCase action constants and filter
  uses; **11 labels were added in en and tr** (`account_sessions_close`, `admin_mfa_enroll`, `admin_mfa_reset`,
  `admin_mfa_reset_cli`, `mail_undeliverable_clear`, `product_light_ies_upload`, `product_light_ies_delete`, `user_plan`,
  `vendor_plan`, `commerce_commission_set`, `commerce_commission_reset`). The Turkish wording needs the owner's read.
- API specs adapted to main's signatures: `AiClient` (4th argument), `RolesGuard` (config), `JwtAuthGuard`
  (`AuthEventsService`, `surfaceRule`), `UsersController` (7th argument), and main's second image block type
  (`AiSourceImageBlock`) in three judge specs.

## 5. Migrations

Our ten migrations sorted before 45+ that live has applied, and three of their timestamps collide with main's
(`20261114120000`, `20261115120000`, `20261116120000`). Renamed after main's newest (`20261213100000_s9_bake_limits_fix`),
order kept, rollback files and all mentions included. The ten `migration.sql` files are byte-identical to before (only
their directories moved), so Prisma's checksums hold; a comment inside them may still name an old rollback file:

| Old | New |
|---|---|
| `20261114120000_capture_judgements` | `20261213110000_capture_judgements` |
| `20261114180000_capture_prechecks` | `20261213110100_capture_prechecks` |
| `20261114200000_capture_evidence_purpose` | `20261213110200_capture_evidence_purpose` |
| `20261115120000_photo_model_runs` | `20261213110300_photo_model_runs` |
| `20261116120000_asset_tier_photo_model` | `20261213110400_asset_tier_photo_model` |
| `20261116130000_photo_model_accepts` | `20261213110500_photo_model_accepts` |
| `20261116140000_asset_capture_facts` | `20261213110600_asset_capture_facts` |
| `20261116150000_capture_review_gate` | `20261213110700_capture_review_gate` |
| `20261116160000_capture_refine` | `20261213110800_capture_refine` |
| `20261116170000_capture_refine_worker_lease` | `20261213110900_capture_refine_worker_lease` |

Evidence: main's own chain check (`apps/api/test/run-migration-chain.cjs`, base `origin/main`) on a throwaway Postgres
container: S1 empty to head 159 migrations, S2 base to head 149 → 159 with fixtures unchanged, S3 264 row cases, S4 no drift
against `schema.prisma`, S5 149 base directories untouched, S6 data parity; exit 0. No main migration touches
`assets_3d`, `capture_evidence` or `AssetTier`, so running ours last changes nothing they wrote.

To do at the final merge:

1. If main has a migration newer than `20261213110000`, rename again:
   `python3 tools/p0-merge/rename-capture-migrations.py . <YYYYMMDDHHMM after main's newest>` (idempotent; it also moves the
   rollback files and rewrites the names in text, never inside a `migration.sql`). It maps from the directory names it
   finds, so old names that arrive later in new text from `feature/object-capture` are not rewritten: grep for
   `2026111[456]` afterwards. The committed script differs from the run that made `0f76f0698` (it now skips migration
   files and rewrites a bare timestamp only when no other migration carries it); only its no-op path was run. The OC-17 A1 migration (`2026121410…`) must sort after these ten too.
2. **Test databases that applied the old names** (the capture test stack, local dev): either rebuild them, or rename the ten
   rows in `_prisma_migrations` (`UPDATE _prisma_migrations SET migration_name = '<new>' WHERE migration_name = '<old>'`;
   the checksums do not change, the SQL is byte-identical: `git diff -M --stat 2b61e6514 HEAD -- apps/api/prisma/migrations`
   shows ten renames with 0 lines). Not done here.
3. Run `pnpm --filter @keyif/api test:migration-chain` with `CHAIN_BASE_REF=origin/main`.

## 6. Blender and the GPU on live

Main's `infra/docker-compose.prod.yml` gives the `blender` sandbox the host GPU through CDI
(`devices: ${BLENDER_GPU_DEVICE:-nvidia.com/gpu=all}`) and the worker `BLENDER_GPU=${BLENDER_GPU:-auto}`. Main is already
deployed, so live has one of the two states below today; the merge adds nothing new. Check `infra/.env.production` on the
server before the deploy:

- **With the NVIDIA Container Toolkit (CDI):** nothing to set. `c logs worker` shows `KEYIF_BLENDER_DEVICE …` lines.
- **Without it:** `BLENDER_GPU_DEVICE=/dev/null` and `BLENDER_GPU=off`. Otherwise the `blender` service does not start, and
  with it scan conversion, repair renders and **photo-model renders** stop.
- The capture test stack runs the same compose file after the merge: it needs the same two lines if its host slot has no CDI.
- Our production render job (`apps/worker/src/photo-model-render.ts`) sends `photo-model/render.py` without main's GPU
  prelude, so it renders on the CPU as today (about 141 s for six views at 2 cores). Main's commit removed the device line
  from `render.py`; Cycles then defaults to the CPU. Moving this job onto `runWithBlenderGpu` is a follow-up, not part of P0.

## 7. Checks run, and what they do not cover

`pnpm install` could not run offline (the lockfile's supply-chain policy check needs registry metadata; skipping that check
with `--trust-lockfile` was refused by the session's permission rules and not worked around), so nothing was installed in
the worktree. The test runs left vitest cache files under the main checkout's `apps/{api,web,worker}/node_modules/.vite*`
(ignored cache directories; nothing else outside the worktree was written). The checks ran through a scratch mirror of symlinks: merged sources, with the dependencies
installed in the main checkout (the feature branch's set, read-only). Main's new dependencies are missing there.

| Check | Result |
|---|---|
| API typecheck (whole `apps/api`, workspace packages from merged sources) | 0 errors |
| API unit tests (402 files), final run on the last code state | 395 files / 6 906 tests pass; 7 files / 16 tests fail. By their error text (no baseline run was made): 13 start a real worker thread on the package's `.ts` source (`photo-model-builder`, `photo-model.runner`, `photo-model.runner.frame`, `product-capture.controller`; they need the built `@keyif/photo-model`); 2 need a git checkout (`eval-spend-config`, `layout-capture-observer`); 1 is **not from the merge**: `photo-model-admin.spec.ts:322` has a fixed `purgeDueAt` of 2026-12-10 and so fails from that date on the feature branch too. |
| Prisma schema | valid; client generated; no drift against the migrations (section 5) |
| OpenAPI export | the merged `AppModule` boots in preview mode; document regenerated |
| Web tests (686 files), final run | 679 files / 8 434 tests pass; 4 files cannot load (`vitest-axe`, a dependency main added, is not installed); 2 tests fail on time budgets of this machine (`buildingPerf`, `iesLoader`) |
| Web, mobile, worker typecheck | not reliable in the mirror (type libraries resolve twice). No error in a conflicted file; the duplicate `apiBlob` was found this way. |
| Worker tests (153 files) | 2 119 passed; with placeholder env the 4 env-bound files pass; 4 of main's catalogue files fail on a child process in the mirror |
| Mobile jest, package tests, e2e, lint, prettier, builds, Docker images, Swift host tests | **not run** |

## 8. Re-run procedure for the final merge

Preferred: keep `p0-merge-prep` and merge into it, so only new conflicts appear.

1. `git fetch origin`; `git checkout p0-merge-prep`.
2. `git merge feature/object-capture` (the work done since `2512bab22`). Expected conflict: `ai.client.ts` if `converse`
   was written against the old helpers; port it as in section 3.2. New text that names an old migration is not caught by
   git: grep for it (section 5, step 1).
3. `git merge --no-ff origin/main`. Resolve new conflicts by the rules of section 2.
4. Generated files, always from scratch: `pnpm install` (network; record the lockfile change), `pnpm db:generate`,
   `pnpm --filter @keyif/api-client check` (exports `openapi.json`, regenerates `schema.d.ts`).
5. Migrations: section 5, steps 1 to 3.
6. `pnpm typecheck`, `pnpm test`, `pnpm lint`, the mobile tests, the API e2e; then the reviewers (code, API, security).
7. The owner pushes from the Mac by bundle; live only through `main` and `infra/deploy.sh origin/main` after a manual backup.

If a fresh merge is wanted instead (a clean single merge commit on `feature/object-capture`):

1. `git merge --no-ff origin/main` on the feature branch.
2. For each conflicted path: if neither side changed it since this preparation
   (`git diff --quiet 2512bab22 HEAD -- <path>` and `git diff --quiet e8e13731f origin/main -- <path>`), take the saved
   resolution **from the merge commit, not the branch tip** (the tip also holds the later commits):
   `git checkout 78edabc77 -- <path>`. Otherwise resolve by section 2, using the saved file as the guide.
3. `git cherry-pick 2b61e6514` (section 4), then section 5 and steps 4 to 7 above.
4. Optional, in the clone that runs the merge: `git config rerere.enabled true` and train it from `78edabc77`
   (`contrib/rerere-train.sh 78edabc77`) before step 1. It was not enabled here: the setting and its cache live in the
   shared repository, outside the isolated worktree.

## 9. Remaining risks and open points

1. **Main moves.** 20 commits arrived between the dry run and this merge. The hot files are `ai.client.ts`, `env.schema.ts`,
   the locale files and `schema.prisma`. Each day adds work; the incremental path keeps it small.
2. **`inFlight` on main's ledger** is untested against a real Redis (`RedisBudgetStore.held` reads `HVALS`; only the memory
   store ran). It needs the architect's and a security reviewer's read, and one Redis-backed test. With Redis down the
   look-ahead throws; the refine runner's call site has no catch of its own (section 3.1).
3. **Sonnet 5.5 cache-read price**: 0.20 (main, kept) or 0.10 (ours). Someone reads the pricing page once and fixes the row.
4. **Vendor ceiling default** is 50 USD (ours) against main's 5. Live sets its own value; `deploy-ai-server.md` explains it.
5. **Semantic duplicates** do not show as conflicts (`apiBlob`). Typecheck after the real install is the guard; expect more
   in web, mobile and worker, where the mirror's typecheck was not reliable.
6. **Main's new dependencies** (`vitest-axe`, `pdf-lib`, `dxf-parser`, `three-bvh-csg`, `clipper2-ts`, `draco3dgltf`,
   `expo-local-authentication`) were not installed: code and tests that import them are unverified here.
7. **The lockfile** was merged by hand (one hunk) and passed pnpm's frozen check but not its supply-chain policy check
   (offline). Run `pnpm install` with network before trusting it.
8. **Test-stack databases** carry the old migration names (section 5, step 2).
9. **The 11 audit labels** are new product copy written during a merge; the owner reads the Turkish.
10. **P0b** (photo-model runs charged to vendor scan credits) is not started; main's `billing/vendor-scan-credits.service.ts`
    and `VENDOR_SCAN_COSTS` are in the merged tree and untouched.
