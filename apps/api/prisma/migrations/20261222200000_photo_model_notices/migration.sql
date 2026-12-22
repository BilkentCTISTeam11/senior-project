-- OC-37: what a vendor is told when a photo-model round ends (`PHOTO_MODEL_VENDOR_MAIL`, default off): one row a round, written in
-- the transaction that ends it, handed to the mailer once by a sweep. Expand only: one new table; the round's author (an id), no text.
SET LOCAL lock_timeout = '10s';

CREATE TABLE "photo_model_notices" (
  "round_id" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "asked_by_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "handled_at" TIMESTAMP(3),
  CONSTRAINT "photo_model_notices_pkey" PRIMARY KEY ("round_id"),
  CONSTRAINT "photo_model_notices_kind_check" CHECK ("kind" IN ('READY', 'ROUND_FAILED', 'FAILED')),
  CONSTRAINT "photo_model_notices_status_check" CHECK ("status" IN ('PENDING', 'SENT', 'SKIPPED') AND ("status" = 'PENDING') = ("handled_at" IS NULL)),
  CONSTRAINT "photo_model_notices_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "photo_model_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "photo_model_notices_asked_by_id_fkey" FOREIGN KEY ("asked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "photo_model_notices_status_created_at_idx" ON "photo_model_notices"("status", "created_at");
CREATE INDEX "photo_model_notices_run_id_idx" ON "photo_model_notices"("run_id");
CREATE INDEX "photo_model_notices_asked_by_id_idx" ON "photo_model_notices"("asked_by_id");
