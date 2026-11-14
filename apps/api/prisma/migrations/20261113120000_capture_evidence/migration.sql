-- OC-05 capture evidence (docs/tasks/capture/OC-05-capture-evidence.md §2-§3). Additive: one consent type, one table.
-- The objects of a row live in the private evidence bucket under keys derived from its id (evidence/<id>/00.jpg … 11.jpg);
-- no key is stored. The sweep (API) deletes the objects of due rows and then sets purged_at and empties frames.
-- Reviewed rollback: prisma/rollbacks/20261113120000_capture_evidence.sql (refuses while unpurged rows exist).
SET LOCAL lock_timeout = '10s';

-- AlterEnum (the new value is not used in this transaction)
ALTER TYPE "ConsentType" ADD VALUE IF NOT EXISTS 'OBJECT_CAPTURE';

-- CreateTable
CREATE TABLE "capture_evidence" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT,
    "product_id" TEXT,
    "asset_id" TEXT,
    "uploaded_by_id" TEXT,
    "frame_count" INTEGER NOT NULL,
    "frames" JSONB NOT NULL DEFAULT '[]',
    "consent_version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "purge_lease_until" TIMESTAMP(3),
    "purge_attempt_at" TIMESTAMP(3),
    "purged_at" TIMESTAMP(3),

    CONSTRAINT "capture_evidence_pkey" PRIMARY KEY ("id"),
    -- 1-12 frames; the keys 00 … 11 are the only ones the API ever writes or deletes.
    CONSTRAINT "capture_evidence_frame_count_check" CHECK ("frame_count" BETWEEN 1 AND 12),
    CONSTRAINT "capture_evidence_consent_version_check" CHECK ("consent_version" >= 1),
    CONSTRAINT "capture_evidence_frames_array_check" CHECK (jsonb_typeof("frames") = 'array'),
    -- 30 days from upload at the latest; approval, replacement and withdrawal only ever move it earlier.
    CONSTRAINT "capture_evidence_expiry_check" CHECK ("expires_at" <= "created_at" + interval '30 days'),
    -- A purged row keeps no frame list.
    CONSTRAINT "capture_evidence_purged_frames_check" CHECK ("purged_at" IS NULL OR "frames" = '[]'::jsonb)
);

-- CreateIndex
CREATE INDEX "capture_evidence_asset_id_idx" ON "capture_evidence"("asset_id");

-- Partial indexes (raw SQL, kept out of schema.prisma): the sweep's due scan and the per-product live-set limit.
CREATE INDEX "capture_evidence_due_idx" ON "capture_evidence"("expires_at") WHERE "purged_at" IS NULL;
CREATE INDEX "capture_evidence_live_product_idx" ON "capture_evidence"("product_id") WHERE "purged_at" IS NULL;

-- AddForeignKey
ALTER TABLE "capture_evidence" ADD CONSTRAINT "capture_evidence_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_evidence" ADD CONSTRAINT "capture_evidence_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_evidence" ADD CONSTRAINT "capture_evidence_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets_3d"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_evidence" ADD CONSTRAINT "capture_evidence_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
