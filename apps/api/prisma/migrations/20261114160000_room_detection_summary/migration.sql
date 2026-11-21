-- M9-4 P3 (docs/tasks/mobile/M9-4-P3-surface-lights-spec.md section 2): the capture-time lane summary of a scanned room (item sizes and, for
-- an item resting on a RoomPlan carrier, the carrier id plus a carrier-local offset). Additive and nullable; it lives next to `document`, not in it,
-- so it is not part of `md5(document::text)`, any API response, a copy or a design. Written only by the capture transaction, read by the matcher worker
-- (infra/matcher-db-role.sql), set to NULL when the room is deleted, the account is deleted or ROOM_DETECTOR is removed.
-- Deploy order: this migration (room-match flag off), then infra/matcher-db-role.sql, then the worker.
-- Audit 2026-11-15 S2: a migration is one transaction, and ADD COLUMN takes ACCESS EXCLUSIVE on `rooms` until it commits: bounded wait for the lock, and no table scan under
-- it. The constraint is added NOT VALID here (enforced for every new write at once, no scan) and validated by the next migration (20261114160100), which takes only
-- SHARE UPDATE EXCLUSIVE (reads and writes go on).
SET LOCAL lock_timeout = '10s';
ALTER TABLE "rooms" ADD COLUMN "detection_summary" JSONB;

-- 16 KB of jsonb text at most (the pattern of room_match_runs.proposal); octet_length, not pg_column_size (that measures the compressed size).
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_detection_summary_size_check" CHECK ("detection_summary" IS NULL OR octet_length("detection_summary"::text) <= 16384) NOT VALID;
