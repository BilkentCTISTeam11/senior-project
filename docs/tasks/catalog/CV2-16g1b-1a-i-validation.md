# CV2-16g1b-1a-i validation record

Part G1b-1a-i of `CV2-16g1b-sliding-doors.md` (rev 2, section 9 overrides sections 1-8): plumbing for `slide_mode`, no behaviour change except one intended fix.
Branch `feat/cv2-16g1b-1a-plumbing`, on top of G1b-0 and G1b-3 (base `d085fcb5`). Local commits only, nothing pushed.

## What changed

| Area | Change |
|---|---|
| Migration `20261109120000_opening_slide_mode` | `CREATE TYPE "OpeningSlideMode" (SURFACE, POCKET, IN_FRAME)`; nullable `product_opening_specs.slide_mode`. CHECK `opening_spec_slide_mode_sliding_only` (mode needs `operation = SLIDING`) and `opening_spec_surface_hole` (SURFACE needs non-null `clear_width` and `clear_height`). `CREATE OR REPLACE opening_spec_content_touch()` watches 8 columns. Header holds the `--\|` inverse (restores the 7-column body, drops constraints, column, type and the `_prisma_migrations` row). "display and sort only" is reworded in the migration header and in `schema.prisma`: hole size for SURFACE, otherwise display and sort. The old migration `20261107140000` is not edited (S5 immutability). |
| `catalog-manifest` | `OPENING_SLIDE_MODES`, `slideMode` on `OpeningBlockSchema` and on the seed metadata `opening` (omitted when absent, so pinned metadata hashes are unchanged), `OpeningSpecRow.slideMode`, `openingSpecOf` refuses a mode on a non-SLIDING operation. Gate codes: `opening_slide_mode_missing` (any SLIDING record), `opening_slide_mode_invalid` (SURFACE/POCKET on a window), `opening_slide_mode_only`, SURFACE overhang window in `opening_nominal_invalid` (width +0.08..0.14, height +0.05..0.20), `opening_slide_depth_mismatch` (max z - 0.05 within 5 mm, floor 0.01), `opening_pocket_z_extent` (\|z\| <= 0.04). |
| API | `OpeningSpecResponse.slideMode` (optional, nullable, enum `OpeningSlideMode`). `OpeningSpecDto` (the vendor input) has no `slideMode`: the global `ValidationPipe` (`forbidNonWhitelisted`) answers 400. `openingSpecProblem` also covers a STORED mode (SLIDING only, SURFACE hole) so a vendor edit of an importer row answers 400 with the field, not a CHECK 500. OpenAPI exported, `api-client` schema regenerated. |
| Worker | `product_opening_specs:seed` contract and `apply` write `slide_mode` (NULL for the 15 hinged g1a doors). |
| Server and editor parity | Shared `productDimsOf` (scene-engine; used by `designs.service.ts` and the web store) carries `clearWidth`, `clearHeight`, `slideMode` and `available` into `openingSpec`. `OpeningFitSpec` has the three new optional fields (carried, not read: G1b-1a-ii reads them through `openingHoleOf`). |
| Intended behaviour fix (spec 9.11) | `slidingDoorIds` skips a product with `openingSpec.available === false`, so a delisted sliding product keeps the swing arc in validation as the editor already does. The server passes `placeable()`, the web its `product.available`; absent means available. |
| Review follow-ups | (1) `surfaceUpdateData` strips `undefined` entries from the PATCH before merging it over the stored row: a DTO instance has own keys set to `undefined` for omitted fields, which overwrote stored values in the merge (false `SURFACE_NEEDS_HOLE` on a partial PATCH; a SLIDING to SINGLE_LEAF patch without `slideDepth` slipped past to the DB CHECK as a 500). Tests run the body through the real `ValidationPipe` config of `main.ts` and then `surfaceUpdateData` (both fail without the fix). (2) `openingProductIssues` skips the slide-clearance zone for a delisted (`available === false`) sliding product: it is treated as hinged (arc, no `DOOR_SLIDE_CLEARANCE`). Test added. |
| G1b-3 hook | `openingTakesCurtainRail(opening, product)` returns false for a DOOR whose fitted product has `slideMode === 'SURFACE'`. Passed where a rail is offered or created: `addCurtainRail`, `fitOpeningScene`, the opening sheet. A rail that already hangs over such a door stays editable and removable. Engine ownership paths over existing rails (`openingOfRail`, `openingHeadUnder`, lighting, reproject) are deliberately unchanged. |
| Web types | `slideMode` on `OpeningSpec` in `surfaceProducts.ts` and `vendor/products.api.ts` (read-only). The vendor edit page now posts `openingSpecBody(...)` (the seven vendor fields): it used to post back the whole hydrated row, including `productId` and now `slideMode`. |

## Deviations and decisions

1. **Registry shell for `g1b` not added.** Spec 9.10 lists it for 1a-i, but an entry needs `sourcesFile` and its sha256, a fixture set, `validateRows`, `sourcesDrift`, names and families, all of which come with the G1b-2 assets. An empty entry would make `--set g1b` selectable and a test over `OPENING_SET_NAMES` would need exceptions. The widened expectation union (`slideMode`, `slideDepth`, `stackHint`) goes with it. Both move to G1b-2.
2. **`opening_slide_mode_missing` applies to every SLIDING record**, not "a g1b record": the gate has no set identity. No shipped record is SLIDING, so this is inert today; the existing gate test for a sliding door now names `IN_FRAME` and a measured depth.
3. `slide_mode` is a Postgres enum (`OpeningSlideMode`), as asked, not TEXT with a CHECK as in spec 2.1.
4. The worker insert column list changes (adds `slide_mode`); the 15 g1a rows write NULL. The migration must be deployed before the worker, which the live runbook already requires (migrations run first).
5. The `g1b` pocket-wall and stack-space rules, `openingHoleOf`, `effectiveFit` changes and the new issue codes are G1b-1a-ii and untouched here.

## Checks (all run on this branch)

Scratch databases only: `keyif_cv216_scratch_2f28cda7` (up, CHECKs, trigger, down, up again, dropped at the end), the worker's opt-in scratch tests (`keyif_cv216_scratch_<hex>`, self-dropped) and the migration-chain runner's own `chain_<hex>` databases (self-dropped). No other database was touched.

| Check | Result |
|---|---|
| `prisma validate`, `prisma generate` | valid, client generated |
| Manual up on scratch (`migrate deploy`, 68 migrations) | applied; `migrate status` up to date |
| Manual CHECKs on scratch (chain-head fixture) | POCKET on SINGLE_LEAF refused (`opening_spec_slide_mode_sliding_only`), SURFACE without hole refused (`opening_spec_surface_hole`), `BARN` refused (enum), SURFACE with hole accepted, `content_version` 2 -> 3 on a mode change |
| Manual down (the `--\|` lines in one transaction) | column, type, both CHECKs and the `_prisma_migrations` row gone; trigger function back to 7 columns and still bumps `content_version`; then `migrate deploy` re-applied the migration cleanly |
| Migration chain runner | S1 empty -> head 68 migrations PASS; S3 row-level 192 cases PASS (includes the new slide_mode cases and the content-version check); S2 base `5a5c3982` (67) -> head (68) PASS, fixtures unchanged; S4 drift none; S5 base migrations immutable (67 untouched); S6 data parity PASS; S2b skipped (retired scenario) |
| catalog-manifest | vitest 29 files, 868 passed, 7 skipped; tsc and eslint clean |
| scene-engine | vitest 99 files, 2020 tests; after the follow-ups the other 97 files re-ran green, 2007 tests, without the slow guard and performance files (the layout performance test is timing-sensitive and passed alone; one run under load exceeded its 15 s budget); tsc and eslint clean |
| api | vitest 149 files, 2226 passed (after the follow-ups) (with the placeholder env CI uses; without it only `line-seed.spec.ts` errors on env validation); tsc clean; OpenAPI exported (`nest build` and `openapi-export`) and `api-client` regenerated and built |
| worker | vitest 68 files, 990 passed, 6 skipped (opt-in DB files); `opening-delta-db` and `opening-g3a-db` run with `CV216_SCRATCH_DB=1`: 2 files, 4 tests passed; tsc clean |
| web | vitest 212 files, 2473 passed, 1 skipped; `tsc -b --noEmit` clean; eslint `--max-warnings 0` clean on all changed files |

New tests: gate codes and SURFACE/POCKET rules, `openingSpecOf` mode, chain S3 cases, API vendor DTO refusal (create and update, every value incl. null), importer-row edit 400s, response class carries `slideMode`, server `catalogFor` dims equal the web `productDimsOf` on the same product, delisted product keeps the arc (validation and `slidingDoorIds`), SURFACE rail exclusion (engine, store, `fitOpeningScene`), vendor page body.

Not run: Playwright and the web e2e (no servers started, ports untouched), the product e2e files that need a live API.
