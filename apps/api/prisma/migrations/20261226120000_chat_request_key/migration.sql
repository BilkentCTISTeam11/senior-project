-- R-091 (docs/tasks/78-chat-request-key.md): the idempotency key of a chat message, so a resend is not charged twice. Expand only: one
-- new table, so the previous API image keeps working. Rollback: prisma/rollbacks/20261226120000_chat_request_key.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateTable
CREATE TABLE "ai_chat_requests" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "request_key" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "input_hash" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "answer_message_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_chat_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_chat_requests_user_id_request_key_key" ON "ai_chat_requests"("user_id", "request_key");

-- CreateIndex
CREATE INDEX "ai_chat_requests_conversation_id_idx" ON "ai_chat_requests"("conversation_id");

-- AddForeignKey
ALTER TABLE "ai_chat_requests" ADD CONSTRAINT "ai_chat_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_chat_requests" ADD CONSTRAINT "ai_chat_requests_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "ai_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
