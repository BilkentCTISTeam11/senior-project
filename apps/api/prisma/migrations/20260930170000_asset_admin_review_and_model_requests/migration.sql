-- AlterEnum
ALTER TYPE "AssetStatus" ADD VALUE 'ADMIN_REVIEW' AFTER 'VALIDATING';

-- CreateEnum
CREATE TYPE "ModelRequestStatus" AS ENUM ('SUBMITTED', 'IN_PROGRESS', 'DELIVERED', 'REJECTED');

-- AlterTable
ALTER TABLE "assets_3d" ADD COLUMN "reviewed_at" TIMESTAMP(3),
ADD COLUMN "reviewed_by_id" TEXT;

-- AlterTable
ALTER TABLE "plan_definitions" ADD COLUMN "model_quota" INTEGER;

-- Tier 1 model requests per plan (V31 / V27); other plans stay unlimited until configured.
UPDATE "plan_definitions" SET "model_quota" = 1 WHERE "code" = 'vendor_free';
UPDATE "plan_definitions" SET "model_quota" = 5 WHERE "code" IN ('vendor_pro_monthly', 'vendor_pro_annual');

-- CreateTable
CREATE TABLE "model_requests" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "status" "ModelRequestStatus" NOT NULL DEFAULT 'SUBMITTED',
    "note" TEXT NOT NULL DEFAULT '',
    "photos" JSONB NOT NULL,
    "admin_note" TEXT,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "model_requests_vendor_id_created_at_idx" ON "model_requests"("vendor_id", "created_at");

-- CreateIndex
CREATE INDEX "model_requests_product_id_status_idx" ON "model_requests"("product_id", "status");

-- AddForeignKey
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
