-- Reviewed manual rollback of 20261222120000_vendor_credit_grants (OC-36). NOT a Prisma migration: it is never applied
-- automatically. Run it in ONE psql session, after a manual backup, on the target the owner named.
--
-- NOT NEEDED to roll the application back: the build before OC-36 runs on the migrated tables (it reads neither the new
-- columns nor the new kinds by name), but it never refunds a round charged by OC-36: finish the rounds first, or give the
-- credits back by hand (OC-36, runbook step 9). Use this file only when the columns themselves must go.
--
-- It refuses while a row of a new kind exists, because dropping such rows would change balances and lose who gave what.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM vendor_scan_grants WHERE kind = 'admin')
     OR EXISTS (SELECT 1 FROM vendor_scan_spends WHERE kind LIKE 'photo_model_%' OR kind = 'admin_takeback') THEN
    RAISE EXCEPTION 'refused: vendor_scan_grants or vendor_scan_spends hold OC-36 rows';
  END IF;
END $$;

DROP INDEX "vendor_scan_grants_vendor_id_operation_key_key";
ALTER TABLE "vendor_scan_spends" DROP CONSTRAINT "vendor_scan_spends_takeback_check";
ALTER TABLE "vendor_scan_spends" DROP CONSTRAINT "vendor_scan_spends_kind_check";
ALTER TABLE "vendor_scan_spends" ADD CONSTRAINT "vendor_scan_spends_kind_check" CHECK ("kind" IN ('product_scan', 'image_to_3d'));
ALTER TABLE "vendor_scan_grants" DROP CONSTRAINT "vendor_scan_grants_admin_check";
ALTER TABLE "vendor_scan_grants" DROP CONSTRAINT "vendor_scan_grants_kind_check";
ALTER TABLE "vendor_scan_grants" ADD CONSTRAINT "vendor_scan_grants_kind_check" CHECK ("kind" IN ('plan', 'refund'));
ALTER TABLE "vendor_scan_spends" DROP COLUMN "note", DROP COLUMN "actor_id";
ALTER TABLE "vendor_scan_grants" DROP COLUMN "operation_key", DROP COLUMN "note", DROP COLUMN "actor_id";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261222120000_vendor_credit_grants';

COMMIT;
