CREATE TYPE "CommerceClaimKind" AS ENUM ('DAMAGE', 'WITHDRAWAL', 'NOT_RECEIVED');

CREATE TABLE "commerce_order_claims" (
  "id" TEXT PRIMARY KEY,
  "order_id" TEXT NOT NULL,
  "kind" "CommerceClaimKind" NOT NULL,
  "request_key" TEXT NOT NULL CHECK ("request_key" ~ '^[A-Za-z0-9._:-]{16,128}$'),
  "request_revision" INTEGER NOT NULL CHECK ("request_revision" >= 0),
  "dispute_revision" INTEGER,
  "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closed_at" TIMESTAMP(3),
  CONSTRAINT "commerce_order_claims_order_id_fkey" FOREIGN KEY ("order_id")
    REFERENCES "commerce_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_order_claims_order_id_dispute_revision_fkey" FOREIGN KEY ("order_id", "dispute_revision")
    REFERENCES "commerce_order_events" ("order_id", "sequence") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_order_claims_revision_check" CHECK (
    ("dispute_revision" IS NULL AND "kind" = 'DAMAGE')
    OR ("dispute_revision" IS NOT NULL AND "dispute_revision"::bigint = "request_revision"::bigint + 1)
  ),
  CONSTRAINT "commerce_order_claims_timestamps_check" CHECK ("closed_at" >= "opened_at")
);
CREATE UNIQUE INDEX "commerce_order_claims_order_id_request_key_key" ON "commerce_order_claims" ("order_id", "request_key");
CREATE UNIQUE INDEX "commerce_order_claims_order_id_dispute_revision_key" ON "commerce_order_claims" ("order_id", "dispute_revision");
CREATE UNIQUE INDEX "commerce_order_claims_one_open_idx" ON "commerce_order_claims" ("order_id") WHERE "closed_at" IS NULL;
