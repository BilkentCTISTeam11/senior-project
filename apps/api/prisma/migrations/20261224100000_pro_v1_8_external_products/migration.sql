-- PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): off-platform products of a client project. Expand only: one enum and one
-- new table; no existing table or column changes, so the previous API image keeps working.
-- Rollback: prisma/rollbacks/20261224100000_pro_v1_8_external_products.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateEnum
CREATE TYPE "ExternalProductKind" AS ENUM ('GENERAL', 'RUG', 'TABLE', 'CHAIR');

-- CreateTable
CREATE TABLE "external_products" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ExternalProductKind" NOT NULL DEFAULT 'GENERAL',
    "anchor" "AnchorType" NOT NULL DEFAULT 'FLOOR',
    "width" DOUBLE PRECISION NOT NULL,
    "depth" DOUBLE PRECISION NOT NULL,
    "height" DOUBLE PRECISION NOT NULL,
    "price" DECIMAL(12,2),
    "supplier_name" TEXT,
    "supplier_key" TEXT,
    "link" TEXT,
    "link_host" TEXT,
    "photo_key" TEXT,
    "photo_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "external_products_pkey" PRIMARY KEY ("id"),
    -- The DTO limits, held by the database too.
    CONSTRAINT "external_products_name_check" CHECK (char_length("name") BETWEEN 1 AND 160),
    CONSTRAINT "external_products_size_check" CHECK ("width" BETWEEN 0.01 AND 10 AND "depth" BETWEEN 0.01 AND 10 AND "height" BETWEEN 0.01 AND 6),
    CONSTRAINT "external_products_price_check" CHECK ("price" BETWEEN 0 AND 100000000),
    CONSTRAINT "external_products_supplier_name_check" CHECK (char_length("supplier_name") BETWEEN 2 AND 120),
    CONSTRAINT "external_products_supplier_key_check" CHECK (char_length("supplier_key") BETWEEN 1 AND 200),
    CONSTRAINT "external_products_link_check" CHECK (char_length("link") <= 2000 AND "link" ~ '^https?://'),
    CONSTRAINT "external_products_link_host_check" CHECK (char_length("link_host") BETWEEN 1 AND 253),
    -- D3: a rug, a table and a chair stand on the floor; nothing stands on a surface.
    CONSTRAINT "external_products_anchor_check" CHECK ("anchor" <> 'SURFACE' AND ("kind" = 'GENERAL' OR "anchor" = 'FLOOR')),
    -- Values that only make sense together.
    CONSTRAINT "external_products_pairs_check" CHECK (
        ("supplier_name" IS NULL) = ("supplier_key" IS NULL)
        AND ("link" IS NULL) = ("link_host" IS NULL)
        AND ("photo_key" IS NULL) = ("photo_url" IS NULL)
    )
);

-- CreateIndex
CREATE INDEX "external_products_project_id_created_at_idx" ON "external_products"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "external_products_supplier_key_idx" ON "external_products"("supplier_key");

-- AddForeignKey
ALTER TABLE "external_products" ADD CONSTRAINT "external_products_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
