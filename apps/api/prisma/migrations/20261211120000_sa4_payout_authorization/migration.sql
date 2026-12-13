ALTER TABLE "commerce_payment_splits"
  ADD COLUMN "seller_digest" TEXT,
  ADD CONSTRAINT "commerce_payment_split_seller_digest_check"
    CHECK ("seller_digest" IS NULL OR "seller_digest" ~ '^[a-f0-9]{64}$');

CREATE TYPE "CommercePayoutOperationState" AS ENUM ('PREPARED', 'APPROVAL_DISPATCHING', 'APPROVED', 'REVOCATION_DISPATCHING', 'REVOKED');

CREATE TABLE "commerce_payout_plans" (
  "order_id" TEXT PRIMARY KEY,
  "account_id" TEXT NOT NULL,
  "attempt_id" TEXT NOT NULL,
  "confirmed_revision" INTEGER NOT NULL CHECK ("confirmed_revision" > 0),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commerce_payout_plans_order_id_fkey" FOREIGN KEY ("order_id")
    REFERENCES "commerce_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_payout_plans_order_id_confirmed_revision_fkey" FOREIGN KEY ("order_id", "confirmed_revision")
    REFERENCES "commerce_order_events" ("order_id", "sequence") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_payout_plans_attempt_id_account_id_fkey" FOREIGN KEY ("attempt_id", "account_id")
    REFERENCES "commerce_payment_attempts" ("id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "commerce_payout_plans_order_id_confirmed_revision_key" ON "commerce_payout_plans" ("order_id", "confirmed_revision");
CREATE UNIQUE INDEX "commerce_payout_plans_order_id_account_id_key" ON "commerce_payout_plans" ("order_id", "account_id");
CREATE INDEX "commerce_payout_plans_attempt_id_idx" ON "commerce_payout_plans" ("attempt_id");

CREATE TABLE "commerce_payout_operations" (
  "order_line_id" TEXT PRIMARY KEY,
  "order_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "transaction_id" TEXT NOT NULL CHECK ("transaction_id" ~ '^[1-9][0-9]{0,31}$'),
  "approval_key" TEXT NOT NULL,
  "revocation_key" TEXT NOT NULL CHECK ("revocation_key" <> "approval_key"),
  "state" "CommercePayoutOperationState" NOT NULL DEFAULT 'PREPARED',
  CONSTRAINT "commerce_payout_operations_order_id_account_id_fkey" FOREIGN KEY ("order_id", "account_id")
    REFERENCES "commerce_payout_plans" ("order_id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_payout_operations_order_line_id_fkey" FOREIGN KEY ("order_line_id")
    REFERENCES "commerce_payment_splits" ("order_line_id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "commerce_payout_operations_approval_key_key" ON "commerce_payout_operations" ("approval_key");
CREATE UNIQUE INDEX "commerce_payout_operations_revocation_key_key" ON "commerce_payout_operations" ("revocation_key");
CREATE UNIQUE INDEX "commerce_payout_operations_account_id_transaction_id_key" ON "commerce_payout_operations" ("account_id", "transaction_id");
CREATE INDEX "commerce_payout_operations_order_id_idx" ON "commerce_payout_operations" ("order_id");
