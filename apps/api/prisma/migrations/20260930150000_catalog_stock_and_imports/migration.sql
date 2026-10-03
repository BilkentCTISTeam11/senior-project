-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('UPLOADED', 'VALIDATED', 'COMPLETED', 'FAILED');

-- AlterTable
ALTER TABLE "products" ADD COLUMN "brand" TEXT,
ADD COLUMN "sku" TEXT;

-- AlterTable
ALTER TABLE "product_variants" ADD COLUMN "sku" TEXT,
ADD COLUMN "stock" INTEGER,
ADD COLUMN "min_stock" INTEGER,
ADD COLUMN "lead_time_days" INTEGER;

-- CreateTable
CREATE TABLE "vendor_imports" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "status" "ImportStatus" NOT NULL DEFAULT 'UPLOADED',
    "headers" JSONB NOT NULL,
    "raw_csv" TEXT NOT NULL,
    "mapping" JSONB,
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "ok_rows" INTEGER NOT NULL DEFAULT 0,
    "warning_rows" INTEGER NOT NULL DEFAULT 0,
    "error_rows" INTEGER NOT NULL DEFAULT 0,
    "report" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "vendor_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vendor_imports_vendor_id_created_at_idx" ON "vendor_imports"("vendor_id", "created_at");

-- CreateIndex
CREATE INDEX "products_vendor_id_sku_idx" ON "products"("vendor_id", "sku");

-- AddForeignKey
ALTER TABLE "vendor_imports" ADD CONSTRAINT "vendor_imports_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
