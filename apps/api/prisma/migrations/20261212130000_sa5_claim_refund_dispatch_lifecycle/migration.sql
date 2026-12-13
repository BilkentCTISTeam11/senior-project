ALTER TABLE "commerce_refund_plans"
  DROP CONSTRAINT "commerce_refund_plans_inert_claim_check",
  ADD CONSTRAINT "commerce_refund_plans_claim_lifecycle_check" CHECK (
    "reason" <> 'claim-settlement' OR (
      ("lease_id" IS NULL) = ("lease_until" IS NULL) AND
      ("lease_id" IS NULL OR "process_after" IS NOT NULL) AND
      ("completed_at" IS NULL OR ("process_after" IS NULL AND "lease_id" IS NULL))
    )
  );

ALTER TABLE "commerce_refund_operations"
  DROP CONSTRAINT "commerce_refund_operations_inert_claim_check",
  ADD CONSTRAINT "commerce_refund_operations_claim_lifecycle_check" CHECK (
    "claim_settlement_id" IS NULL OR
    (("state" IN ('PREPARED', 'DISPATCHING') AND "provider_refund_id" IS NULL) OR
      ("state" = 'CONFIRMED' AND "provider_refund_id" IS NOT NULL))
  );

CREATE UNIQUE INDEX "commerce_refund_operations_one_claim_dispatch_key"
  ON "commerce_refund_operations" ("claim_settlement_id")
  WHERE "claim_settlement_id" IS NOT NULL AND "state" = 'DISPATCHING';
