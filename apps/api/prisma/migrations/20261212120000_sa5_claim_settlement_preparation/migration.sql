CREATE UNIQUE INDEX "commerce_order_claims_settlement_scope_key" ON "commerce_order_claims" ("id", "order_id", "dispute_revision");

CREATE TABLE "commerce_claim_settlements" (
  "claim_id" TEXT PRIMARY KEY,
  "order_id" TEXT NOT NULL,
  "dispute_revision" INTEGER NOT NULL,
  "attempt_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "kind" "CommerceClaimRefundProposalKind" NOT NULL,
  "amount_minor" BIGINT NOT NULL,
  "limit_minor" BIGINT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commerce_claim_settlements_claim_fkey" FOREIGN KEY ("claim_id", "order_id", "dispute_revision")
    REFERENCES "commerce_order_claims" ("id", "order_id", "dispute_revision") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_claim_settlements_response_fkey" FOREIGN KEY ("claim_id")
    REFERENCES "commerce_claim_refund_proposal_responses" ("claim_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_claim_settlements_attempt_fkey" FOREIGN KEY ("attempt_id", "account_id")
    REFERENCES "commerce_payment_attempts" ("id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commerce_claim_settlements_amount_check" CHECK (
    "amount_minor" > 0 AND (("kind" = 'FULL' AND "amount_minor" = "limit_minor") OR ("kind" = 'PARTIAL' AND "amount_minor" < "limit_minor"))
  )
);

CREATE UNIQUE INDEX "commerce_claim_settlements_claim_scope_key" ON "commerce_claim_settlements" ("claim_id", "order_id", "dispute_revision");
CREATE UNIQUE INDEX "commerce_claim_settlements_attempt_scope_key" ON "commerce_claim_settlements" ("claim_id", "attempt_id", "account_id");
CREATE UNIQUE INDEX "commerce_claim_settlements_active_scope_key" ON "commerce_claim_settlements" ("claim_id", "attempt_id", "account_id", "order_id");
CREATE INDEX "commerce_claim_settlements_order_id_idx" ON "commerce_claim_settlements" ("order_id");

ALTER TABLE "commerce_refund_plans"
  ADD COLUMN "active_claim_id" TEXT,
  DROP CONSTRAINT "commerce_refund_plans_reason_check",
  ADD CONSTRAINT "commerce_refund_plans_reason_check" CHECK (
    ("reason" IN ('late-charge', 'non-3ds') AND "active_order_id" IS NULL AND "active_claim_id" IS NULL)
    OR ("reason" = 'non-shipment' AND "active_order_id" IS NOT NULL AND "active_claim_id" IS NULL)
    OR ("reason" = 'claim-settlement' AND "active_order_id" IS NOT NULL AND "active_claim_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "commerce_refund_plans_inert_claim_check" CHECK (
    "reason" <> 'claim-settlement' OR ("process_after" IS NULL AND "lease_id" IS NULL AND "lease_until" IS NULL AND "completed_at" IS NULL)
  ),
  ADD CONSTRAINT "commerce_refund_plans_active_claim_fkey" FOREIGN KEY ("active_claim_id", "attempt_id", "account_id", "active_order_id")
    REFERENCES "commerce_claim_settlements" ("claim_id", "attempt_id", "account_id", "order_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "commerce_refund_operations" ADD COLUMN "origin_reason" TEXT, ADD COLUMN "claim_settlement_id" TEXT;

UPDATE "commerce_refund_operations" AS o SET "origin_reason" = p."reason"
FROM "commerce_refund_plans" AS p WHERE o."attempt_id" = p."attempt_id" AND o."account_id" = p."account_id";

ALTER TABLE "commerce_refund_operations"
  ALTER COLUMN "origin_reason" SET NOT NULL,
  ADD CONSTRAINT "commerce_refund_operations_origin_check" CHECK (
    ("origin_reason" IN ('late-charge', 'non-3ds', 'non-shipment') AND "claim_settlement_id" IS NULL)
    OR ("origin_reason" = 'claim-settlement' AND "claim_settlement_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "commerce_refund_operations_inert_claim_check" CHECK (
    "claim_settlement_id" IS NULL OR ("state" = 'PREPARED' AND "provider_refund_id" IS NULL)
  ),
  ADD CONSTRAINT "commerce_refund_operations_claim_settlement_fkey" FOREIGN KEY ("claim_settlement_id", "attempt_id", "account_id")
    REFERENCES "commerce_claim_settlements" ("claim_id", "attempt_id", "account_id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "commerce_refund_operations_claim_settlement_id_idx" ON "commerce_refund_operations" ("claim_settlement_id");
