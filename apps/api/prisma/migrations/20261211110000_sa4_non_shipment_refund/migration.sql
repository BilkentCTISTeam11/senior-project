ALTER TYPE "CommerceOrderState" ADD VALUE 'REFUND_PENDING';

ALTER TABLE "commerce_refund_plans"
  ADD COLUMN "active_order_id" TEXT,
  DROP CONSTRAINT "commerce_refund_plans_reason_check",
  ADD CONSTRAINT "commerce_refund_plans_reason_check" CHECK (
    (reason IN ('late-charge', 'non-3ds') AND active_order_id IS NULL)
    OR (reason = 'non-shipment' AND active_order_id IS NOT NULL)
  ),
  ADD CONSTRAINT "commerce_refund_plans_active_order_id_fkey" FOREIGN KEY ("active_order_id")
    REFERENCES "commerce_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
