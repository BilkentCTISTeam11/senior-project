-- AI-25 P1: isolated chat entitlements and conversation history.
ALTER TABLE "plan_definitions"
  ADD COLUMN "chat_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "chat_tiers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "chat_monthly_credits" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "chat_daily_messages" INTEGER NOT NULL DEFAULT 0;
UPDATE "plan_definitions" SET "chat_enabled" = true, "chat_tiers" = ARRAY['fast', 'balanced'],
  "chat_monthly_credits" = 300, "chat_daily_messages" = 30
  WHERE "code" = 'user_free' AND "audience" = 'END_USER';
UPDATE "plan_definitions" SET "chat_enabled" = true, "chat_tiers" = ARRAY['fast', 'balanced', 'strong'],
  "chat_monthly_credits" = 3000, "chat_daily_messages" = 200
  WHERE "code" IN ('user_premium_monthly', 'user_premium_annual') AND "audience" = 'END_USER';

CREATE TABLE "ai_conversations" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "ai_conversations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "ai_chat_messages" (
  "id" TEXT NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" JSONB NOT NULL,
  "tier" TEXT,
  "model" TEXT NOT NULL DEFAULT '',
  "input_tokens" INTEGER NOT NULL DEFAULT 0,
  "output_tokens" INTEGER NOT NULL DEFAULT 0,
  "cache_read_tokens" INTEGER NOT NULL DEFAULT 0,
  "cache_write_tokens" INTEGER NOT NULL DEFAULT 0,
  "cost_micro_usd" BIGINT NOT NULL DEFAULT 0,
  "truncated" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_chat_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_chat_messages_role_check" CHECK ("role" IN ('user', 'assistant')),
  CONSTRAINT "ai_chat_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "ai_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ai_conversations_user_id_updated_at_idx" ON "ai_conversations"("user_id", "updated_at");
CREATE INDEX "ai_chat_messages_conversation_id_created_at_idx" ON "ai_chat_messages"("conversation_id", "created_at");
