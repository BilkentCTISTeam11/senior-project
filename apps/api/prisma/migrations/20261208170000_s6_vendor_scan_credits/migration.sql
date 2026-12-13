-- S6-5 (docs/tasks/plans/S6-00-plans-credits.md §4.7): the vendor scan-credit ledger. Expand only: one nullable column on
-- vendor_profiles and three new tables; nothing is dropped or retyped.
--
-- vendor_scan_grants: one row per monthly grant (amount = the plan's scan_credits_monthly), spendable until expires_at
-- (period_start + 3 months: unused scan credits accumulate for up to 3 months). No unique on (vendor_id, period_start): a
-- mid-month upgrade adds a second grant for the difference. Writers serialise on the vendor_profiles row lock.
-- vendor_scan_spends: one header per charge, unique per (vendor_id, operation_key) so a retry never charges twice.
-- vendor_scan_spend_allocations: which grants paid a charge, so a refund returns the credits to the same grants; when such
-- a grant has expired by then, the refund becomes a new `refund` grant of the current month and the allocation points to it.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- When the vendor's current plan was assigned (switchVendorPlan sets it); no grant is backfilled before its month.
ALTER TABLE "vendor_profiles" ADD COLUMN "plan_started_at" TIMESTAMP(3);

-- Vendors already on a paid plan start counting now (no retroactive grants for earlier months).
UPDATE "vendor_profiles" v SET "plan_started_at" = now()
  FROM "plan_definitions" p
 WHERE p."id" = v."plan_id" AND (p."scan_credits_monthly" > 0 OR COALESCE(p."price_usd_cents", 0) > 0);

CREATE TABLE "vendor_scan_grants" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "amount" INTEGER NOT NULL,
    "remaining" INTEGER NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "plan_id" TEXT,
    -- 'plan': the monthly grant of the plan; 'refund': credits of a refunded charge whose grant had expired (not counted
    -- towards the month's plan amount).
    "kind" TEXT NOT NULL DEFAULT 'plan',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_scan_grants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vendor_scan_grants_kind_check" CHECK ("kind" IN ('plan', 'refund')),
    CONSTRAINT "vendor_scan_grants_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "vendor_scan_grants_remaining_check" CHECK ("remaining" >= 0 AND "remaining" <= "amount"),
    CONSTRAINT "vendor_scan_grants_expiry_check" CHECK ("expires_at" > "period_start")
);

CREATE TABLE "vendor_scan_spends" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "operation_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" "CreditOperationStatus" NOT NULL DEFAULT 'SPENT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_scan_spends_pkey" PRIMARY KEY ("id"),
    -- VENDOR_SCAN_KINDS of billing/catalogue.ts.
    CONSTRAINT "vendor_scan_spends_kind_check" CHECK ("kind" IN ('product_scan', 'image_to_3d')),
    CONSTRAINT "vendor_scan_spends_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "vendor_scan_spends_key_check" CHECK (char_length("operation_key") BETWEEN 1 AND 200)
);

CREATE TABLE "vendor_scan_spend_allocations" (
    "spend_id" TEXT NOT NULL,
    "grant_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    -- Set by the refund: the grant the credits went back to (the same grant, or a new refund grant if it had expired).
    "refunded_to_grant_id" TEXT,

    CONSTRAINT "vendor_scan_spend_allocations_pkey" PRIMARY KEY ("spend_id", "grant_id"),
    CONSTRAINT "vendor_scan_spend_allocations_amount_check" CHECK ("amount" > 0)
);

CREATE INDEX "vendor_scan_grants_vendor_id_expires_at_idx" ON "vendor_scan_grants"("vendor_id", "expires_at");
CREATE INDEX "vendor_scan_grants_vendor_id_period_start_idx" ON "vendor_scan_grants"("vendor_id", "period_start");
CREATE INDEX "vendor_scan_grants_plan_id_idx" ON "vendor_scan_grants"("plan_id");
CREATE UNIQUE INDEX "vendor_scan_spends_vendor_id_operation_key_key" ON "vendor_scan_spends"("vendor_id", "operation_key");
CREATE INDEX "vendor_scan_spend_allocations_grant_id_idx" ON "vendor_scan_spend_allocations"("grant_id");
CREATE INDEX "vendor_scan_spend_allocations_refunded_to_grant_id_idx" ON "vendor_scan_spend_allocations"("refunded_to_grant_id");

ALTER TABLE "vendor_scan_grants" ADD CONSTRAINT "vendor_scan_grants_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_scan_grants" ADD CONSTRAINT "vendor_scan_grants_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plan_definitions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "vendor_scan_spends" ADD CONSTRAINT "vendor_scan_spends_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_scan_spend_allocations" ADD CONSTRAINT "vendor_scan_spend_allocations_spend_id_fkey" FOREIGN KEY ("spend_id") REFERENCES "vendor_scan_spends"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_scan_spend_allocations" ADD CONSTRAINT "vendor_scan_spend_allocations_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "vendor_scan_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_scan_spend_allocations" ADD CONSTRAINT "vendor_scan_spend_allocations_refunded_to_grant_id_fkey" FOREIGN KEY ("refunded_to_grant_id") REFERENCES "vendor_scan_grants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
