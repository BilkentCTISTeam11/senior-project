-- CreateEnum
CREATE TYPE "CommercePaymentAttemptState" AS ENUM ('INITIALIZING', 'DISPATCHING', 'AWAITING_BUYER', 'RECONCILING', 'HELD', 'NO_CHARGE', 'COMPENSATED');

-- CreateEnum
CREATE TYPE "CommerceReservationState" AS ENUM ('ACTIVE', 'RELEASED', 'CONSUMED');

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "commerce_reserved_stock" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "product_variants" ADD COLUMN     "commerce_reserved_stock" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "commerce_payment_attempts" (
    "id" TEXT NOT NULL,
    "checkout_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "state" "CommercePaymentAttemptState" NOT NULL DEFAULT 'INITIALIZING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_stock_reservations" (
    "attempt_id" TEXT NOT NULL,
    "order_line_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT,
    "quantity" INTEGER NOT NULL,
    "state" "CommerceReservationState" NOT NULL DEFAULT 'ACTIVE',

    CONSTRAINT "commerce_stock_reservations_pkey" PRIMARY KEY ("attempt_id","order_line_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_payment_attempts_account_id_conversation_id_key" ON "commerce_payment_attempts"("account_id", "conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_payment_attempts_checkout_id_idempotency_key_key" ON "commerce_payment_attempts"("checkout_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "commerce_stock_reservations_order_line_id_idx" ON "commerce_stock_reservations"("order_line_id");

-- AddForeignKey
ALTER TABLE "commerce_payment_attempts" ADD CONSTRAINT "commerce_payment_attempts_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "commerce_checkouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_stock_reservations" ADD CONSTRAINT "commerce_stock_reservations_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "commerce_payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_stock_reservations" ADD CONSTRAINT "commerce_stock_reservations_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "commerce_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE products ADD CONSTRAINT commerce_product_stock_reserved CHECK (
    commerce_reserved_stock >= 0
    AND (commerce_reserved_stock = 0 OR (stock IS NOT NULL AND stock >= commerce_reserved_stock))
);
ALTER TABLE product_variants ADD CONSTRAINT commerce_variant_stock_reserved CHECK (
    commerce_reserved_stock >= 0
    AND (commerce_reserved_stock = 0 OR (stock IS NOT NULL AND stock >= commerce_reserved_stock))
);
ALTER TABLE commerce_stock_reservations ADD CONSTRAINT commerce_reservation_quantity CHECK (quantity BETWEEN 1 AND 99);
ALTER TABLE commerce_payment_attempts ADD CONSTRAINT commerce_payment_key_check CHECK (
    char_length(idempotency_key) BETWEEN 16 AND 128 AND fingerprint ~ '^[a-f0-9]{64}$'
);
CREATE UNIQUE INDEX commerce_payment_one_unresolved_or_paid ON commerce_payment_attempts (checkout_id)
    WHERE state <> 'NO_CHARGE';

CREATE FUNCTION refuse_reserved_stock_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.commerce_reserved_stock > 0 THEN
        RAISE EXCEPTION 'Commerce inventory is reserved'
          USING ERRCODE = '23514', CONSTRAINT = 'commerce_reserved_stock_delete';
    END IF;
    RETURN OLD;
END;
$$;
CREATE TRIGGER commerce_product_reserved_delete
    BEFORE DELETE ON products FOR EACH ROW EXECUTE FUNCTION refuse_reserved_stock_delete();
CREATE TRIGGER commerce_variant_reserved_delete
    BEFORE DELETE ON product_variants FOR EACH ROW EXECUTE FUNCTION refuse_reserved_stock_delete();
