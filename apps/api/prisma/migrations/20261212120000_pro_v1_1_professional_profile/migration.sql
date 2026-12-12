-- PRO-V1-1 (docs/tasks/pro/PRO-V1-1-professional-profile.md): Pro tools flag on plans and the optional, admin-reviewed
-- professional profile. Expand only: a new column with a default and two new tables, so the previous API image keeps
-- working. No Role is added (docs/strategy/02 §3).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- CreateEnum
CREATE TYPE "ProfessionalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED');
CREATE TYPE "ProfessionalTitle" AS ENUM ('INTERIOR_ARCHITECT', 'INTERIOR_DESIGNER', 'ARCHITECT', 'OTHER');

-- AlterTable
ALTER TABLE "plan_definitions" ADD COLUMN "pro_tools" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "professional_profiles" (
    "user_id" TEXT NOT NULL,
    "title" "ProfessionalTitle" NOT NULL,
    "office_name" TEXT,
    "city" TEXT,
    "registration_no" TEXT,
    "website_url" TEXT,
    "status" "ProfessionalStatus" NOT NULL DEFAULT 'PENDING',
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decision_reason" TEXT,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "professional_profiles_pkey" PRIMARY KEY ("user_id"),
    -- The DTO limits, held by the database too (KVKK minimum: short free text only).
    CONSTRAINT "professional_profiles_office_name_check" CHECK (char_length("office_name") <= 120),
    CONSTRAINT "professional_profiles_city_check" CHECK (char_length("city") <= 80),
    CONSTRAINT "professional_profiles_registration_no_check" CHECK (char_length("registration_no") <= 40),
    CONSTRAINT "professional_profiles_website_url_check" CHECK (char_length("website_url") <= 300),
    CONSTRAINT "professional_profiles_decision_reason_check" CHECK (char_length("decision_reason") <= 500),
    -- A decided application names when it was decided.
    CONSTRAINT "professional_profiles_decided_check" CHECK ("status" = 'PENDING' OR "decided_at" IS NOT NULL)
);

-- CreateTable
CREATE TABLE "professional_documents" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content_type" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "professional_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "professional_profiles_status_submitted_at_idx" ON "professional_profiles"("status", "submitted_at");
-- The users FK is ON DELETE SET NULL: without this index deleting an admin scans the table.
CREATE INDEX "professional_profiles_decided_by_id_idx" ON "professional_profiles"("decided_by_id");
CREATE UNIQUE INDEX "professional_documents_key_key" ON "professional_documents"("key");
CREATE INDEX "professional_documents_user_id_created_at_idx" ON "professional_documents"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "professional_profiles" ADD CONSTRAINT "professional_profiles_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "professional_documents" ADD CONSTRAINT "professional_documents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "professional_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data: production bootstrap is create-only, so existing plan rows get the flag here. Same codes as USER_PLANS[*].proTools
-- in apps/api/src/billing/catalogue.ts (catalogue.spec.ts checks the list below against the code).
-- pro_tools_codes:begin
UPDATE "plan_definitions" SET "pro_tools" = true
 WHERE "audience" = 'END_USER'
   AND "code" IN ('user_pro_monthly', 'user_pro_annual', 'user_studio_monthly', 'user_studio_annual');
-- pro_tools_codes:end
