-- Owner decisions 2026-11-02 (AI-12 F5). aiAllowance is per UTC month for every END_USER plan.
ALTER TABLE "plan_definitions" ADD COLUMN "ai_daily_attempts" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "plan_definitions" ADD COLUMN "ai_monthly_cost_cap_cents" INTEGER NOT NULL DEFAULT 50;
UPDATE "plan_definitions" SET "ai_allowance" = 10, "ai_daily_attempts" = 10, "ai_monthly_cost_cap_cents" = 50
  WHERE "code" = 'user_free' AND "audience" = 'END_USER';
UPDATE "plan_definitions" SET "ai_allowance" = 300, "ai_daily_attempts" = 30, "ai_monthly_cost_cap_cents" = 200
  WHERE "code" IN ('user_premium_monthly', 'user_premium_annual') AND "audience" = 'END_USER';
-- Recompute (allowance - this month's receipts) on next read. This reset touches only the three seeded plans (m15);
-- subscriptions on other (custom, admin-created) END_USER plans also recompute on their first read under the new code,
-- because every END_USER plan now refills per UTC month, and those plans get the column defaults (10 attempts, 50 cents).
UPDATE "user_subscriptions" s SET "ai_allowance_period_start" = NULL
  FROM "plan_definitions" p
  WHERE s."plan_id" = p."id" AND s."status" = 'ACTIVE' AND p."audience" = 'END_USER'
    AND p."code" IN ('user_free', 'user_premium_monthly', 'user_premium_annual');
