CREATE TYPE "CommerceClaimSettlementDisposition" AS ENUM ('FULL_CLOSED', 'PARTIAL_REVIEW', 'ORDER_REVIEW');

CREATE TABLE "commerce_claim_settlement_outcomes" (
  "claim_id" TEXT PRIMARY KEY,
  "order_id" TEXT NOT NULL,
  "attempt_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "kind" "CommerceClaimRefundProposalKind" NOT NULL,
  "amount_minor" BIGINT NOT NULL CHECK ("amount_minor" > 0),
  "verified_at" TIMESTAMP(3) NOT NULL,
  "disposition" "CommerceClaimSettlementDisposition" NOT NULL,
  "event_revision" INTEGER,
  CONSTRAINT "commerce_claim_outcome_settlement_fkey" FOREIGN KEY ("claim_id", "attempt_id", "account_id", "order_id")
    REFERENCES "commerce_claim_settlements" ("claim_id", "attempt_id", "account_id", "order_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_claim_outcome_order_fkey" FOREIGN KEY ("order_id")
    REFERENCES "commerce_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_claim_outcome_event_fkey" FOREIGN KEY ("order_id", "event_revision")
    REFERENCES "commerce_order_events" ("order_id", "sequence") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_claim_outcome_disposition_check" CHECK (
    ("disposition" = 'FULL_CLOSED' AND "kind" = 'FULL' AND "event_revision" IS NOT NULL)
    OR ("disposition" = 'PARTIAL_REVIEW' AND "kind" = 'PARTIAL' AND "event_revision" IS NULL)
    OR ("disposition" = 'ORDER_REVIEW' AND "event_revision" IS NULL)
  )
);

CREATE UNIQUE INDEX "commerce_claim_outcome_scope_key" ON "commerce_claim_settlement_outcomes" ("claim_id", "attempt_id", "account_id", "order_id");
CREATE UNIQUE INDEX "commerce_claim_outcome_event_key" ON "commerce_claim_settlement_outcomes" ("order_id", "event_revision");
CREATE INDEX "commerce_claim_outcome_order_verified_idx" ON "commerce_claim_settlement_outcomes" ("order_id", "verified_at", "claim_id");
