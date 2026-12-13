ALTER TABLE "commerce_payment_attempts"
  ADD COLUMN "accepted_token_digest" TEXT,
  ADD COLUMN "provider_payment_id" TEXT;

ALTER TABLE "commerce_payment_attempts" ADD CONSTRAINT "commerce_accepted_payment_reference" CHECK (
  (state <> 'HELD' OR (accepted_token_digest IS NOT NULL AND provider_payment_id IS NOT NULL))
  AND ((accepted_token_digest IS NULL AND provider_payment_id IS NULL) OR (
    accepted_token_digest IS NOT NULL AND provider_payment_id IS NOT NULL
    AND accepted_token_digest ~ '^[a-f0-9]{64}$' AND provider_payment_id ~ '^[1-9][0-9]{0,31}$'
    AND (token_digest IS NULL OR token_digest = accepted_token_digest)
  ))
);
CREATE UNIQUE INDEX "commerce_payment_attempts_id_account_id_key" ON "commerce_payment_attempts" ("id", "account_id");
CREATE UNIQUE INDEX "commerce_payment_attempts_account_id_accepted_token_digest_key" ON "commerce_payment_attempts" ("account_id", "accepted_token_digest");
CREATE UNIQUE INDEX "commerce_payment_attempts_account_id_provider_payment_id_key" ON "commerce_payment_attempts" ("account_id", "provider_payment_id");

CREATE TABLE "commerce_payment_splits" (
  "attempt_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "order_line_id" TEXT NOT NULL PRIMARY KEY,
  "transaction_id" TEXT NOT NULL,
  "gross_minor" BIGINT NOT NULL,
  "seller_minor" BIGINT NOT NULL,
  "seller_payout" TEXT,
  "processing_fee" TEXT,
  "processing_commission" TEXT,

  CONSTRAINT "commerce_payment_splits_attempt_id_account_id_fkey" FOREIGN KEY ("attempt_id", "account_id")
    REFERENCES "commerce_payment_attempts" ("id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_payment_splits_order_line_id_fkey" FOREIGN KEY ("order_line_id")
    REFERENCES "commerce_order_lines" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_payment_split_amounts" CHECK (gross_minor > 0 AND seller_minor > 0 AND seller_minor <= gross_minor),
  CONSTRAINT "commerce_payment_split_transaction_id" CHECK (transaction_id ~ '^[1-9][0-9]{0,31}$')
);
CREATE UNIQUE INDEX "commerce_payment_splits_account_id_transaction_id_key" ON "commerce_payment_splits" ("account_id", "transaction_id");
CREATE INDEX "commerce_payment_splits_attempt_id_idx" ON "commerce_payment_splits" ("attempt_id");
