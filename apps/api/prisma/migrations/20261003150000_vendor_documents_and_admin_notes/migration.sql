-- Faz 2 (A02/A25/A27, V02). Additive only: three nullable columns, two new tables, no backfill.
-- Rollback: DROP TABLE "admin_notes"; DROP TABLE "vendor_documents"; DROP TYPE "VendorDocumentKind";
-- ALTER TABLE "vendor_profiles" DROP COLUMN "review_checklist", DROP COLUMN "documents_requested_at",
-- DROP COLUMN "documents_request_note";

CREATE TYPE "VendorDocumentKind" AS ENUM ('TAX_CERTIFICATE', 'SIGNATURE_CIRCULAR', 'AUTHORIZED_ID', 'OTHER');

ALTER TABLE "vendor_profiles" ADD COLUMN     "documents_request_note" TEXT,
ADD COLUMN     "documents_requested_at" TIMESTAMP(3),
ADD COLUMN     "review_checklist" JSONB;

CREATE TABLE "vendor_documents" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "kind" "VendorDocumentKind" NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content_type" TEXT NOT NULL,
    "uploaded_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_documents_pkey" PRIMARY KEY ("id"),
    -- The upload limits hold in the database too, not only in the handler (≤ 5 MB, PDF/JPEG/PNG by content).
    CONSTRAINT "vendor_documents_size_check" CHECK ("size" > 0 AND "size" <= 5242880),
    CONSTRAINT "vendor_documents_content_type_check" CHECK ("content_type" IN ('application/pdf', 'image/jpeg', 'image/png'))
);

CREATE TABLE "admin_notes" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admin_notes_body_check" CHECK (char_length("body") BETWEEN 1 AND 2000)
);

CREATE INDEX "vendor_documents_vendor_id_created_at_idx" ON "vendor_documents"("vendor_id", "created_at");
CREATE UNIQUE INDEX "vendor_documents_key_key" ON "vendor_documents"("key");

CREATE INDEX "admin_notes_target_type_target_id_created_at_idx" ON "admin_notes"("target_type", "target_id", "created_at");

ALTER TABLE "vendor_documents" ADD CONSTRAINT "vendor_documents_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
