-- PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): sample requests from a client project. One request, one part per vendor on
-- its own inquiry thread, the items as they were, the delivery address (deleted when the part closes) and the sample counter. Expand
-- only: one enum, five new tables and one defaulted column on products (a constant default: no table rewrite, not watched by
-- products_content_touch), so the previous API image keeps working. Rollback:
-- prisma/rollbacks/20261224110000_pro_v1_25_sample_requests.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateEnum
CREATE TYPE "SampleOutcome" AS ENUM ('SENT', 'DECLINED', 'VENDOR_CLOSED', 'CANCELLED', 'RESTRICTED', 'EXPIRED');

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "offers_samples" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "sample_requests" (
    "id" TEXT NOT NULL,
    "project_id" TEXT,
    "created_by_id" TEXT NOT NULL,
    "request_key" UUID NOT NULL,
    "notice_version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sample_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sample_request_parts" (
    "id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "thread_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),
    "outcome" "SampleOutcome",

    CONSTRAINT "sample_request_parts_pkey" PRIMARY KEY ("id"),
    -- A closed part always says how it ended, an open one never does.
    CONSTRAINT "sample_request_parts_closed_check" CHECK (("closed_at" IS NULL) = ("outcome" IS NULL))
);

-- CreateTable
CREATE TABLE "sample_request_items" (
    "id" TEXT NOT NULL,
    "part_id" TEXT NOT NULL,
    "product_id" TEXT,
    "variant_id" TEXT,
    "product_name" TEXT NOT NULL,
    "variant_name" TEXT,
    "sku" TEXT,
    "kind" "ProductKind" NOT NULL,

    CONSTRAINT "sample_request_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable: personal data. Lengths only, no CHECK on purpose (a failed CHECK prints the row into the server log).
CREATE TABLE "sample_request_addresses" (
    "part_id" TEXT NOT NULL,
    "recipient_name" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(20),
    "address_line" VARCHAR(300) NOT NULL,
    "district" VARCHAR(80) NOT NULL,
    "city" VARCHAR(80) NOT NULL,

    CONSTRAINT "sample_request_addresses_pkey" PRIMARY KEY ("part_id")
);

-- CreateTable
CREATE TABLE "vendor_sample_events" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "professional" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" "SampleOutcome",

    CONSTRAINT "vendor_sample_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sample_requests_project_id_created_at_idx" ON "sample_requests"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "sample_requests_created_by_id_created_at_idx" ON "sample_requests"("created_by_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "sample_requests_created_by_id_request_key_key" ON "sample_requests"("created_by_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "sample_request_parts_thread_id_key" ON "sample_request_parts"("thread_id");

-- CreateIndex
CREATE INDEX "sample_request_parts_vendor_id_idx" ON "sample_request_parts"("vendor_id");

-- CreateIndex
CREATE INDEX "sample_request_parts_closed_at_expires_at_idx" ON "sample_request_parts"("closed_at", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "sample_request_parts_request_id_vendor_id_key" ON "sample_request_parts"("request_id", "vendor_id");

-- CreateIndex
CREATE INDEX "sample_request_items_part_id_idx" ON "sample_request_items"("part_id");

-- CreateIndex
CREATE INDEX "sample_request_items_product_id_idx" ON "sample_request_items"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_sample_events_item_id_key" ON "vendor_sample_events"("item_id");

-- CreateIndex
CREATE INDEX "vendor_sample_events_vendor_id_created_at_idx" ON "vendor_sample_events"("vendor_id", "created_at");

-- AddForeignKey
ALTER TABLE "sample_requests" ADD CONSTRAINT "sample_requests_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_requests" ADD CONSTRAINT "sample_requests_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_request_parts" ADD CONSTRAINT "sample_request_parts_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "sample_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_request_parts" ADD CONSTRAINT "sample_request_parts_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_request_parts" ADD CONSTRAINT "sample_request_parts_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "inquiry_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_request_items" ADD CONSTRAINT "sample_request_items_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "sample_request_parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_request_items" ADD CONSTRAINT "sample_request_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_request_addresses" ADD CONSTRAINT "sample_request_addresses_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "sample_request_parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_sample_events" ADD CONSTRAINT "vendor_sample_events_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
