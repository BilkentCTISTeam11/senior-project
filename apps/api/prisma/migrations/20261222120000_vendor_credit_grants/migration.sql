-- OC-36: photo-model rounds are paid with vendor scan credits, and an admin gives credits to a vendor whatever its plan.
-- Expand only: five nullable columns, one unique index, two CHECKs widened and two added. No row is changed.
--
-- vendor_scan_grants.kind 'admin': credits an admin gave. They do not expire (expires_at 9999-12-31), so they are spent after
-- the plan's monthly credits (oldest expiry first) and a refund returns to them.
-- vendor_scan_spends.kind 'photo_model_*': the rounds of a photo model; 'admin_takeback': unspent admin credits taken back, an
-- ordinary entry whose allocations point only at 'admin' grants.
-- actor_id has no foreign key on purpose: the record stays when an admin account is deleted.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "vendor_scan_grants"
  ADD COLUMN "actor_id" TEXT,
  ADD COLUMN "note" TEXT,
  ADD COLUMN "operation_key" TEXT;
ALTER TABLE "vendor_scan_spends"
  ADD COLUMN "actor_id" TEXT,
  ADD COLUMN "note" TEXT;

ALTER TABLE "vendor_scan_grants" DROP CONSTRAINT "vendor_scan_grants_kind_check";
ALTER TABLE "vendor_scan_grants" ADD CONSTRAINT "vendor_scan_grants_kind_check" CHECK ("kind" IN ('plan', 'refund', 'admin'));
ALTER TABLE "vendor_scan_grants" ADD CONSTRAINT "vendor_scan_grants_admin_check"
  CHECK ("kind" <> 'admin' OR ("actor_id" IS NOT NULL AND "note" IS NOT NULL AND "operation_key" IS NOT NULL AND char_length("operation_key") BETWEEN 1 AND 200));

ALTER TABLE "vendor_scan_spends" DROP CONSTRAINT "vendor_scan_spends_kind_check";
-- VENDOR_SCAN_KINDS and SCAN_TAKEBACK of billing.
ALTER TABLE "vendor_scan_spends" ADD CONSTRAINT "vendor_scan_spends_kind_check"
  CHECK ("kind" IN ('product_scan', 'image_to_3d', 'photo_model_fast', 'photo_model_detailed', 'photo_model_revision', 'admin_takeback'));
ALTER TABLE "vendor_scan_spends" ADD CONSTRAINT "vendor_scan_spends_takeback_check"
  CHECK ("kind" <> 'admin_takeback' OR ("actor_id" IS NOT NULL AND "note" IS NOT NULL));

-- A double click grants once. Plan and refund grants have no key (NULLs do not collide).
CREATE UNIQUE INDEX "vendor_scan_grants_vendor_id_operation_key_key" ON "vendor_scan_grants"("vendor_id", "operation_key");
