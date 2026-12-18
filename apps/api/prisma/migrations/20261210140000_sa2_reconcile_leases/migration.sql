ALTER TABLE "commerce_payment_attempts"
  ADD COLUMN "reconcile_after" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "reconcile_lease_id" TEXT,
  ADD COLUMN "reconcile_lease_until" TIMESTAMP(3),
  ADD COLUMN "reconcile_wake_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "reconcile_checks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "reconcile_issue" TEXT;

ALTER TABLE "commerce_payment_attempts" ADD CONSTRAINT "commerce_reconciliation_lease_pair" CHECK (
  (reconcile_lease_id IS NULL) = (reconcile_lease_until IS NULL)
  AND reconcile_wake_version >= 0 AND reconcile_checks >= 0
  AND (reconcile_issue IS NULL OR char_length(reconcile_issue) BETWEEN 1 AND 80)
);

UPDATE "commerce_payment_attempts" SET "reconcile_after" = NULL
WHERE state IN ('HELD', 'NO_CHARGE', 'COMPENSATED');

-- Preserve signed wakeups that were already in the inbox before the worker was installed.
UPDATE "commerce_payment_attempts" a SET "reconcile_wake_version" = 1
WHERE a.state IN ('DISPATCHING', 'AWAITING_BUYER', 'RECONCILING') AND EXISTS (
  SELECT 1 FROM "commerce_payment_notifications" n
  WHERE n.account_id = a.account_id AND n.conversation_id = a.conversation_id
    AND (a.token_digest IS NULL OR n.token_digest = a.token_digest)
);

CREATE INDEX "commerce_payment_attempts_reconcile_due_idx"
ON "commerce_payment_attempts" ("account_id", "reconcile_after", "id")
WHERE reconcile_after IS NOT NULL AND state IN ('DISPATCHING', 'AWAITING_BUYER', 'RECONCILING');
