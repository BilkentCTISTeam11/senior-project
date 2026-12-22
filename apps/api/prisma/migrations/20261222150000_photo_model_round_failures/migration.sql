-- OC-36: photo-model rounds that failed after a paid call, one row a round, so a vendor's new rounds pause after three a day
-- (`PHOTO_MODEL_VENDOR_DAILY_FAILURES`). A run keeps only its last failure and is overwritten by the next round, so it cannot be
-- counted there. Expand only: one new table; rows older than a week are removed when the vendor's next failure is written.
SET LOCAL lock_timeout = '10s';

CREATE TABLE "photo_model_round_failures" (
  "round_id" TEXT NOT NULL,
  "vendor_id" TEXT NOT NULL,
  "failure_code" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "photo_model_round_failures_pkey" PRIMARY KEY ("round_id"),
  CONSTRAINT "photo_model_round_failures_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "photo_model_round_failures_vendor_id_created_at_idx" ON "photo_model_round_failures"("vendor_id", "created_at");
