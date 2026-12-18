ALTER TABLE "commerce_refund_plans"
  ADD COLUMN "process_after" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "lease_id" TEXT,
  ADD COLUMN "lease_until" TIMESTAMP(3),
  ADD COLUMN "checks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "issue" TEXT,
  ADD COLUMN "completed_at" TIMESTAMP(3),
  ADD CONSTRAINT "commerce_refund_plan_lease" CHECK ((lease_id IS NULL) = (lease_until IS NULL) AND checks >= 0),
  ADD CONSTRAINT "commerce_refund_plan_completed" CHECK (completed_at IS NULL OR (process_after IS NULL AND lease_id IS NULL));

ALTER TABLE "commerce_refund_operations" ADD COLUMN "provider_refund_id" TEXT,
  ADD CONSTRAINT "commerce_refund_operation_state" CHECK (state IN ('PREPARED', 'DISPATCHING', 'CONFIRMED')),
  ADD CONSTRAINT "commerce_refund_operation_evidence" CHECK (
    (state = 'CONFIRMED') = (provider_refund_id IS NOT NULL)
    AND (provider_refund_id IS NULL OR provider_refund_id ~ '^[1-9][0-9]{0,31}$')
  );
CREATE UNIQUE INDEX "commerce_refund_operations_account_id_provider_refund_id_key"
ON "commerce_refund_operations" ("account_id", "provider_refund_id");
CREATE UNIQUE INDEX "commerce_refund_operations_one_dispatch_idx"
ON "commerce_refund_operations" ("attempt_id") WHERE state = 'DISPATCHING';
CREATE INDEX "commerce_refund_plans_due_idx" ON "commerce_refund_plans" ("account_id", "process_after", "attempt_id")
WHERE process_after IS NOT NULL AND completed_at IS NULL;
