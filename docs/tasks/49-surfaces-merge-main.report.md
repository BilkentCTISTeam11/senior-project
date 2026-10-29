# 49 — Merge origin/main into feature/catalog-surfaces

Merge prepared for review; **browser checks are not all green**. No commit or push.

## Scope and merge

Worked only in `catalog-surfaces`. HEAD remains `04a4db8`; MERGE_HEAD is `e1190a9` (fetched origin/main). The merge index has no unresolved entries. Main and sharing checkouts were not edited. Git necessarily wrote this worktree's metadata in the shared `.git/worktrees/catalog-surfaces` directory.

Conflict resolutions:

- `vendor-products.controller.ts`: retained main's SKU uniqueness/race handling, fresh-slug retry, trimming, moderation-aware asset summaries and ownership checks; retained surface/opening validation, nested create/update and relation reads.
- `messaging.service.ts`: retained main's moderation/report functionality and recipient-only inquiry snapshots. Room geometry now reaches surface costing; surface lines are filtered to the recipient vendor, and vendor totals include surfaces.
- `VendorProductEditPage.tsx`: retained main's tabbed form, save controls, model lifecycle and moderation UI. Product-kind and surface/opening fields live in the Basic tab; surface products continue to hide object model upload. The surface Playwright fixture was updated for main's paged admin response, current save label and Media tab.
- `EditorPage.tsx`: main's complete editor is the base. The only additions relative to main are the `editorProductIds` import and use of it when loading the catalog snapshot. Main's `usePlaceProduct` and structural/opening/light/slab editor remain intact.
- `RoomShell.tsx` auto-merged and was inspected: floor, per-wall and ceiling product/variant maps remain connected, including raised floors, dropped ceilings, ceiling frames and structural sides. Main's exterior slab/corner/roof-band meshes retain their intentionally flat library materials and visibility behavior. `surfaceTextures.ts` retains cached texture repeats, avoiding nullable material-map repeat props. Baseboards retain their library material.
- Locales: recursively unioned both trees, preferring main's existing values; JSON parses and recursive en/tr key sets are identical.
- Generated API files: started from main's versions and regenerated with `pnpm --filter @keyif/api openapi:export` and `pnpm --filter @keyif/api-client generate`; no hand merge. Main's new `CostResponse` DTO now exposes `surfaceLines`. The mobile ProductDetail test fixture gained `kind: OBJECT`, `surface: null`, `opening: null` to match the regenerated contract.

## Placement rules, seed and migrations

Category English names are populated on create and update. Seed upserts these placement rules with fixture NONE:

| Categories | Default | Allowed |
| --- | --- | --- |
| parke, laminat, hali-kaplama | FLOOR | FLOOR |
| fayans, seramik, tas | FLOOR | FLOOR, WALL |
| boya | WALL | WALL, CEILING |
| duvar-kagidi, duvar-paneli, kapi, pencere | WALL | WALL |

Existing FLOOR/WALL/CEILING anchors suffice; `AnchorType.SURFACE` continues to mean object stacking. No enum expansion or new migration was needed. This adds metadata for the existing categories and does not implement 46c or door/window placement.

`DATABASE_URL` was checked to name **keyif_surfaces** before deployment. `pnpm db:deploy` applied 16 main migrations successfully; the surface/opening migration was already applied. `pnpm seed` passed (41 categories, 45 base products, 10 surface demos, 6 templates); SQL reads verified all 11 rules and English names.

The two existing raw-SQL indexes are now declared in Prisma: `products_search_vector_idx` (GIN) and `store_locations_geom_idx` (GIST). They were preserved, not recreated or dropped; this removes the two spurious diff drops and requires no SQL migration.

Migration verification:

- `prisma validate`: schema valid.
- `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`: **No difference detected**, exit 0.
- Direct `--from-migrations` initially required a shadow datasource. A disposable `shadow_49` schema inside **keyif_surfaces** avoided creating/touching any other database. Plain replay could not resolve the already-installed public PostGIS `geography` type. A scratch copy of migrations prepended `SET search_path TO shadow_49, public`; a scratch target schema added matching `@@schema("shadow_49")` mappings. No migration DDL was changed. The equivalent namespaced replay returned **No difference detected**, exit 0:

```sh
pnpm --filter @keyif/api exec prisma migrate diff \
  --config ../../tmp/49-prisma.config.ts \
  --from-migrations ../../tmp/49-migrations \
  --to-schema ../../tmp/49-shadow-schema.prisma --exit-code
```

The disposable schema was dropped after the successful read-only comparisons. Original migrations and migration checksums were not edited. The pre-existing modified-after-apply surface migration checksum caveat from 46a remains; no reset or metadata repair was performed.

## Verification

- `pnpm lint && pnpm typecheck && pnpm test`: PASS. Vitest: jobs 13, schema 19, engine 235, worker 8, API 18, web 231; mobile Jest 39 suites / 469 tests. **993 tests total**. Initial attempts found the new cost DTO/fixture contract omissions (fixed), and one busy run had six mobile timeouts; complete reruns passed.
- `pnpm build`: PASS; API type checker reports 0 issues, 209 files compiled; web builds successfully. Existing large-chunk warning remains.
- API smoke at **:3001**: all responses 200. Surface list returned 15 items; door/window lists each returned 3. Seeded oak detail and authenticated vendor detail expose all surface fields (targets, unit, map URLs, repeats, paint metadata, coverage and coats).
- Locale key equality and merge-specific diff whitespace check against origin/main: PASS. Whole-merge whitespace check against old HEAD reports upstream existing blank EOFs and PDF whitespace; these upstream files were left intact.
- Mobile AGENTS.md extras: web and iOS Expo export PASS to `/tmp/keyif-surfaces49-mobile-{web,ios}`. `pnpm why react --depth=10` resolves react 19.2.3. Expo doctor: 20/21 PASS; existing patch-version mismatches for 8 packages, no dependency upgrades made.

Logs: `/tmp/49-checks-final.log`, `/tmp/49-build-final.log`, `/tmp/49-openapi-final.log`, `/tmp/49-db-deploy.log`, `/tmp/49-seed.log`, `/tmp/49-smoke.log`, `/tmp/49-db-schema-diff-final.log`, `/tmp/49-migration-diff-final.log`, `/tmp/49-expo-{doctor,web,ios}.log`.

## Browser checks and manual review

Ports 5173 and 3001 were free at the initial gate. Only this worktree's API :3001 and Vite :5173 were started. A temporary Vite config proxied requests to :3001; no tracked dev-server configuration changed. Playwright ran with `--workers=1` for editor, surface-products and vendor-surface-product specs on mobile and desktop. The first sandbox launch was denied; the permitted browser rerun completed.

Initial full browser run: **1 passed / 7 failed**. Desktop surface apply/cost/save/reload/library scenario passed. Failures: editor camera button stability at editor.spec:60 (known baseline), catalog pagination 40→45 cards at editor.spec:300 (additional failure), mobile surface catalog locator timing, and vendor spec's old array-shaped admin response. Vendor spec was adapted to main's paged response and tabbed form; focused rerun results are recorded below. Walkthrough specs were not run.

Manual reviewer steps (not a claim of a separate human walkthrough):

1. Open a saved design with interior walls/columns/openings/lights and nonzero floor/ceiling thickness; verify the main editor tools and shell/slab materials.
2. Apply seeded oak to the floor, paint to one/all walls and ceiling; check textures, vendor totals, undo/redo, save/reload and library fallback.
3. Create/edit a surface product in Basic, upload texture, switch to Media for its photograph, save/publish; verify model upload is hidden and object products retain model lifecycle UI.
4. Review inquiry attachments with two vendors: each recipient should see only their own object/surface lines and subtotal.
5. Inspect category rules and English category names in admin after seed.

Scratch files in `tmp/` are untracked verification helpers, alongside pre-existing helpers. User-provided tasks 49–51 remain untracked. Only the task report is added to the merge beyond tracked source changes. Commit/push were not performed.

Final focused browser results:

- `surface-products.spec.ts`: **2/2 PASS**, mobile and desktop (3.0m and 1.2m respectively), `/tmp/49-playwright-surfaces.log`. In that intermediate run the vendor tests still used the old compiled save locator and failed; the final vendor-only run below supersedes them.
- `vendor-surface-product.spec.ts`: **2/2 PASS**, mobile and desktop (6.8s / 5.7s), `/tmp/49-playwright-vendor-final.log`.
- The final `pnpm lint && pnpm typecheck && pnpm test` ran after the test-source fixes and passed, `/tmp/49-checks-final.log`. Final build also passed, `/tmp/49-build-final.log`.

Remaining open points: editor.spec:60 camera-control stability (known baseline) and editor.spec:300 pagination assertion on both profiles. Thus the merge is reviewable, but the complete browser gate remains red. No claim that every task check passed. Expo doctor patch mismatch and the inherited local migration checksum caveat also remain.

Services on :3001 and :5173 were stopped at completion. No other process was stopped. The pnpm bootstrap-only lockfile additions were discarded; the lockfile matches main. Merge changes and this report are staged; task briefs and scratch files remain untracked.

## Follow-up: editor.spec:300

Investigated on `feature/catalog-surfaces` with the existing merge left in progress; no stash, commit or push. Main comparison used a detached `/tmp/keyif-49b-main` at `e1190a9fed86f106e1cef473878ada9d5be94017`, with its own lockfile-installed dependencies and main-built workspace packages. Its Vite server used :5174; the branch used :5173. Both proxied to this worktree's API :3001 and `keyif_surfaces`. No other database or existing checkout was modified.

### Main comparison and root cause

- Unmodified main, isolated pagination test, mobile + desktop, `--workers=1`: **2 passed** (17.9s / 11.6s).
- Unmodified branch, same isolated test: **2 passed** (17.8s / 14.6s).
- Unmodified main, complete mobile `editor.spec.ts` order: pagination **passed** after the known camera failure; 45-card assertion started at 17.160s, final button check at 18.075s.
- Unmodified branch, full editor + surfaces order: mobile pagination reproduced the **30-second total test timeout** (34.1s including failure/teardown). Desktop pagination passed. The pagination request/data were correct: page 1 contained 40 items, page 2 returned HTTP 200 with the remaining 5, total 45, in 73.766ms. The failure's final accessibility snapshot contained all 45 cards, including `Test Ürünü 44`.

The misleading “40 instead of 45” result was not a 40-item limit or broken next-page calculation. The failing trace placed the 45-card assertion at **29.595s**, with the final show-more-button check starting at **30.746s**, after the default test deadline. Setup first loaded the unrelated home/catalog page solely to write localStorage, then navigated again to the editor. In the slow full run that first navigation/auth bootstrap alone consumed about 6.6s, before the editor interactions. This exhausted the test's total budget under software-WebGL/browser load. Main passed the comparison runs; it is not claimed to have a deterministic pagination failure.

`CatalogSheet.tsx`, `Sheet.tsx`, the fetch wrapper, and `nextProductPage`/`useInfiniteProducts` were identical to main. Before this fix the entire editor spec was also identical. No application pagination change was justified by the evidence.

### Fix without weakening the test

Changed only the shared auth preparation in `apps/web/e2e/editor.spec.ts`: initialize the browser's localStorage once with `BrowserContext.setStorageState`, preserving the registration's refresh cookies and deriving the origin from the registration response. This avoids rendering the home catalog just to seed auth, and it does not continually reinject credentials on reload.

The registration/room/design API assertions, all test bodies, real button click, **40 → 45** count assertions, disappearance of “Daha fazla göster”, timeouts (30s test / default expectation timeout), browser profiles and worker count remain unchanged. No forced clicks, skips, retries or increased timeouts were added. The existing camera test remains outside this pagination fix.

### Verification and cleanup

Codex hit its usage limit before finishing this section. The reviewer (Claude) completed it.
Docker had stopped in the meantime. After restarting it:

- `pnpm lint && pnpm typecheck`: pass. Vitest: all packages pass (jobs 13, schema 19, engine 235,
  worker 8, API 18, web 231). Mobile Jest: 39/39 suites, 469/469 tests.
- `playwright test e2e/editor.spec.ts e2e/surface-products.spec.ts --workers=1` (mobile + desktop):
  4 passed. Pagination (`editor.spec:302`) passes on both profiles. The only failures are the
  known baseline camera test (`editor.spec:62`, formerly :60, "Yakınlaştır" not disabled) on both
  profiles.
- The temporary `/tmp/keyif-49b-main` worktree and its Vite server were removed. The bootstrap-only
  `@pnpm/exe` lockfile lines were reverted.
