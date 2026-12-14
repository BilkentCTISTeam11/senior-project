-- OC-10a part 2a (docs/tasks/capture/OC-10a-photo-model-job.md D2, D3; review findings B1, B2, M7). Additive: one enum, two
-- columns, four CHECKs and one partial unique index on capture_evidence. Every existing row becomes SCAN_FRAMES with no slots.
--
-- A PRODUCT_PHOTOS set is evidence without a scan: its asset_id is always NULL, it carries one photo slot per frame, and it
-- records a consent text version of at least 2 (version 1 does not cover building a model from photos). What "due" and "live"
-- mean for it is in the API (src/capture-evidence/evidence-sql.ts): a missing asset makes only a SCAN_FRAMES row due.
-- Reviewed rollback: prisma/rollbacks/20261114200000_capture_evidence_purpose.sql (refuses while a product set is unpurged).
SET LOCAL lock_timeout = '10s';

-- CreateEnum
CREATE TYPE "CaptureEvidencePurpose" AS ENUM ('SCAN_FRAMES', 'PRODUCT_PHOTOS');

-- AlterTable (constant defaults: no table rewrite)
ALTER TABLE "capture_evidence"
    ADD COLUMN "purpose" "CaptureEvidencePurpose" NOT NULL DEFAULT 'SCAN_FRAMES',
    ADD COLUMN "slots" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "capture_evidence"
    -- Scan frames have no slots; a product set has exactly one per frame (create and append write both in one statement).
    ADD CONSTRAINT "capture_evidence_slots_check" CHECK (
        CASE WHEN jsonb_typeof("slots") <> 'array' THEN false
             WHEN "purpose" = 'SCAN_FRAMES' THEN "slots" = '[]'::jsonb
             ELSE jsonb_array_length("slots") = "frame_count" END),
    -- A product set never belongs to an asset. The other direction cannot be a CHECK: asset_id is ON DELETE SET NULL, and a
    -- scan set whose asset is deleted must be allowed to lose it (that is what makes it due for the sweep).
    ADD CONSTRAINT "capture_evidence_product_photos_asset_check" CHECK ("purpose" = 'SCAN_FRAMES' OR "asset_id" IS NULL),
    -- Review B2: a product set is only ever stored under a consent text that covers it.
    ADD CONSTRAINT "capture_evidence_product_photos_consent_check" CHECK ("purpose" = 'SCAN_FRAMES' OR "consent_version" >= 2);

-- One live product set per product. "Live" depends on now() and cannot be an index predicate, so the index covers the sets
-- that still run to their full term: every early end (replacement, withdrawal, approval, a withdrawn consent, an admin)
-- moves expires_at below created_at + 30 days, and the create statement moves every earlier set of the product there before
-- it inserts (also one whose 30 days lapsed but which the sweep has not purged yet). timestamp + interval is immutable.
CREATE UNIQUE INDEX "capture_evidence_product_photos_key" ON "capture_evidence"("product_id")
    WHERE "purpose" = 'PRODUCT_PHOTOS' AND "purged_at" IS NULL AND "expires_at" = "created_at" + interval '30 days';
