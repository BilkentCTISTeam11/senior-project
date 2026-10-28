-- CreateEnum
CREATE TYPE "ProductKind" AS ENUM ('OBJECT', 'SURFACE');

-- CreateEnum
CREATE TYPE "SurfaceTarget" AS ENUM ('FLOOR', 'WALL', 'CEILING');

-- CreateEnum
CREATE TYPE "SurfacePriceUnit" AS ENUM ('M2', 'LITRE');

-- CreateEnum
CREATE TYPE "OpeningProductType" AS ENUM ('DOOR', 'WINDOW');

-- CreateEnum
CREATE TYPE "OpeningOperation" AS ENUM ('SINGLE_LEAF', 'DOUBLE_LEAF', 'SLIDING', 'FIXED', 'TILT_TURN');





-- AlterTable
ALTER TABLE "products" ADD COLUMN     "kind" "ProductKind" NOT NULL DEFAULT 'OBJECT';

-- CreateTable
CREATE TABLE "product_surface_specs" (
    "product_id" TEXT NOT NULL,
    "targets" "SurfaceTarget"[],
    "price_unit" "SurfacePriceUnit" NOT NULL,
    "repeat_width" DOUBLE PRECISION NOT NULL,
    "repeat_height" DOUBLE PRECISION NOT NULL,
    "color_map_url" TEXT,
    "normal_map_url" TEXT,
    "roughness_map_url" TEXT,
    "paint_hex" TEXT,
    "paint_code" TEXT,
    "coverage_m2_per_litre" DOUBLE PRECISION,
    "coats" INTEGER NOT NULL DEFAULT 2,

    CONSTRAINT "product_surface_specs_pkey" PRIMARY KEY ("product_id")
);

-- CreateTable
CREATE TABLE "product_opening_specs" (
    "product_id" TEXT NOT NULL,
    "opening_type" "OpeningProductType" NOT NULL,
    "operation" "OpeningOperation" NOT NULL,

    CONSTRAINT "product_opening_specs_pkey" PRIMARY KEY ("product_id")
);

-- AddForeignKey
ALTER TABLE "product_surface_specs" ADD CONSTRAINT "product_surface_specs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_opening_specs" ADD CONSTRAINT "product_opening_specs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
