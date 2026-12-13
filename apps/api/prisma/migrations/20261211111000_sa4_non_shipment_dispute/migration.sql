ALTER TABLE "commerce_orders"
  DROP CONSTRAINT "commerce_orders_check1",
  ADD CONSTRAINT "commerce_orders_pre_dispute_state_check" CHECK (
    ("state" = 'DISPUTED' AND "pre_dispute_state" IS NOT NULL
      AND "pre_dispute_state" IN ('PAID_HELD', 'SHIPPED', 'DELIVERED', 'CONFIRMED', 'REFUND_PENDING'))
    OR ("state" <> 'DISPUTED' AND "pre_dispute_state" IS NULL)
  );
