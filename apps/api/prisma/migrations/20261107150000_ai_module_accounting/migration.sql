-- AI-01: provider usage and atomic proposal receipts. SQL only; apply separately after review.
ALTER TABLE "user_subscriptions" ADD COLUMN "ai_allowance_period_start" TIMESTAMP(3);

CREATE TABLE "ai_calls" (
  "id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "user_id" TEXT,
  "vendor_id" TEXT,
  "feature" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "input_tokens" INTEGER,
  "output_tokens" INTEGER,
  "cache_read_tokens" INTEGER,
  "cache_write_tokens" INTEGER,
  "cost_micro_usd" BIGINT,
  "stop_reason" TEXT,
  "outcome" TEXT NOT NULL,
  "duration_ms" INTEGER NOT NULL,
  "pricing_version" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_calls_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_calls_nonnegative_usage" CHECK (
    ("input_tokens" IS NULL OR "input_tokens" >= 0) AND
    ("output_tokens" IS NULL OR "output_tokens" >= 0) AND
    ("cache_read_tokens" IS NULL OR "cache_read_tokens" >= 0) AND
    ("cache_write_tokens" IS NULL OR "cache_write_tokens" >= 0) AND
    ("cost_micro_usd" IS NULL OR "cost_micro_usd" >= 0) AND "duration_ms" >= 0
  )
);
CREATE INDEX "ai_calls_operation_id_feature_idx" ON "ai_calls"("operation_id", "feature");
CREATE INDEX "ai_calls_created_at_idx" ON "ai_calls"("created_at");
CREATE INDEX "ai_calls_user_id_created_at_idx" ON "ai_calls"("user_id", "created_at");
CREATE INDEX "ai_calls_vendor_id_created_at_idx" ON "ai_calls"("vendor_id", "created_at");
CREATE INDEX "ai_calls_feature_created_at_idx" ON "ai_calls"("feature", "created_at");
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ai_proposal_receipts" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "request_key" TEXT NOT NULL,
  "input_hash" TEXT NOT NULL,
  "subscription_id" TEXT,
  "allowance_period_start" TIMESTAMP(3) NOT NULL,
  "proposal_json" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_proposal_receipts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ai_proposal_receipts_user_id_request_key_key" ON "ai_proposal_receipts"("user_id", "request_key");
CREATE INDEX "ai_proposal_receipts_user_id_created_at_idx" ON "ai_proposal_receipts"("user_id", "created_at");
ALTER TABLE "ai_proposal_receipts" ADD CONSTRAINT "ai_proposal_receipts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_proposal_receipts" ADD CONSTRAINT "ai_proposal_receipts_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "user_subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Target only the owner's free-plan decision; preserve other admin-edited limits and paid plans.
UPDATE "plan_definitions" SET "ai_enabled" = TRUE, "ai_allowance" = 3
WHERE "code" = 'user_free' AND "audience" = 'END_USER';
UPDATE "user_subscriptions" s
SET "ai_allowance_remaining" = 3,
    "ai_allowance_period_start" = date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
FROM "plan_definitions" p, "users" u
WHERE s."plan_id" = p."id" AND s."user_id" = u."id"
  AND p."code" = 'user_free' AND p."audience" = 'END_USER'
  AND s."status" = 'ACTIVE' AND u."role" = 'END_USER';
