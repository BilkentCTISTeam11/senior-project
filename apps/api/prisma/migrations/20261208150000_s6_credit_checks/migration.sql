-- S6-2 review (docs/tasks/plans/S6-00-plans-credits.md §4.2): two more invariants of the credit tables. Expand only: new CHECK
-- constraints on tables S6-1 created (nothing is dropped or retyped). No row can break them: every PLAN spend/refund carries
-- its month, and every operation costs at least one credit (billing/catalogue.ts CREDIT_COSTS has no zero price).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- A PLAN-bucket spend or refund is counted in its month (`period_start`); without it the balance would silently skip it.
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_plan_period_check"
  CHECK ("bucket" <> 'PLAN' OR "kind" NOT IN ('SPEND', 'REFUND') OR "period_start" IS NOT NULL);

-- A charge always costs something (a free job is not a credit operation); stricter than S6-1's `cost >= 0`.
ALTER TABLE "credit_operations" ADD CONSTRAINT "credit_operations_cost_positive_check" CHECK ("cost" > 0);
