-- Mail bounce tracking (Resend webhook, MAIL_BOUNCE_TRACKING): undeliverable addresses (as SHA-256 only) and handled webhook
-- event ids. Additive only: two new tables; nothing writes them while MAIL_BOUNCE_TRACKING=off.

-- CreateTable
CREATE TABLE "mail_suppressions" (
    "email_sha256" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT,
    "last_event_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_suppressions_pkey" PRIMARY KEY ("email_sha256")
);

-- CreateTable
CREATE TABLE "mail_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mail_webhook_events_received_at_idx" ON "mail_webhook_events"("received_at");
