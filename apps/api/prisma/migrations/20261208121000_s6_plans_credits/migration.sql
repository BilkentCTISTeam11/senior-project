-- S6-1 (docs/tasks/plans/S6-00-plans-credits.md §4.2, §6): plans and credits from the owner's revenue model.
-- Expand only: new columns and tables; no column is dropped or retyped, so the previous API image keeps working
-- (the contract migration is S6-7). Production bootstrap is create-only, so this migration writes the new plan values
-- itself. Every value equals `planDefinitions()` in apps/api/src/bootstrap/plans.ts (built from
-- apps/api/src/billing/catalogue.ts); apps/api/src/billing/catalogue.spec.ts parses the two VALUES lists below and
-- compares them with the code.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- ── Schema ────────────────────────────────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "CreditOperationStatus" AS ENUM ('SPENT', 'REFUNDED');
CREATE TYPE "CreditBucket" AS ENUM ('PLAN', 'PROMO', 'ADDON');
CREATE TYPE "CreditLedgerKind" AS ENUM ('GRANT', 'SPEND', 'REFUND', 'ADJUST');

-- AlterTable
ALTER TABLE "plan_definitions"
  ADD COLUMN "price_usd_cents" INTEGER,
  ADD COLUMN "monthly_credits" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "modes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "placement_total_quota" INTEGER,
  ADD COLUMN "scan_credits_monthly" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ai_proposal_receipts"
  ADD COLUMN "credits" INTEGER,
  ADD COLUMN "ai_mode" TEXT,
  ADD COLUMN "operation_id" TEXT;

-- CreateTable: one header per charge, inserted first; the unique key makes a retry a no-op.
CREATE TABLE "credit_operations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "operation_key" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "cost" INTEGER NOT NULL,
    "status" "CreditOperationStatus" NOT NULL DEFAULT 'SPENT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_operations_pkey" PRIMARY KEY ("id"),
    -- CREDIT_JOBS and AI_MODES of billing/catalogue.ts.
    CONSTRAINT "credit_operations_job_check" CHECK ("job" IN ('room_design', 'product_suggestion', 'chat_message', 'realistic_image')),
    CONSTRAINT "credit_operations_mode_check" CHECK ("mode" IN ('fast', 'auto', 'balanced', 'strong')),
    CONSTRAINT "credit_operations_cost_check" CHECK ("cost" >= 0),
    CONSTRAINT "credit_operations_key_check" CHECK (char_length("operation_key") BETWEEN 1 AND 200)
);

-- CreateTable: credit movements per bucket; balances are sums (no cached balance).
CREATE TABLE "credit_ledger" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "operation_id" TEXT,
    "bucket" "CreditBucket" NOT NULL,
    "delta" INTEGER NOT NULL,
    "kind" "CreditLedgerKind" NOT NULL,
    "period_start" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_ledger_pkey" PRIMARY KEY ("id"),
    -- Every row moves credits; the sign follows the kind (ADJUST may go either way).
    CONSTRAINT "credit_ledger_delta_check" CHECK ("delta" <> 0),
    CONSTRAINT "credit_ledger_sign_check" CHECK (
      ("kind" = 'SPEND' AND "delta" < 0) OR ("kind" IN ('GRANT', 'REFUND') AND "delta" > 0) OR "kind" = 'ADJUST'
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "credit_operations_user_id_operation_key_key" ON "credit_operations"("user_id", "operation_key");
CREATE INDEX "credit_ledger_user_id_created_at_idx" ON "credit_ledger"("user_id", "created_at");
-- Balances sum a bucket per period (the period_start of the original spend, so a refund lands in its spend's month).
CREATE INDEX "credit_ledger_user_id_bucket_period_start_idx" ON "credit_ledger"("user_id", "bucket", "period_start");
CREATE INDEX "credit_ledger_operation_id_idx" ON "credit_ledger"("operation_id");

-- AddForeignKey
ALTER TABLE "credit_operations" ADD CONSTRAINT "credit_operations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- RESTRICT: an operation with ledger rows is never deleted on its own (a user delete cascades to both tables).
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "credit_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_proposal_receipts" ADD CONSTRAINT "ai_proposal_receipts_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "credit_operations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── Data (owner Q1 = A, 2026-12-08: rename Premium to Plus in place) ──────────────────────────────────────────────

-- Premium becomes Plus: same rows, so existing subscriptions follow without moving. A database holding both a Premium
-- and a Plus row of the same period is ambiguous (whose subscribers go where?): the migration stops for a human.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'user_premium_monthly')
     AND EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'user_plus_monthly') THEN
    RAISE EXCEPTION 'S6: both user_premium_monthly and user_plus_monthly exist; resolve by hand before migrating';
  END IF;
  IF EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'user_premium_annual')
     AND EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'user_plus_annual') THEN
    RAISE EXCEPTION 'S6: both user_premium_annual and user_plus_annual exist; resolve by hand before migrating';
  END IF;
END $$;
UPDATE "plan_definitions" SET "code" = 'user_plus_monthly'
 WHERE "code" = 'user_premium_monthly' AND "audience" = 'END_USER';
UPDATE "plan_definitions" SET "code" = 'user_plus_annual'
 WHERE "code" = 'user_premium_annual' AND "audience" = 'END_USER';

-- The END_USER catalogue. chat_monthly_credits = monthly_credits × 10 and ai_allowance = monthly_credits are the S6-1
-- interim values of the legacy columns that unchanged code still reads (S6-2 stops reading them).
CREATE TEMPORARY TABLE "s6_user_plans" (
  "code" TEXT, "name" TEXT, "period" TEXT, "price" DECIMAL(12, 2), "price_usd_cents" INTEGER,
  "monthly_credits" INTEGER, "modes" TEXT[], "room_quota" INTEGER, "building_quota" INTEGER, "design_quota" INTEGER,
  "placement_quota" INTEGER, "placement_total_quota" INTEGER, "ai_allowance" INTEGER, "ai_daily_attempts" INTEGER,
  "ai_monthly_cost_cap_cents" INTEGER, "chat_tiers" TEXT[], "chat_monthly_credits" INTEGER,
  "chat_daily_messages" INTEGER, "is_default" BOOLEAN, "sort_order" INTEGER
);
-- s6_user_plans:begin
INSERT INTO "s6_user_plans" VALUES
('user_free', 'Ücretsiz', 'NONE', 0, NULL, 20, '{fast,auto}', 3, 0, 3, 10, 30, 20, 10, 50, '{fast,balanced}', 200, 30, true, 0),
('user_plus_monthly', 'Plus (Aylık)', 'MONTHLY', 499, 999, 200, '{fast,auto,balanced,strong}', 20, 20, 20, 50, 1000, 200, 30, 300, '{fast,balanced,strong}', 2000, 200, false, 1),
('user_plus_annual', 'Plus (Yıllık)', 'ANNUAL', 4990, 9900, 200, '{fast,auto,balanced,strong}', 20, 20, 20, 50, 1000, 200, 30, 300, '{fast,balanced,strong}', 2000, 200, false, 2),
('user_pro_monthly', 'Pro (Aylık)', 'MONTHLY', 999, 1999, 400, '{fast,auto,balanced,strong}', 60, 60, 60, 100, 6000, 400, 60, 600, '{fast,balanced,strong}', 4000, 400, false, 3),
('user_pro_annual', 'Pro (Yıllık)', 'ANNUAL', 9990, 19900, 400, '{fast,auto,balanced,strong}', 60, 60, 60, 100, 6000, 400, 60, 600, '{fast,balanced,strong}', 4000, 400, false, 4),
('user_studio_monthly', 'Studio (Aylık)', 'MONTHLY', 2499, 4900, 1500, '{fast,auto,balanced,strong}', 200, 200, 200, 200, 40000, 1500, 200, 1470, '{fast,balanced,strong}', 15000, 1000, false, 5),
('user_studio_annual', 'Studio (Yıllık)', 'ANNUAL', 24990, 49000, 1500, '{fast,auto,balanced,strong}', 200, 200, 200, 200, 40000, 1500, 200, 1470, '{fast,balanced,strong}', 15000, 1000, false, 6);
-- s6_user_plans:end

-- Existing rows (user_free and the renamed Plus rows) take the new values, admin edits included (owner's model).
-- is_default / is_public stay as they are.
UPDATE "plan_definitions" p SET
  "name" = v."name", "period" = v."period"::"PlanPeriod", "price" = v."price", "price_usd_cents" = v."price_usd_cents",
  "monthly_credits" = v."monthly_credits", "modes" = v."modes", "room_quota" = v."room_quota",
  "building_quota" = v."building_quota", "design_quota" = v."design_quota", "placement_quota" = v."placement_quota",
  "placement_total_quota" = v."placement_total_quota", "capture_enabled" = true, "ai_enabled" = true,
  "ai_allowance" = v."ai_allowance", "ai_daily_attempts" = v."ai_daily_attempts",
  "ai_monthly_cost_cap_cents" = v."ai_monthly_cost_cap_cents", "chat_enabled" = true, "chat_tiers" = v."chat_tiers",
  "chat_monthly_credits" = v."chat_monthly_credits", "chat_daily_messages" = v."chat_daily_messages",
  "sort_order" = v."sort_order"
FROM "s6_user_plans" v
WHERE p."code" = v."code" AND p."audience" = 'END_USER';

-- New rows (Pro, Studio) on a database the bootstrap has already filled; a fresh database gets them from the
-- bootstrap instead (same guard as 20261201180000_vendor_application_plan).
INSERT INTO "plan_definitions" (
  "id", "audience", "code", "name", "period", "price", "currency", "price_usd_cents", "monthly_credits", "modes",
  "room_quota", "building_quota", "design_quota", "placement_quota", "placement_total_quota", "capture_enabled",
  "ai_enabled", "ai_allowance", "ai_daily_attempts", "ai_monthly_cost_cap_cents", "chat_enabled", "chat_tiers",
  "chat_monthly_credits", "chat_daily_messages", "is_default", "is_public", "sort_order"
)
SELECT gen_random_uuid()::text, 'END_USER', v."code", v."name", v."period"::"PlanPeriod", v."price", 'TRY',
       v."price_usd_cents", v."monthly_credits", v."modes", v."room_quota", v."building_quota", v."design_quota",
       v."placement_quota", v."placement_total_quota", true, true, v."ai_allowance", v."ai_daily_attempts",
       v."ai_monthly_cost_cap_cents", true, v."chat_tiers", v."chat_monthly_credits", v."chat_daily_messages",
       v."is_default", true, v."sort_order"
  FROM "s6_user_plans" v
 WHERE EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'user_free')
ON CONFLICT ("code") DO NOTHING;

-- Admin-created END_USER plans: the free plan's credits and modes until the owner sets them in the plan screen.
UPDATE "plan_definitions" SET "monthly_credits" = 20, "modes" = ARRAY['fast', 'auto']
 WHERE "audience" = 'END_USER'
   AND "code" NOT IN (SELECT "code" FROM "s6_user_plans");

-- The paid VENDOR catalogue (vendor_application and vendor_free are unchanged). Vendor TL prices are not decided: 0
-- until the owner sets them; vendor screens show USD. Vendor chat fields are not touched.
CREATE TEMPORARY TABLE "s6_vendor_plans" (
  "code" TEXT, "name" TEXT, "period" TEXT, "price" DECIMAL(12, 2), "price_usd_cents" INTEGER,
  "listing_quota" INTEGER, "scan_credits_monthly" INTEGER, "model_quota" INTEGER, "ai_allowance" INTEGER,
  "visual_search_quota" INTEGER, "sort_order" INTEGER
);
-- s6_vendor_plans:begin
INSERT INTO "s6_vendor_plans" VALUES
('vendor_pro_monthly', 'Satıcı Pro (Aylık)', 'MONTHLY', 0, 4900, 200, 200, 5, 30, 500, 1),
('vendor_pro_annual', 'Satıcı Pro (Yıllık)', 'ANNUAL', 0, 49000, 200, 200, 5, 30, 500, 2),
('vendor_business_monthly', 'Satıcı Business (Aylık)', 'MONTHLY', 0, 14900, 1000, 700, 5, 30, 500, 3),
('vendor_business_annual', 'Satıcı Business (Yıllık)', 'ANNUAL', 0, 149000, 1000, 700, 5, 30, 500, 4);
-- s6_vendor_plans:end

UPDATE "plan_definitions" p SET
  "name" = v."name", "period" = v."period"::"PlanPeriod", "price" = v."price", "price_usd_cents" = v."price_usd_cents",
  "listing_quota" = v."listing_quota", "scan_credits_monthly" = v."scan_credits_monthly",
  "model_quota" = v."model_quota", "ai_enabled" = true, "ai_allowance" = v."ai_allowance",
  "visual_search_quota" = v."visual_search_quota", "sort_order" = v."sort_order"
FROM "s6_vendor_plans" v
WHERE p."code" = v."code" AND p."audience" = 'VENDOR';

INSERT INTO "plan_definitions" (
  "id", "audience", "code", "name", "period", "price", "currency", "price_usd_cents", "listing_quota",
  "scan_credits_monthly", "model_quota", "ai_enabled", "ai_allowance", "visual_search_quota", "is_default",
  "is_public", "sort_order"
)
SELECT gen_random_uuid()::text, 'VENDOR', v."code", v."name", v."period"::"PlanPeriod", v."price", 'TRY',
       v."price_usd_cents", v."listing_quota", v."scan_credits_monthly", v."model_quota", true, v."ai_allowance",
       v."visual_search_quota", false, true, v."sort_order"
  FROM "s6_vendor_plans" v
 WHERE EXISTS (SELECT 1 FROM "plan_definitions" WHERE "code" = 'vendor_free')
ON CONFLICT ("code") DO NOTHING;

DROP TABLE IF EXISTS "s6_user_plans";
DROP TABLE IF EXISTS "s6_vendor_plans";
