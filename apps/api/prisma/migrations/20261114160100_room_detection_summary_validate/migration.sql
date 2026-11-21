-- Audit 2026-11-15 S2: the table scan of the 16 KB CHECK of `rooms.detection_summary` in a migration of its own, so it does not run under the ACCESS EXCLUSIVE lock that
-- 20261114160000 took for ADD COLUMN (that lock is released when its transaction commits). VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE: reads and writes continue.
SET LOCAL lock_timeout = '10s';
ALTER TABLE "rooms" VALIDATE CONSTRAINT "rooms_detection_summary_size_check";
