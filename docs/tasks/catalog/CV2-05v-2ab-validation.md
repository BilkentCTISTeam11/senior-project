# CV2-05v-2a / 2b — validation

Date 2026-10-29. Spec: `CV2-05v-2-6-wave2-spec.md` rev 3 + 3a (sections 4.1-4.6, 10, A1, B1, B2, B7, C1). Two commits on `feature/cv2-05v-2ab`
(one deploy): **2a** the API read contract (`family-read@1`), **2b** one card per family (`family-collapse@1`). Base: `origin/main`
(PR #37 = 05v-1b + 05v-5 merged). No migration, no scene-schema/engine change, nothing pushed or deployed.

## What changed

| area | change |
|---|---|
| `GET /health` | `capabilities: string[]` (`apps/api/src/health/capabilities.ts`); 2a contributes `family-read@1`, 2b `family-collapse@1` (A1) |
| cards (`ProductCard`) | `family: ProductCardFamily \| null` (visible picker members, union axis, price range of visible members, up to 6 swatches, card product first, `chip` colour/text/photo, `matches` against the list predicate, `has3d`). One extra batched member query per page (+ one predicate query when `list()` passes its `where`) |
| detail (`GET /products/:slug`) | `family: ProductFamilyDetail \| null` |
| `GET /products/:id/family` (new, public, throttled) | lazy read; body is JSON `null` for no/ineffective family; INACTIVE or taken-down requested row appears only as `available:false` (B7); DRAFT, deleted, unknown id, standalone, > 40 visible members: `null`; non-UUID: 400 |
| `GET /products/batch` | `familyId`, `familyAxis` (member's own axis), `familyMemberCount` (visible picker members; 0 without family); `familyId` also for a withdrawn placed sibling; one grouped query |
| `cardsByIds` | now filters `takenDownAt` (favourites no longer show taken-down products) |
| listing (`GET /products`) | filters per member, then `DISTINCT ON (gid)` with `gid = coalesce(family_id, product id)`; representative: default member, then `sort_order`, then id (price sorts: cheapest/dearest first; relevance with `q`: rank first); `total` = `count(DISTINCT gid)`; `newest` orders by `family_created_at` (min `created_at` over all visible picker members, filter-independent, B2); every order ends in the member id; non-picker axis excluded by the allow-list (`m.axis::text = ANY(...)`, never `<> 'MOUNT'`, B1) |
| home `NEW_ARRIVALS`, vendor page (48 newest), "other from vendor" | family age rule / collapse (own family excluded) |
| vendor `productCount`, map `vendor.productCount`, category tree | `count(DISTINCT gid)`; tree = standalone sums plus a set union of family ids up the tree (parent equals its subtree listing `total`) |
| OpenAPI / api-client | regenerated (`FamilyAxis`, `FamilySwatchResponse`, `ProductCardFamilyResponse`, `FamilyMemberResponse`, `ProductFamilyDetailResponse`, new route, `HealthResponse.capabilities`) |

Unchanged on purpose (spec 4.5): favourites, editors' picks, recently viewed, admin/vendor lists, sharing, analytics, entitlements counts.
No new strings (API only), so no i18n change.

## Environment (all scratch, dropped afterwards)

Container `keyif-postgres-1`: databases `keyif_v2ab_e2e` (API e2e) and `keyif_v2ab_lat` (latency/snapshot); Redis DB 5; bucket `keyif-v2ab`;
API on port 3107 for the snapshot/latency runs (in-process ephemeral ports for the e2e). Migrations applied with `prisma migrate deploy`
(45 migrations), `pnpm seed` (45 demo products). No port 3000/5173/8081/3100/5273/8082, no `keyif_catalog*`/`keyif_mobile*`/`keyif_editor` access.

## Zero-membership behaviour is identical (before/after snapshot)

Fixture: `keyif_v2ab_lat` = demo seed + 7,650 synthetic ACTIVE products (`apps/api/test/perf/synthetic-catalog.sql`), **no** family rows,
one `NEW_ARRIVALS` home module. The live seed (267 products) is not available locally; with zero `product_family_members` rows the old and
new code paths are equal by construction and this proves it at 7,705 products.

`node apps/api/test/perf/public-snapshot.mjs <base> <out> [--strip-family] [--drop-others]`: 55 requests (34 list URLs: pages 1/2/3/40/60-size, all four sorts,
search, category/subtree/multi-slug, colour/material/style/price/has3d/vendor/city/kind/mountable/anchorType/roomType/allowsAnchor; `/categories`; `/home`;
both vendor pages; two map calls; `/products/batch` of 20 ids; 12 product details). `view_count` is reset from a saved table before each run.

| run | code | sha256 of the snapshot |
|---|---|---|
| before (twice, repeatable) | `3dba2fa` (old) | `c6627fb995f0df660097885e76997106eb757ae309b6fab8cd5407e8f7a89313` |
| after | 2a+2b, `--strip-family` | `c6627fb995f0df660097885e76997106eb757ae309b6fab8cd5407e8f7a89313` |

`cmp` reported BYTE-EQUAL (1,044,023 bytes, 55/55 requests 200). `--strip-family` removes only the additive keys `family`, `familyId`, `familyAxis`,
`familyMemberCount` after the script asserted that each is `null`/`0` (no problem reported). Two documented exceptions, both pre-existing nondeterminism:
`otherFromVendor` is left out of the comparison (`--drop-others`; the old query ordered by `place_count` alone, so ties came back in heap order; the new one adds `id`),
and `/products/batch` is sorted by id (no `ORDER BY`, unchanged).

## Latency (spec C1 gate: list p95 < 150 ms, category tree p95 < 100 ms at about 7,700 products)

`node apps/api/test/perf/latency.mjs http://localhost:3107 40`: 40 rounds after a warm-up, sequential, wall-clock per request incl. hydration, local Docker
Postgres on the developer Mac. 14 list URLs (default, page 2, page 100, newest, price asc/desc, `q` x2, category x2, colour, has3d, vendor+price, category+colour+has3d)
= 560 requests; tree = `/categories` x 40.

| dataset | code | list p50 / p95 / max (ms) | tree p50 / p95 / max (ms) |
|---|---|---|---|
| 7,705 products, 0 families | old (`3dba2fa`) | 15.5 / 25.3 / 35.1 | 8.1 / 9.2 / 14.0 |
| 7,705 products, 0 families | 2a+2b | 15.3 / **20.5** / 23.5 | 8.4 / **10.2** / 10.7 |
| 7,705 products, **1,340 families / 4,021 members** (5,016 cards) | 2a+2b | 22.0 / **32.6** / 39.4 | 18.2 / **21.0** / 22.2 |

Both gates pass with a wide margin (150 ms / 100 ms). The worst single list URL with families is `sort=newest` (p50 33 ms, p95 34.7 ms: it adds the family-age join).
Other collapsed surfaces with 1,340 families (not budgeted): `/home` p95 22.9, `/vendors/mera-form` (7.5k products) p95 24.7, product detail incl. other-from-vendor p95 18-20,
`/map/locations` p95 19.7. The family fixture is `apps/api/test/perf/synthetic-families.sql` (families of 2-4 members, colour/size/colour+size axes).

## Checks (CI mirror)

| step | result |
|---|---|
| `pnpm install --frozen-lockfile`, `pnpm --filter './packages/*' build`, `pnpm db:generate` | ok |
| `pnpm lint` (`--max-warnings 0`) | 0 problems |
| `pnpm typecheck` (all workspaces incl. web and mobile) | clean |
| `pnpm build` | exit 0 |
| `pnpm test` (all workspaces; mobile jest last) | every workspace passed: 13, 137, 622, 383 (+4 skipped), 943 (+1 skipped), 532 (api, 50 files), 407 (+3 skipped) tests under vitest, then mobile jest 1,173 passed (80 suites) |
| `pnpm --filter @keyif/api-client check` | no diff after regeneration |
| `CHAIN_BASE_REF=origin/main pnpm --filter @keyif/api test:migration-chain` | S1, S3 (35 cases), S2 (base 631350b, 45 -> 45 migrations), S6, S4, S5 PASS; S2b skipped (retired). No migration in this change |
| `pnpm --filter @keyif/api test:e2e` with `pnpm --filter @keyif/worker dev` running, on `keyif_v2ab_e2e` | 48 files, 449 passed, 1 skipped, 0 failed (the skip pre-exists) |

New tests: unit `product-families.query.spec.ts` (chip rule, effective families incl. 40/41 cap, swatch order and cap, `matches`, DTO narrowing incl. non-picker axis,
allow-list SQL text, one member query per page), `categories.spec.ts` (family set union), `products-list-order.spec.ts` (collapse SQL shape, total order, `family_created_at`,
no `MOUNT`), `health/capabilities.spec.ts`. e2e `product-family.e2e.ts` (2a: 19 tests) and `product-family-collapse.e2e.ts` (2b: 20 tests, helper
`test/helpers/families.ts#expectNoDuplicateFamilies`). The existing mocks in `placement.spec.ts`, `recess-gate.spec.ts`, `object-boundaries.spec.ts` gained the two Prisma
members the new code calls.

### e2e coverage map

2a: capability on `/health`; card family block (count, union axis `COLOUR_MATERIAL_SIZE`, price range over visible only, swatch order/cap 6, chip kinds, photo chip exactly for
ordinal labels, `matches` by colour and price predicates); hidden (INACTIVE, taken down, DRAFT, deleted) never listed, counted or in a swatch; standalone, bundle, one-visible
family -> `family: null`; 40-member family accepted, 41 fails closed (cards, lazy route); favourites omit a taken-down product; detail `family` with `selected`; lazy route
(visible request, INACTIVE and taken-down requested row `available:false` with 9 members and no other hidden sibling, DRAFT/deleted/unknown/standalone/ineffective -> JSON `null`,
non-UUID 400); batch (`familyId` for withdrawn siblings, `familyMemberCount` visible-only, own asset per member, bundle/standalone null/0, 100 ids with 40-member families).

2b (synthetic family with colour/material/size-style members, a hidden INACTIVE member and a taken-down member, a taken-down default, a family split over two leaves):
family once in `GET /products` and `total` counts it once; representative per sort (relevance by representative place count, `newest` by family age, price asc/desc, taken-down default
falls back to the lowest `sort_order`); a fresh sibling on an old anchor does not make the family new (`newest`, home, vendor page); colour filter returns the matching member
and `newest` + colour filter keeps the old family below the newer standalone product (B2); `has3d` skips the default without a model; text query once; four sorts stable across
pages with and without `q`; hidden members never a card; favourites not collapsed; home `NEW_ARRIVALS` window 3 days; vendor page 48 newest and `productCount`; map
`productCount`; tree parent == subtree listing `total`, split family counted once at the parent; other-from-vendor excludes the own family.

## Open risks and notes

1. Latency was measured locally on synthetic data (flat ~7.7k products, 1,340 families); live hardware and data distribution can differ. Margin is 4-5x on the list and ~5x on the tree.
2. The before/after proof uses the demo seed plus synthetic products, not the live 267 seed products; the argument for live is that no family row exists (post-deploy check: same
   snapshot on live before/after, plus `capabilities` on `GET /health`).
3. `otherFromVendor` tie order (equal `place_count`) is now deterministic (`id`); it was unspecified before. `GET /products/batch` order is unchanged (unspecified).
4. Relevance without `q` ranks a family by the representative's `place_count` (C2, accepted); a popular sibling does not lift the family.
5. Nothing consumes `family`, `familyId` or `capabilities` yet: the web picker/cards (3a/3b), mobile (4) and the importer wrapper probe (6c) come next. Until 6c, the "no attach before collapse" gate is only a convention.
6. A `MOUNT` axis cannot be created before CV2-12g's enum value exists, so non-picker handling is covered by unit tests (allow-list in TS, SQL text, DTO narrowing), not by an e2e row.
7. The lazy route returns JSON `null` through `res.json` (a Nest handler returning `null` sends an empty body); the generated client types it as `ProductFamilyDetailResponse | null`.
8. Rolling the API image back below this commit while attached siblings are ACTIVE would list them as separate cards (spec 11 rule stands).
9. Branch was created from `feature/cv2-05v-5` (`3dba2fa`); PR #37 has since merged as `631350b` on `main`, and this branch was rebased onto it.

## Review fixes (CV2-05v-2ab-review.md, L1-L5) and a correction

| finding | fix |
|---|---|
| L1 | lazy route: the taken-down branch requires status ACTIVE or INACTIVE, so a DRAFT that was also taken down answers `null` (e2e: member `h5`, DRAFT + taken down) |
| L2 | `OVERSIZED_FAMILIES` (more than 40 visible picker members) is excluded from the collapse in SQL (`EFFECTIVE_FAMILY`, used by the listing, count, `newest` age, home/vendor page, other-from-vendor, vendor/map counts and the category tree): all 41 members of a 41-member family list as ordinary cards, `total` and the tree count them, `family` stays null. e2e updated (43 cards/count in the category), unit test of the SQL shape. Spec 9.3 note added: `family_too_large` counts members after the attach and the API fallback must not be relied on |
| L3 | the `NEW_ARRIVALS` e2e module uses `limit: 500`, so the 45 demo-seed products (inside the window, possibly newer than the fixtures) cannot crowd the fixtures out; the assertions look at the suite's own ids. Verified on a database seeded minutes before the run |
| L4 | `FavoritesService.add` requires `takenDownAt: null` (404 for a taken-down product); e2e added. `GET /favorites/ids` is unchanged (returns saved ids as before) |
| L5 | lazy route documents the path parameter as `format: uuid` and the 400 (`ApiErrorDto`); openapi.json and schema.d.ts regenerated |

**Correction.** The earlier report said typecheck was clean for all workspaces. It had run against a stale `packages/api-client/dist`; after the client was rebuilt,
`apps/mobile` failed because `ProductCard.family` is now required (`cardFromDetail` in `src/catalog/searchState.ts` and one fixture in `src/__tests__/product3d.test.tsx`).
Both now set `family: null` (05v-4 will map the real family). `pnpm typecheck` is clean again after `pnpm --filter @keyif/api-client build`.

Re-run on fresh scratch resources (dropped afterwards): `pnpm lint` 0 problems, `pnpm typecheck` clean, api unit tests 533 passed (50 files),
e2e `product-family`, `product-family-collapse`, `product-family-guards`, `catalog`, `catalog-placement`, `catalog-surfaces`, `catalog-bundle`: 7 files, 78 tests passed.
Latency after the L2 change (same 7,705 products, 1,340 families): list p50 32.1 / p95 **59.2** / max 70.5 ms, tree p95 24.3 ms, other surfaces p95 44.9 ms.
The oversized-family sub-select costs about 25-30 ms p95 on the list (it scans the member table once per use); still well inside the 150/100 ms budgets. The earlier numbers above are those of the first commit.
The zero-family byte-equality snapshot was not re-run for this change; with no family rows `EFFECTIVE_FAMILY` is NULL for every row, i.e. the same grouping as before.
