-- PRO-V1-6 (docs/tasks/pro/PRO-V1-6-bulk-quote-request.md): bulk quote requests from a project (one inquiry thread per vendor),
-- the frozen professional-request label on inquiry threads and the vendor request meter. Expand only: one enum, two new tables
-- and two new nullable/defaulted columns on inquiry_threads (a constant default: no table rewrite), so the previous API image
-- keeps working. Rollback: prisma/rollbacks/20261214150000_pro_v1_6_quote_requests.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateEnum
CREATE TYPE "VendorRequestSource" AS ENUM ('INQUIRY', 'PROJECT_QUOTE');

-- AlterTable
ALTER TABLE "inquiry_threads" ADD COLUMN     "professional" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "quote_request_id" TEXT;

-- CreateTable
CREATE TABLE "project_quote_requests" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "home_design_id" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "note" TEXT,
    "skipped" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_quote_requests_pkey" PRIMARY KEY ("id"),
    -- The DTO limit, held by the database too.
    CONSTRAINT "project_quote_requests_note_check" CHECK (char_length("note") <= 1000),
    CONSTRAINT "project_quote_requests_skipped_check" CHECK (jsonb_typeof("skipped") = 'array')
);

-- CreateTable
CREATE TABLE "vendor_request_events" (
    "id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "thread_id" TEXT,
    "source" "VendorRequestSource" NOT NULL,
    "professional" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_request_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "project_quote_requests_project_id_created_at_idx" ON "project_quote_requests"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "project_quote_requests_created_by_id_idx" ON "project_quote_requests"("created_by_id");

-- CreateIndex
CREATE INDEX "vendor_request_events_vendor_id_created_at_idx" ON "vendor_request_events"("vendor_id", "created_at");

-- CreateIndex
CREATE INDEX "vendor_request_events_thread_id_idx" ON "vendor_request_events"("thread_id");

-- CreateIndex
CREATE INDEX "inquiry_threads_quote_request_id_idx" ON "inquiry_threads"("quote_request_id");

-- AddForeignKey
ALTER TABLE "inquiry_threads" ADD CONSTRAINT "inquiry_threads_quote_request_id_fkey" FOREIGN KEY ("quote_request_id") REFERENCES "project_quote_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_quote_requests" ADD CONSTRAINT "project_quote_requests_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_quote_requests" ADD CONSTRAINT "project_quote_requests_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_request_events" ADD CONSTRAINT "vendor_request_events_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_request_events" ADD CONSTRAINT "vendor_request_events_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "inquiry_threads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

