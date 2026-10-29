# CV2-07a — review fixes (2026-10-25)

Independent Code Reviewer: approve after one blocker (unit: scene-engine 259, api 244, web editor 185,
tsc clean for those). Independent security: source APPROVE; runner NOT YET (R1-R3). Orchestrator full
run: build/lint/test pass, api-client parity pass, **typecheck fails in apps/mobile** (new required DTO
fields).

1. (blocker) `apps/api/test/catalog-placement.e2e.ts`: remove the catalogue-stack guard and the fixed
   port (`createTestApp(3101)`), revert the `port` parameter in `test/helpers/app.ts`; the suite must
   run in CI on its own DB like every other e2e file (isolation is orchestration, not repo code).
2. Move the runner out of the repo to `/private/tmp/cv2-07a-api-e2e.mjs` (not committed) and harden
   it: R1 DB port must be 5432 and Redis port 6379; R2 before `prisma:deploy` connect with `pg` and
   stop unless `current_database()` = `keyif_catalog_e2e`; R3 env allowlist (PATH, HOME, TMPDIR,
   JWT_*, S3_ENDPOINT/S3_REGION/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY, ADMIN_EMAIL/ADMIN_PASSWORD,
   PLAN_*, ASSET_MAX_* and whatever `validateEnv` requires) plus forced overrides; `process.umask(0o077)`;
   accept the same hosts as the test (localhost/127.0.0.1).
3. Mobile typecheck: add `allowedAnchors`/`mountable` where mobile builds product cards
   (`apps/mobile/src/catalog/searchState.ts:72`) and in test fixtures (`product3d.test.tsx:67`), and
   `roomTypes` in `categoryFilters.test.tsx:7`; no behaviour change.
4. `validation.ts:245-249`: grant the compat WARNING only to the first occurrence of an item id (or
   BLOCK duplicate ids); unit test with duplicated grandfathered items.
5. Parity test: add a rule row with `allowed_anchors` NULL; the migration probe temp table allows NULL.
6. `placement.ts:27-30`: collapse the redundant `EXISTS rule` (or comment why it stays).
7. Remove the `apps/web/src/editor/heightRules.ts` shim; import from `@keyif/scene-engine`.
8. Locale texts — tr: "Bu eşyanın kayıtlı yerleşimi artık kategorisinde sunulmuyor; kalabilir ama yeni
   eşyalar böyle yerleştirilemez." en: "This item's saved placement is no longer offered for its
   category; it can stay, but new items can't be placed this way."
9. Nits: import order (`designs.service.ts:17-23`, `editor.store.ts:27-32`); make the `anchorType`
   query parameter use `enumName: 'AnchorType'` too (regenerate api-client).
