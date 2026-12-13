-- CreateEnum
CREATE TYPE "CommerceOrderState" AS ENUM ('CREATED', 'PAID_HELD', 'SHIPPED', 'DELIVERED', 'CONFIRMED', 'DISPUTED', 'REFUNDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CommerceOrderEventSource" AS ENUM ('BUYER', 'VENDOR', 'PROVIDER', 'SYSTEM', 'ADMIN');

-- CreateTable
CREATE TABLE "commerce_approvals" (
    "product_id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "authorized_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_approvals_pkey" PRIMARY KEY ("product_id")
);

-- CreateTable
CREATE TABLE "commerce_carts" (
    "id" TEXT NOT NULL,
    "buyer_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "commerce_carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_cart_lines" (
    "id" TEXT NOT NULL,
    "cart_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "selection" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "commerce_cart_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_checkouts" (
    "id" TEXT NOT NULL,
    "buyer_id" TEXT,
    "request_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "cart_revision" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_checkouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_orders" (
    "id" TEXT NOT NULL,
    "checkout_id" TEXT NOT NULL,
    "buyer_id" TEXT,
    "vendor_id" TEXT,
    "state" "CommerceOrderState" NOT NULL DEFAULT 'CREATED',
    "state_revision" INTEGER NOT NULL DEFAULT 0,
    "pre_dispute_state" "CommerceOrderState",
    "currency" TEXT NOT NULL,
    "subtotal_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_order_lines" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "product_name" TEXT NOT NULL,
    "variant_id" TEXT,
    "variant_name" TEXT,
    "category_id" TEXT NOT NULL,
    "sku" TEXT,
    "quantity" INTEGER NOT NULL,
    "unit_minor" BIGINT NOT NULL,
    "subtotal_minor" BIGINT NOT NULL,

    CONSTRAINT "commerce_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_order_events" (
    "order_id" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "state" "CommerceOrderState" NOT NULL,
    "source" "CommerceOrderEventSource" NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_order_events_pkey" PRIMARY KEY ("order_id","sequence")
);

-- CreateIndex
CREATE INDEX "commerce_approvals_vendor_id_idx" ON "commerce_approvals"("vendor_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_carts_buyer_id_key" ON "commerce_carts"("buyer_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_cart_lines_cart_id_product_id_selection_key" ON "commerce_cart_lines"("cart_id", "product_id", "selection");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_checkouts_buyer_id_request_key_key" ON "commerce_checkouts"("buyer_id", "request_key");

-- CreateIndex
CREATE INDEX "commerce_orders_buyer_id_created_at_id_idx" ON "commerce_orders"("buyer_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "commerce_orders_vendor_id_idx" ON "commerce_orders"("vendor_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_orders_checkout_id_vendor_id_key" ON "commerce_orders"("checkout_id", "vendor_id");

-- CreateIndex
CREATE INDEX "commerce_order_lines_order_id_idx" ON "commerce_order_lines"("order_id");

-- AddForeignKey
ALTER TABLE "commerce_approvals" ADD CONSTRAINT "commerce_approvals_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_approvals" ADD CONSTRAINT "commerce_approvals_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_carts" ADD CONSTRAINT "commerce_carts_buyer_id_fkey" FOREIGN KEY ("buyer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_cart_lines" ADD CONSTRAINT "commerce_cart_lines_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "commerce_carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_checkouts" ADD CONSTRAINT "commerce_checkouts_buyer_id_fkey" FOREIGN KEY ("buyer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "commerce_checkouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_buyer_id_fkey" FOREIGN KEY ("buyer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_orders_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_lines" ADD CONSTRAINT "commerce_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_order_events" ADD CONSTRAINT "commerce_order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "commerce_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "commerce_carts" ADD CHECK ("revision" >= 0);
ALTER TABLE "commerce_cart_lines" ADD CHECK ("quantity" BETWEEN 1 AND 99);
ALTER TABLE "commerce_checkouts" ADD CHECK ("cart_revision" >= 0 AND length("request_key") BETWEEN 16 AND 128);
ALTER TABLE "commerce_orders" ADD CHECK ("currency" = 'TRY' AND "subtotal_minor" > 0 AND "state_revision" >= 0);
ALTER TABLE "commerce_orders" ADD CHECK (
    ("state" = 'DISPUTED' AND "pre_dispute_state" IN ('PAID_HELD', 'SHIPPED', 'DELIVERED', 'CONFIRMED') AND "pre_dispute_state" IS NOT NULL)
    OR ("state" <> 'DISPUTED' AND "pre_dispute_state" IS NULL)
);
ALTER TABLE "commerce_order_lines" ADD CHECK (
    "quantity" BETWEEN 1 AND 99 AND "unit_minor" > 0 AND "subtotal_minor" = "unit_minor" * "quantity"
);
ALTER TABLE "commerce_order_events" ADD CHECK ("sequence" >= 0 AND length("reason") BETWEEN 1 AND 80);
