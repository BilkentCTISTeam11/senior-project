ALTER TABLE "commerce_payment_attempts" ADD COLUMN "dispatch_claimed_at" TIMESTAMP(3);
UPDATE "commerce_payment_attempts" SET dispatch_claimed_at = updated_at
WHERE state IN ('DISPATCHING', 'AWAITING_BUYER', 'RECONCILING', 'HELD', 'COMPENSATED') OR token_digest IS NOT NULL;

CREATE TABLE "commerce_provider_transactions" (
  "account_id" TEXT NOT NULL,
  "transaction_id" TEXT NOT NULL,
  "attempt_id" TEXT NOT NULL,
  CONSTRAINT "commerce_provider_transactions_pkey" PRIMARY KEY ("account_id", "transaction_id"),
  CONSTRAINT "commerce_provider_transactions_attempt_id_account_id_fkey" FOREIGN KEY ("attempt_id", "account_id")
    REFERENCES "commerce_payment_attempts" ("id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "commerce_provider_transactions_attempt_id_idx" ON "commerce_provider_transactions" ("attempt_id");
INSERT INTO "commerce_provider_transactions" ("account_id", "transaction_id", "attempt_id")
SELECT "account_id", "transaction_id", "attempt_id" FROM "commerce_payment_splits";

CREATE TABLE "commerce_refund_plans" (
  "attempt_id" TEXT NOT NULL PRIMARY KEY,
  "account_id" TEXT NOT NULL,
  "reason" TEXT NOT NULL CHECK (reason IN ('late-charge', 'non-3ds')),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commerce_refund_plans_attempt_id_account_id_fkey" FOREIGN KEY ("attempt_id", "account_id")
    REFERENCES "commerce_payment_attempts" ("id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "commerce_refund_plans_attempt_id_account_id_key" ON "commerce_refund_plans" ("attempt_id", "account_id");

CREATE TABLE "commerce_refund_operations" (
  "attempt_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "order_line_id" TEXT NOT NULL,
  "transaction_id" TEXT NOT NULL CHECK (transaction_id ~ '^[1-9][0-9]{0,31}$'),
  "conversation_id" TEXT NOT NULL,
  "amount_minor" BIGINT NOT NULL CHECK (amount_minor > 0),
  "state" TEXT NOT NULL DEFAULT 'PREPARED',
  CONSTRAINT "commerce_refund_operations_pkey" PRIMARY KEY ("attempt_id", "order_line_id"),
  CONSTRAINT "commerce_refund_operations_attempt_id_account_id_fkey" FOREIGN KEY ("attempt_id", "account_id")
    REFERENCES "commerce_refund_plans" ("attempt_id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_refund_operations_order_line_id_fkey" FOREIGN KEY ("order_line_id")
    REFERENCES "commerce_order_lines" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "commerce_refund_operations_account_id_transaction_id_key" ON "commerce_refund_operations" ("account_id", "transaction_id");
CREATE UNIQUE INDEX "commerce_refund_operations_account_id_conversation_id_key" ON "commerce_refund_operations" ("account_id", "conversation_id");

CREATE INDEX "commerce_payment_attempts_late_reconcile_due_idx"
ON "commerce_payment_attempts" ("account_id", "reconcile_after", "id")
WHERE reconcile_after IS NOT NULL AND state = 'NO_CHARGE' AND provider_payment_id IS NULL AND dispatch_claimed_at IS NOT NULL;

UPDATE "commerce_payment_attempts" a SET reconcile_after = CURRENT_TIMESTAMP, reconcile_wake_version = 1
WHERE a.state = 'NO_CHARGE' AND a.provider_payment_id IS NULL AND a.dispatch_claimed_at IS NOT NULL AND EXISTS (
  SELECT 1 FROM "commerce_payment_notifications" n
  WHERE n.account_id = a.account_id AND n.conversation_id = a.conversation_id AND n.status = 'SUCCESS'
    AND (a.token_digest IS NULL OR n.token_digest = a.token_digest)
);
