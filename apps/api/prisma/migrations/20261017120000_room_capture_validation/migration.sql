CREATE TYPE "RoomCaptureStatus" AS ENUM ('PENDING', 'VALIDATED', 'NEEDS_USER', 'REJECTED');

ALTER TABLE "rooms"
  ADD COLUMN "capture_status" "RoomCaptureStatus",
  ADD COLUMN "capture_report" JSONB;
