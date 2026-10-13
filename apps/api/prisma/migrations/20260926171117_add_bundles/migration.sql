-- AlterTable
ALTER TABLE "products" ADD COLUMN     "is_bundle" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "bundle_members" (
    "id" TEXT NOT NULL,
    "bundle_product_id" TEXT NOT NULL,
    "member_product_id" TEXT NOT NULL,
    "offset_x" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "offset_y" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "offset_z" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rotation_delta" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "bundle_members_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bundle_members_bundle_product_id_idx" ON "bundle_members"("bundle_product_id");

-- CreateIndex
CREATE INDEX "bundle_members_member_product_id_idx" ON "bundle_members"("member_product_id");

-- CreateIndex
CREATE UNIQUE INDEX "bundle_members_bundle_product_id_member_product_id_key" ON "bundle_members"("bundle_product_id", "member_product_id");

-- AddForeignKey
ALTER TABLE "bundle_members" ADD CONSTRAINT "bundle_members_bundle_product_id_fkey" FOREIGN KEY ("bundle_product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bundle_members" ADD CONSTRAINT "bundle_members_member_product_id_fkey" FOREIGN KEY ("member_product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
