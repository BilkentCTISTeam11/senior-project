-- Manual rollback of 20261225090000_oc42_repeated_set_members (OC-42). NOT a Prisma migration: it is never applied automatically.
-- Run it after the previous API build is back and after a manual backup. It refuses while a set still repeats a product. The sets that
-- need attention first (repeats block this file; a set of 21 to 40 pieces does not, but the previous API refuses to save its list):
--   SELECT p.id, p.name, v.company_name, count(*) AS pieces, count(*) - count(DISTINCT b.member_product_id) AS repeats
--     FROM bundle_members b JOIN products p ON p.id = b.bundle_product_id JOIN vendor_profiles v ON v.id = p.vendor_id
--    GROUP BY p.id, p.name, v.company_name
--   HAVING count(*) > 20 OR count(*) > count(DISTINCT b.member_product_id);
-- Warning: once the previous web build is back, its vendor form silently drops the repeats of a set when the vendor saves it.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "bundle_members" GROUP BY "bundle_product_id", "member_product_id" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'oc42 rollback: a set holds the same product more than once; remove the repeats first';
  END IF;
END $$;
CREATE UNIQUE INDEX "bundle_members_bundle_product_id_member_product_id_key" ON "bundle_members"("bundle_product_id", "member_product_id");
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261225090000_oc42_repeated_set_members';
COMMIT;
