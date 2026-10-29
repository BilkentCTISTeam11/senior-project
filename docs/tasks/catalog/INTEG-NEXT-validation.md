# INTEG-NEXT validation: `feature/catalog-v2-next` merged with `origin/main`

Date 2026-10-29. Branch `integrate/catalog-next` (from `feature/catalog-v2-next` 7b9bc8d), merge commit `ceb8fc8` of `origin/main` f63e42f
(`git merge --no-ff`), plus the commit that adds this file and the front-features test change. Worktree: scratchpad `wt-next`, not the dev checkout.
Rule: main is authoritative; -next's additive work is kept and adapted to main's schema.

## 1. What main has that -next lacked

PR #27 (catalogue v2 with CV2-03r: `20261027213000_surface_integrity_on_specs` replaces the old 03a/03c migrations), #28 bootstrap, #29 14a re-pin
(cherry-pick 4b181fc of -next's 3f07f85), #30 M7 and #31 M8 integrations (including migration `20261029100000_capture_rules_align_v2`).

## 2. Conflicts and how they were resolved

Git reported four conflicts; everything else (including the removal of the old 03a/03c files) merged without help.

| path | resolution |
|---|---|
| `apps/api/package.json` | main's scripts (`test:migration-chain`, `proxy-meshes:*`) plus `test:product-family:reviewed`. `test:surface-admission:reviewed` is dropped with its runner. |
| `apps/api/prisma/schema.prisma` | main's model kept. `ProductSurfaceProfile` and `Product.surfaceProfile` (03c) dropped. CV2-05v-1 `FamilyAxis`, `ProductFamily`, `ProductFamilyMember` and `Product.familyMember` kept. The prisma drift check (S4) reports no difference. |
| `docs/tasks/catalog/CV2-03r-surface-rebase-on-main.md` (add/add) | main's copy (265 lines, the version implemented in #27). -next's rev-2 copy was older. |
| `apps/api/prisma/migrations` (auto) | `20261023080000_product_kind_foundation`, `20261027213000_surface_draft_admission` and its precheck SQL were deleted by the merge (main removed them, -next never changed them). |

## 3. Dropped (superseded by main's 03r model)

The merge removed, with no replacement needed: migrations `20261023080000_product_kind_foundation` and `20261027213000_surface_draft_admission`;
`preconditions/20261027213000_surface_draft_admission.precheck.sql`; `admin-surface-products.controller.ts`, `vendor-surface-products.controller.ts`,
`surface-products.service.ts`/`.spec.ts`, `surface-revision.ts`, `dto/surface-product.{dto,response}.ts`, `moderation-placement-object.spec.ts`,
`product-object-boundaries.spec.ts`, `vendor-object-boundaries.spec.ts`; tests `surface-authoring.e2e.ts`, `surface-matrix.e2e.ts`,
`surface-admission.db-check.ts`, `product-kind.migration-check.ts`, `run-surface-admission.cjs`, `helpers/surface-world.ts`;
`vitest.product-kind.config.ts`, `vitest.surface-admission.config.ts`. The 03a/03c spec and validation docs stay as history.
No remaining reference to `product_surface_profiles`, `surfaceProfile` or the dropped modules exists in `apps/` or `packages/`.

## 4. Kept and adapted

- **CV2-05v-1 product families.** Schema models, `apps/api/src/catalog/product-families.ts` (+ spec), `test/product-family.db-check.ts`,
  `test/run-product-family.cjs`, `vitest.product-family.config.ts`.
  - **Migration renamed `20261028120000_product_families` -> `20261029110000_product_families`.** Reason: at its old position it sorted before three
    migrations already on main (`20261028150000_catalog_mount_narrowing`, `20261028160000_catalog_fixture_types`, `20261029100000_capture_rules_align_v2`).
    Live runs main's migrations, so `prisma migrate deploy` would have had to apply an older-timestamped migration after newer ones, which
    breaks `migrate dev` ordering expectations and the chain runner's "append only" model. The SQL is unchanged byte for byte; only the directory
    name moved. No shared database carries it (only local dev `keyif_catalog`, to be rebuilt). References in code and the 05v spec were updated; the
    history docs (05v-1 review/validation, CV2-12 docs) keep the old name and are not rewritten.
  - `category-mount-narrowing.test.ts`: dropped the assertion `narrowing > product_families` (true only at the old position); the file-exists assertion stays.
  - `product-family.db-check.ts`: the "SURFACE product cannot be a member" case now builds a SURFACE product the way main requires (1 x 1 x 0.01
    placeholders and a `product_surface_specs` row) instead of the dropped `product_surface_profiles`.
- **CV2-05f1 / 05f1b bulk ABO pipeline** (section 7): kept unchanged, except the front-features unit test below.
- **Specs and docs**: CV2-04, 11, 12, 13, 14 (+ architect reviews), 05f1/05f1b/05v-1 reviews and validations, PR27 manual test results, 05h runbook.
- **Seed vendor-membership fix 7f3af89, 05f1b gate profile adapter, `d6c0af7`/`4c3cfbd`/`2930aff` editor fixes, 385ee1d bootstrap**: already in the merge base or merged cleanly.
- **14a pieces**: main already holds the cherry-picked re-pin (`4b181fc`); the merge was clean and the migrations `20261028150000`/`20261028160000` come from main.
- **05h runbook**: `umask 077` removed from the preamble, with a note. On 2026-10-29 it made `git checkout` and `deploy.sh` write tracked files with mode
  600, so the importer's operator uid could not read `package.json` in the image. Private files stay protected by the 700 directories.
- **`tools/catalog-cv2/test_front_features.mjs`**: the "runtime pin" test compared the freshly built `apps/worker/dist/glb.js` with the pinned production
  image build (`0efd1ec8...`), and the export list with the image's list. Main's M7 changed `apps/worker/src/glb.ts` (new sha `9743a3cb...`, more exports), so
  the test failed after the merge (`RUNTIME_PIN_MISMATCH`, then `RUNTIME_EXPORTS_MISMATCH`). The test now pins the build it just hashed (sha and export list);
  `front-features.mjs` and the `PIN` constant are untouched, so the real runs on the ai-server still check the production image `sha256:8420...`.

## 5. Not run (and why)

`run-product-family.cjs`, `run-fixture-types.cjs` and `run-mount-narrowing.cjs` target `keyif_catalog_e2e` (and read `keyif_catalog`), which this task must not
touch. The 14a migrations are on main and are covered by the migration chain; the 05v-1 DB checks were run directly against a scratch database (below).

## 6. Checks (commands, counts)

All in the worktree, scratch resources only: databases `keyif_integ_next_e2e` (the recess e2e guard requires a name ending `_e2e`; the first run on
`keyif_integ_next` failed only those two recess files with that message) and `cv2_05v1_<32 hex>` (name required by the 05v-1 db-check), Redis DB 11,
bucket `keyif-integ-next`, in container `keyif-postgres-1` role `keyif`. All dropped afterwards (checked with `pg_database`), Redis DB 11 flushed
(147 keys), bucket emptied (227 objects) and deleted. No dev server or protected port was used; the API e2e runs the app in process.

| step | command | result |
|---|---|---|
| install | `pnpm install --frozen-lockfile` | exit 0 |
| build | `pnpm --filter './packages/*' build`, `pnpm db:generate`, `pnpm run build` | exit 0 |
| lint | `pnpm lint` (eslint, max-warnings 0), run twice | exit 0 |
| typecheck | `pnpm typecheck` (all workspaces incl. web, mobile) | exit 0 |
| unit | `pnpm test` (8 vitest workspaces + mobile) | 2,876 passed, 8 skipped, 0 failed |
| migration chain | `CHAIN_BASE_REF=origin/main pnpm --filter @keyif/api test:migration-chain` | S1 empty->head 43 migrations PASS; S2 base f63e42ff2 42->43 PASS; S3 35 cases PASS; S4 drift PASS; S5 42 base dirs untouched PASS; S6 207 categories/rules identical PASS; S2b SKIP (retired). Run after the merge commit (S5 needs HEAD to contain main). |
| deploy | `pnpm db:deploy`, `pnpm --filter @keyif/api-client check`, `pnpm seed` | exit 0 each (43 migrations) |
| API e2e | `pnpm --filter @keyif/api test:e2e` with `pnpm --filter @keyif/worker dev` running | 45 files passed, 396 passed, 1 skipped |
| 05v-1 db-check | `vitest run --config vitest.product-family.config.ts` against scratch DB with the full chain (`CV2_05V1_TARGET=scratch`) | 1 file, 59 passed |
| 05f Python tests | `KEYIF_A_TOOLS=<tools/catalog-assets> python3 -B -m unittest discover -s tools/catalog-cv2 -p 'test_cv2_05f*.py'` | 85 passed |
| 05f node test | `node --test tools/catalog-cv2/test_front_features.mjs` | 7 passed (after the fix in section 4) |
| mobile | `expo export --platform all` with `apps/mobile/.env.example` | exit 0 (iOS and Android hbc 10 MB, web) |

## 7. The 05f1 tools on the merged tree and how the ~7,500 import runs

Spec: `CV2-05f-bulk-abo-pipeline.md` (design, stages, delivery table), `CV2-05f1-validation.md` / `-review.md` (tools), `CV2-05f1b-validation.md` / `-review.md`
(gate profile adapter), `CV2-05h-ops-runbook.md` (backup, deploy, importer, R2, live apply), `CV2-05v-product-variants.md` (families).

`tools/catalog-cv2/` (05f): `run-cv2-05f.py` (controller: `tools-list`, `discover`, `select`, `calibrate`, `control`, `preflight`, `s1`, `s1f`, `s2`, `s3`, `s4`, `drive`,
`render-sample`, `verify`), `front-features.mjs`, `cv2-05f-contracts.py`, `cv2-05f-screens.py`, `build-cv2-05f-manifest.py`, `sample-cv2-05f.py`,
`fixture_cv2_05f.py`, data/pins `bulk-mount-defaults.json`, `excluded-families.json`, `reason-codes.json`, `cv2-05f-policy.json` (template, final one is committed after
calibration), `cv2-05f-tools.sha256`; tests `test_cv2_05f_{builder,runner,screens}.py`, `test_front_features.mjs`, `e2e-cv2-05f-adapter.mts`. (05a7 tools
`run-cv2-05a7.py`, `build-cv2-05a7-supplement.py` etc. are also present; 05f loads `run-cv2-05a7.py` by pinned bytes.)
Repo side: `packages/catalog-manifest` (`gate.ts` profile `bulk-abo-1`, `a09-additions.ts`, `selection-r4.ts`, `testing/bulk-synthetic.ts`, `bulk.test.ts`, golden
fixtures `fixtures/bulk-golden-v1/`), worker `a09-cli.ts`/`a09-io.ts`, API `product-families.ts`, and `tools/ops/owner-import/` from main (OPS-01).

How the import runs (05f spec sections 3.6, 4.4, 6): (1) R0 and R1a/R1b on the ai-server via the owner's SSH pane (tool pins, `discover`, `select`, counts must agree with
section 1.2: 7,299 candidates); (2) calibration C and the policy commit; (3) pilot P (100 items, go/no-go numbers); (4) `run-cv2-05f.py drive --through s4` in tmux, then
`build-cv2-05f-manifest.py` per shard to the bundle; (5) authoritative inspection and `a09-dry-run` (run 1), freeze selection r4 (267 + anchors, plus
`selection-r4-families.json`), run 2, owner sample sheets; (6) importer: 05f3 wave 1 creates the anchors (BULK_ABO batches, one product per family) via R2 and the live DB with
the 05h runbook (backup, `migrate deploy`, preflight, R2 upload, apply, each owner-gated); (7) 05f3b wave 2 attaches the siblings as variants (`FAMILY_ATTACH`, needs
05v-2/5/6, which are not in this branch). 05f4 verification follows. The 05v-1 data model in this branch is only the table layer (wave 2 prerequisite).

## 8. Open risks

- `20261029110000_product_families` is the only new migration on top of main: it is DDL only, additive, and its `migrate deploy` path was proven by S2 (base -> head) and by the db-check (59 cases), not on a copy of live.
- Worker `glb.ts` from M7 changed the worker build. The 05f runs pin the older production image `sha256:8420...`; the 05b inspector bundle must be built from the merged commit (05f spec section 6 note), not from the earlier S-run bundle.
- 05f tests needing A's tools (`KEYIF_A_TOOLS`) are skipped silently if the variable is missing (they report OK with skips); CI does not run them.
- `run-product-family.cjs`, `run-fixture-types.cjs`, `run-mount-narrowing.cjs` were not executed here (they target `keyif_catalog_e2e`); the owner's dev DB `keyif_catalog` must be rebuilt (it carries the dropped migrations).
- Wave 2 (siblings as variants) and the 05f2 server runs remain to be done; nothing in this merge changes live.
