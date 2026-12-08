-- S5 (docs/tasks/catalog/S5-display-only-abo.md §6): data flags that hide test listings and test vendors from every public
-- surface (catalogue, search, map, sitemap) without deleting anything. Both columns are metadata-only additions.
-- INVERSE: ALTER TABLE "products" DROP COLUMN "is_test_listing"; ALTER TABLE "vendor_profiles" DROP COLUMN "is_test";
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
ALTER TABLE "products" ADD COLUMN "is_test_listing" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "vendor_profiles" ADD COLUMN "is_test" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: a product whose title says "(test listing)". The pattern is pinned to `TEST_LISTING_PATTERN` in
-- packages/catalog-manifest/src/display-only.ts (a test asserts this exact string). Idempotent; `is_test_listing` is not in
-- the products_content_touch column list, so content_version does not move. No vendor is flagged here: which vendors are
-- test vendors is the owner's call.
DO $$
DECLARE
  flagged integer;
BEGIN
  UPDATE "products" SET "is_test_listing" = true
  WHERE NOT "is_test_listing" AND "name" ~* '\(\s*test\s+listing\s*\)';
  GET DIAGNOSTICS flagged = ROW_COUNT;
  RAISE NOTICE 's5_test_listing_flags: % product(s) flagged as test listings', flagged;
END $$;
