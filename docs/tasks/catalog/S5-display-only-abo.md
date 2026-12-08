# S5 — Açık Katalog (ABO) products are display-only; test listings hidden

ClickUp: z8tj1j71zr. Branch `feature/s5-display-only` from `origin/main` `0f1eebb4`. Handoff:
`~/projects/handoffs/05-katalog-abo/HANDOFF.md`. No push / PR / deploy without the owner's go.
Architect review (2026-12-08): approve with changes; all required changes are folded in below.

## Why

The ABO dataset is CC BY-NC 4.0 (arXiv 2110.06199). Its products stay in the catalogue so interior designers can
show them, but they are never sold, quoted or inquired about. The boundary must be one enforceable rule that the
future cart/order work (S8 SA-1) imports, and visible to customers.

## Facts verified in code (2026-12-08)

- Every `abo`-source record in `packages/catalog-manifest/data/seed-v2-metadata.json` belongs to vendor
  `renoda-acik-katalog` (`BULK_VENDOR_SLUG`, `packages/catalog-manifest/src/bulk-import.ts:78`) and that vendor has
  no other source (212 abo; `renoda-studyo` holds renoda-sam3d / renoda-fixture). Live bulk import uses the same slug.
- Provenance is relational: `catalog_source_products.source = 'abo'` on the family anchor; attached family siblings
  carry it only through `catalog_source_models.product_id` → `source_product` (`schema.prisma:1065-1067`,
  `credits.service.ts:77`). `catalog_import_vendors` marks importer-bound vendors.
- `isPriceIndicative` (`apps/api/src/catalog/price-indicative.ts`) is true for every importer-bound vendor,
  including `renoda-studyo` (paints) — it is **not** the licence rule.
- The importer writes `contact_prefs = {"inquiry": false}` for import vendors (`apps/worker/src/catalog-import/apply.ts:607`),
  but that is vendor-editable data, not a product rule.
- Ask-the-vendor paths: `MessagingService.openThread` (`apps/api/src/messaging/messaging.service.ts:67`; product,
  vendor-only and design inquiries; web/mobile compose and the AI commerce card all post `/inquiries`) and product
  Q&A `askQuestion` (`apps/api/src/reviews/reviews.service.ts:234`).
- There is **no** cart, order, checkout or supplier-quote (Pro) code anywhere. Nothing to stub; the exported
  predicate is the contract S8 will use.
- Titles are debranded at import (`derivePublicName`, `packages/catalog-manifest/src/names.ts:32`; the gate rejects
  any `hasBrandToken` public name, `gate.ts:304`). Every importer writes `catalog_source_models.private_name = NULL`,
  so the raw source title is not in the DB; the bulk record carries only `publicName` (`bulk-import.ts:619`).
- Public visibility is one helper set (`apps/api/src/catalog/public-where.ts`) used by search, families, modular,
  slug redirect, credits, sitemap, home, favorites, reviews and AI tools, plus inline copies listed in Decision 6.
- No marketing / landing / VSL docs exist; `docs/strategy/01-market-and-revenue-strategy.md` holds marketing notes.

## Decisions

1. **Display-only is derived, not stored.** `displayOnly = vendor.slug ∈ DISPLAY_ONLY_VENDOR_SLUGS
   ([BULK_VENDOR_SLUG]) OR catalogSourceProduct.source ∈ NON_COMMERCIAL_SOURCES (['abo']) OR
   catalogSourceModel.sourceProduct.source ∈ NON_COMMERCIAL_SOURCES`. Any arm suffices (fail closed: an ABO asset
   under another vendor, a sibling of an ABO anchor, or a hand-made listing under the ABO vendor all stay
   display-only). No backfill, no drift between importer and flag.
2. **One server module** `apps/api/src/catalog/display-only.ts`, next to `price-indicative.ts` (pure except the
   `ConflictException` used by `assertPurchasable`; every consumer is in the API):
   - `DISPLAY_ONLY_VENDOR_SLUGS`, `NON_COMMERCIAL_SOURCES` (readonly), `isDisplayOnlyVendorSlug(slug)`.
   - Selects split like `IMPORT_VENDOR_SELECT`, so spreading never clobbers a caller's `vendor` select:
     `DISPLAY_ONLY_VENDOR_SELECT = { slug: true }` (spread inside the vendor select) and
     `DISPLAY_ONLY_PRODUCT_SELECT = { catalogSourceProduct: { select: { source } }, catalogSourceModel: { select: {
     sourceProduct: { select: { source } } } } }`.
   - `type DisplayOnlyInput` with **required** keys `vendor.slug`, `catalogSourceProduct`, `catalogSourceModel`
     (nullable values), so a query that forgot the select does not type-check.
   - `isDisplayOnly(p)`, `isPurchasable(p) = !isDisplayOnly(p)`, `assertPurchasable(p)` → 409
     `{ code: 'PRODUCT_DISPLAY_ONLY' }` (the call S8's cart/order code makes).
   Clients never re-derive: the API exposes `displayOnly: boolean` and web/mobile read it.
3. **API surface.** Required `displayOnly: boolean` on `ProductCardResponse`, `ProductBatchResponse` and
   `ProductDetailResponse`; set in `cardsByIds`, `editorBatch`, `detailOf`. OpenAPI + `@keyif/api-client`
   regenerated.
4. **Enforcement.**
   - `openThread`: the product branch loads the display-only selects and calls `assertPurchasable` → 409
     `PRODUCT_DISPLAY_ONLY`; vendor-only and design inquiries to a vendor whose slug is display-only → 409
     `VENDOR_DISPLAY_ONLY`. Both run before the editable `contactPrefs` check.
   - `withInquiryFlags` (`rooms/designs.service.ts:363`): `acceptsInquiries: false` for display-only vendors.
   - Product Q&A `askQuestion`: 409 `PRODUCT_DISPLAY_ONLY` (owner may reopen).
   - AI commerce `draft_inquiry`: a distinct `PRODUCT_DISPLAY_ONLY` error object (tools return errors, never throw).
     AI product tool mappers (`ai/chat/tools.ts`) add `displayOnly` so the model can say "not for sale".
   - SEO: `productOffers` returns `[]` for `displayOnly` too (no schema.org Offer); `priceText` shows the label.
5. **Brand names in titles.** Already handled at import (Amazon private-label tokens stripped, branded names
   rejected by the gate, raw title not stored). S5 adds **no** display-time regex (a no-op on current data and a
   guess otherwise). Follow-up for the owner: read-only scan of live titles for other brands; if any, extend
   `BRAND_TOKENS` with pinned public-name overrides in a separate task.
6. **Hide test listings and test vendors — stored data flags.**
   - Migration `20261208120000_s5_test_listing_flags`: `products.is_test_listing boolean NOT NULL DEFAULT false`,
     `vendor_profiles.is_test boolean NOT NULL DEFAULT false`; idempotent backfill
     `UPDATE products SET is_test_listing = true WHERE NOT is_test_listing AND name ~* '<pattern>'` with a
     `RAISE NOTICE` of the row count (precedent `20261028150000_catalog_mount_narrowing`). The pattern
     `\(\s*test\s+listing\s*\)` is pinned once in `@keyif/catalog-manifest` (`TEST_LISTING_PATTERN`,
     `isTestListingTitle`); a test asserts the migration SQL contains the same string. Never checked against live
     data (0 hits in the repo manifest) → the owner runs a read-only count on live before deploy. No vendor backfill.
     Live data is touched only at deploy → manual backup first (AGENTS.md). The column is not in the
     `products_content_touch` list, so no `content_version` bump.
   - `public-where.ts`: all three forms add `p.is_test_listing = false` / `v.is_test = false`. Inline copies get the
     same terms: `vendors-public.controller.ts:68` (map), `sharing.service.ts:139`,
     `style-vocabulary.service.ts:26,50` (vendor `EXISTS`) and editor batch `available` (`products.service.ts:425-431`).
     Config-line template `placeable` (`config-lines/template-visibility.ts`) is left alone: it serves platform template
     products, never imported or test listings, and widening its row type would touch the save path. Design save rules
     (`designs.service.ts:605,650`) and modular coverage stay as they are, so stored designs still save. Admin-only
     counts are out of scope. Admin/vendor panels keep seeing the rows (data flag, not deletion).
   - Importer: `INSERT_COLUMNS` unchanged. `bulk.ts` and `attach.ts` run `UPDATE products SET is_test_listing = true
     WHERE id = $1` after inserting a product whose `publicName` matches `isTestListingTitle`, so a re-import does
     not re-expose them.
   - `DEMO_VENDOR_SLUGS` (production-only code list) stays; `is_test` is the data flag for live test vendors.
7. **Web.** `ProductCard`/`ProductDetail` and the editor batch type gain required `displayOnly: boolean`. New
   `DisplayOnlyBadge` (`data-testid="display-only"`, `catalog.displayOnly` = "Gösterim ürünü · satışta değil" /
   "Display product · not for sale", hint `catalog.displayOnlyHint`). Card: the badge replaces the indicative badge.
   Product page: badge under the title; "Ask vendor" (desktop + mobile sticky bar) and the "vendor site" link hidden;
   the "ask the vendor for a quote" hint not shown. Editor `CostSheet` lines show the badge. `NewMessagePage` and the
   Q&A form show readable text for `PRODUCT_DISPLAY_ONLY` / `VENDOR_DISPLAY_ONLY`.
8. **Mobile.** `DisplayOnlyLabel` on card and product screen; `canInquire` takes `displayOnly` and returns false
   for it (caller `app/product/[slug].tsx` updated); vendor-site link hidden; locale keys TR/EN.
9. **Attribution.** Credits endpoints and page untouched; tests keep passing.
10. **Marketing note.** `docs/legal/abo-display-only.md` (licence, rule, never in marketing / landing / VSL / ads /
    promotional screenshots), linked from `docs/strategy/01-market-and-revenue-strategy.md`.

## Parts (each reviewed, checked and committed separately)

- **S5-a API**: display-only module + tests, DTO fields, mappers, messaging / Q&A / design / AI / SEO enforcement,
  OpenAPI and api-client regen.
- **S5-b hide flags**: pattern in catalog-manifest, migration, Prisma schema, public-where + inline copies,
  importer, tests.
- **S5-c web** and **S5-d mobile**: badge/label, card, product page/screen, inquiry and vendor-site hiding,
  CostSheet, error text, locales, tests, Playwright spec.
- **S5-e docs**: legal note + strategy link.

## Tests

- Unit: `display-only.spec.ts` (each arm, none, sibling under a non-ABO vendor, `assertPurchasable` code);
  public-where / slug-redirect specs for the new terms; `isTestListingTitle` and migration-pattern parity; web
  `ProductCard`/`ProductPage` tests (badge, no inquiry button); mobile `detail` / card tests.
- API e2e (against `keyif_s5_e2e`): list/detail expose `displayOnly`; a test listing and a test vendor's product are
  absent from list, search, detail (404), sitemap and map; `/inquiries` on a display-only product → 409
  `PRODUCT_DISPLAY_ONLY`; credits still served.
- Web e2e: product page of a display-only product shows the badge and no inquiry button.
- Lint, typecheck for api, web, mobile, worker, catalog-manifest.

## Out of scope / owner follow-ups

- Which live vendors are test vendors (set `vendor_profiles.is_test` at deploy, after backup).
- Read-only live count for the test-listing pattern before deploy; live title scan for non-Amazon brands.
- Q&A on display-only products is blocked here; reopen if wanted. Admin/vendor panel indicator for the flags.
- Licence decision itself (lawyer list).
