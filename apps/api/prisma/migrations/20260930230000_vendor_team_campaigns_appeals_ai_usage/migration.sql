-- CreateEnum
CREATE TYPE "VendorInviteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "CampaignType" AS ENUM ('COLLECTION', 'STORE_PROMO', 'EDITORS_PICK');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'SCHEDULED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AppealStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'IN_REVIEW', 'ACCEPTED', 'REJECTED');

-- AlterTable
ALTER TABLE "plan_definitions" ADD COLUMN     "visual_search_quota" INTEGER;

-- AlterTable
ALTER TABLE "vendor_members" ADD COLUMN     "job_title" TEXT,
ADD COLUMN     "notification_prefs" JSONB;

-- CreateTable
CREATE TABLE "vendor_invites" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "job_title" TEXT,
    "token_hash" TEXT NOT NULL,
    "status" "VendorInviteStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "invited_by_id" TEXT NOT NULL,
    "accepted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "CampaignType" NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "admin_note" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_products" (
    "campaign_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,

    CONSTRAINT "campaign_products_pkey" PRIMARY KEY ("campaign_id","product_id")
);

-- CreateTable
CREATE TABLE "vendor_appeals" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "status" "AppealStatus" NOT NULL DEFAULT 'DRAFT',
    "message" TEXT NOT NULL DEFAULT '',
    "documents" JSONB NOT NULL DEFAULT '[]',
    "submitted_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_appeals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_ai_usage" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "product_id" TEXT,
    "kind" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_ai_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vendor_invites_token_hash_key" ON "vendor_invites"("token_hash");

-- CreateIndex
CREATE INDEX "vendor_invites_vendor_id_status_idx" ON "vendor_invites"("vendor_id", "status");

-- CreateIndex
CREATE INDEX "vendor_invites_email_idx" ON "vendor_invites"("email");

-- CreateIndex
CREATE INDEX "campaigns_vendor_id_status_idx" ON "campaigns"("vendor_id", "status");

-- CreateIndex
CREATE INDEX "campaign_products_product_id_idx" ON "campaign_products"("product_id");

-- CreateIndex
CREATE INDEX "vendor_appeals_vendor_id_status_idx" ON "vendor_appeals"("vendor_id", "status");

-- CreateIndex
CREATE INDEX "vendor_appeals_status_submitted_at_idx" ON "vendor_appeals"("status", "submitted_at");

-- CreateIndex
CREATE INDEX "vendor_ai_usage_vendor_id_created_at_idx" ON "vendor_ai_usage"("vendor_id", "created_at");

-- AddForeignKey
ALTER TABLE "vendor_invites" ADD CONSTRAINT "vendor_invites_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_products" ADD CONSTRAINT "campaign_products_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_products" ADD CONSTRAINT "campaign_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_appeals" ADD CONSTRAINT "vendor_appeals_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_ai_usage" ADD CONSTRAINT "vendor_ai_usage_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Vendor plan allowances shown on V27 (AI descriptions per month, visual searches per month).
UPDATE "plan_definitions" SET "ai_enabled" = true, "ai_allowance" = 10, "visual_search_quota" = 100 WHERE "code" = 'vendor_free';
UPDATE "plan_definitions" SET "ai_enabled" = true, "ai_allowance" = 30, "visual_search_quota" = 500 WHERE "code" IN ('vendor_pro_monthly', 'vendor_pro_annual');
