ALTER TABLE "commerce_payout_plans"
  ADD COLUMN "process_after" TIMESTAMP(3),
  ADD COLUMN "lease_id" TEXT,
  ADD COLUMN "lease_until" TIMESTAMP(3),
  ADD COLUMN "checks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "finished_as" TEXT,
  ADD COLUMN "issue" TEXT,
  ADD COLUMN "dispute_revision" INTEGER,
  ADD CONSTRAINT "commerce_payout_plan_lease_check" CHECK (("lease_id" IS NULL) = ("lease_until" IS NULL) AND "checks" >= 0),
  ADD CONSTRAINT "commerce_payout_plan_terminal_check" CHECK (
    "finished_as" IS NULL OR ("finished_as" IN ('APPROVED', 'STOPPED', 'REVOKED', 'REVIEW')
      AND "process_after" IS NULL AND "lease_id" IS NULL)
  ),
  ADD CONSTRAINT "commerce_payout_plan_dispute_check" CHECK ("dispute_revision" > "confirmed_revision");

ALTER TABLE "commerce_payout_operations"
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "revoked_at" TIMESTAMP(3),
  ADD CONSTRAINT "commerce_payout_operation_evidence_check" CHECK (
    ("approved_at" IS NOT NULL) = ("state" IN ('APPROVED', 'REVOCATION_DISPATCHING', 'REVOKED'))
    AND ("revoked_at" IS NOT NULL) = ("state" = 'REVOKED')
  );

CREATE INDEX "commerce_payout_plans_due_idx" ON "commerce_payout_plans" ("account_id", "process_after", "order_id")
  WHERE "process_after" IS NOT NULL;
CREATE UNIQUE INDEX "commerce_payout_operations_one_approval_idx" ON "commerce_payout_operations" ("order_id")
  WHERE "state" = 'APPROVAL_DISPATCHING';
CREATE UNIQUE INDEX "commerce_payout_operations_one_revocation_idx" ON "commerce_payout_operations" ("order_id")
  WHERE "state" = 'REVOCATION_DISPATCHING';
