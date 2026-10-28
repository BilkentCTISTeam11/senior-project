-- CreateEnum
CREATE TYPE "ReportSource" AS ENUM ('VENDOR', 'USER');

-- AlterEnum
ALTER TYPE "ReviewStatus" ADD VALUE 'REMOVED';

-- AlterTable
ALTER TABLE "product_reviews" ADD COLUMN     "edited_at" TIMESTAMP(3);

-- AlterTable (every report so far came from a store)
ALTER TABLE "review_reports" ADD COLUMN     "source" "ReportSource" NOT NULL DEFAULT 'VENDOR';

-- AlterTable
ALTER TABLE "store_reviews" ADD COLUMN     "edited_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "review_reports_reporter_id_status_idx" ON "review_reports"("reporter_id", "status");
