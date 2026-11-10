-- CV2-22 M1 (release W0a): five room types for the detector expansion (hospitality, gym, clinic, school, warehouse), appended
-- after RETAIL in that order (the public tree orders effective tags by the enum order). Forward-only; nothing in this file uses the
-- new values (PostgreSQL forbids using an enum value in the transaction that added it). The rows that carry them arrive with M2
-- (release W0b), which is a separate release.
-- INVERSE: none. Enum values cannot be dropped; they stay harmlessly. M1 alone is safe with an API image older than W0a only while no
-- categories row holds a new value. Before any API image older than W0a is deployed (and always after W0b), check
--   SELECT slug FROM categories WHERE room_types::text ~ '(HOSPITALITY|GYM|CLINIC|SCHOOL|WAREHOUSE)';
-- returns no row; if it does, run the W0b inverse first (it deletes the new leaves, so none does), then redeploy the older image.
SET LOCAL lock_timeout = '10s';

ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'HOSPITALITY';
ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'GYM';
ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'CLINIC';
ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'SCHOOL';
ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'WAREHOUSE';
