CREATE TABLE "commerce_payment_notifications" (
    "account_id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "token_digest" TEXT NOT NULL,
    "sealed_token" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_payment_notifications_pkey" PRIMARY KEY ("account_id", "event_key"),
    CONSTRAINT "commerce_payment_notifications_status" CHECK ("status" IN ('SUCCESS', 'FAILURE', 'INIT_THREEDS', 'CALLBACK_THREEDS')),
    CONSTRAINT "commerce_payment_notifications_digests" CHECK ("event_key" ~ '^[a-f0-9]{64}$' AND "token_digest" ~ '^[a-f0-9]{64}$')
);

CREATE INDEX "commerce_payment_notifications_correlation_idx"
ON "commerce_payment_notifications" ("account_id", "conversation_id", "received_at");
