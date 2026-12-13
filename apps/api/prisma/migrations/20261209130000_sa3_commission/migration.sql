-- DropIndex
DROP INDEX "commerce_orders_vendor_id_idx";

-- AlterTable
ALTER TABLE "commerce_orders" ADD COLUMN     "commission_minor" BIGINT,
ADD COLUMN     "vendor_net_minor" BIGINT;

-- AlterTable
ALTER TABLE "commerce_order_lines" ADD COLUMN     "commission_minor" BIGINT,
ADD COLUMN     "commission_rate_bps" INTEGER,
ADD COLUMN     "commission_rule_id" TEXT,
ADD COLUMN     "commission_rule_revision" INTEGER;

-- CreateTable
CREATE TABLE "commerce_commission_rules" (
    "id" TEXT NOT NULL,
    "scope_key" TEXT NOT NULL,
    "vendor_id" TEXT,
    "category_id" TEXT,
    "rate_bps" INTEGER,
    "revision" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_commission_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_commission_rules_scope_key_key" ON "commerce_commission_rules"("scope_key");

-- CreateIndex
CREATE INDEX "commerce_commission_rules_vendor_id_idx" ON "commerce_commission_rules"("vendor_id");

-- CreateIndex
CREATE INDEX "commerce_commission_rules_category_id_idx" ON "commerce_commission_rules"("category_id");

-- CreateIndex
CREATE INDEX "commerce_orders_vendor_id_created_at_id_idx" ON "commerce_orders"("vendor_id", "created_at", "id");

ALTER TABLE "commerce_commission_rules" ADD CONSTRAINT "commerce_commission_scope_check" CHECK (
    ("vendor_id" IS NOT NULL OR "category_id" IS NOT NULL)
    AND "scope_key" = concat_ws('/', 'vendor:' || "vendor_id", 'category:' || "category_id")
    AND "revision" > 0
    AND ("rate_bps" IS NULL OR "rate_bps" BETWEEN 800 AND 1200)
);

ALTER TABLE "commerce_orders" ADD CONSTRAINT "commerce_order_commission_check" CHECK (
    ("commission_minor" IS NULL AND "vendor_net_minor" IS NULL)
    OR (
        "commission_minor" IS NOT NULL AND "vendor_net_minor" IS NOT NULL
        AND "commission_minor" >= 0 AND "vendor_net_minor" >= 0
        AND "vendor_net_minor" = "subtotal_minor" - "commission_minor"
    )
);

ALTER TABLE "commerce_order_lines" ADD CONSTRAINT "commerce_line_commission_check" CHECK (
    (
        "commission_rate_bps" IS NULL AND "commission_minor" IS NULL
        AND "commission_rule_id" IS NULL AND "commission_rule_revision" IS NULL
    )
    OR (
        "commission_rate_bps" IS NOT NULL AND "commission_minor" IS NOT NULL
        AND "commission_rate_bps" BETWEEN 800 AND 1200
        AND "commission_minor" = ("subtotal_minor" * "commission_rate_bps" + 5000) / 10000
        AND (
            ("commission_rule_id" IS NULL AND "commission_rule_revision" IS NULL AND "commission_rate_bps" = 1200)
            OR (
                "commission_rule_id" IS NOT NULL AND "commission_rule_revision" IS NOT NULL
                AND "commission_rule_revision" > 0
            )
        )
    )
);
