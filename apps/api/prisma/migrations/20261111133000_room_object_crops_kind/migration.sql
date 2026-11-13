-- M9-1c2: a second crop kind. MATCH (default, the existing catalogue-match crops) and GEN (full-room generation photos: up to
-- 4 per object, 1 MB each, stored as gen-<index>.jpg). Additive for MATCH rows: every existing row becomes MATCH and still
-- satisfies the (unchanged) MATCH checks. Constraint and index swap run in this one transaction (Prisma wraps the file).
ALTER TABLE "room_object_crops" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'MATCH';
ALTER TABLE "room_object_crops" ADD CONSTRAINT "room_object_crops_kind_values" CHECK ("kind" IN ('MATCH', 'GEN'));

ALTER TABLE "room_object_crops" DROP CONSTRAINT "room_object_crops_index_range";
ALTER TABLE "room_object_crops" DROP CONSTRAINT "room_object_crops_azimuth_bin_range";
ALTER TABLE "room_object_crops" DROP CONSTRAINT "room_object_crops_bytes_range";
ALTER TABLE "room_object_crops" DROP CONSTRAINT "room_object_crops_storage_key_shape";

ALTER TABLE "room_object_crops" ADD CONSTRAINT "room_object_crops_index_range" CHECK (
  ("kind" = 'MATCH' AND "index" BETWEEN 0 AND 7) OR ("kind" = 'GEN' AND "index" BETWEEN 0 AND 3));
ALTER TABLE "room_object_crops" ADD CONSTRAINT "room_object_crops_azimuth_bin_range" CHECK (
  ("kind" = 'MATCH' AND "azimuth_bin" BETWEEN 0 AND 7) OR ("kind" = 'GEN' AND "azimuth_bin" BETWEEN 0 AND 3));
ALTER TABLE "room_object_crops" ADD CONSTRAINT "room_object_crops_bytes_range" CHECK (
  "bytes" > 0 AND (("kind" = 'MATCH' AND "bytes" <= 204800) OR ("kind" = 'GEN' AND "bytes" <= 1048576)));
ALTER TABLE "room_object_crops" ADD CONSTRAINT "room_object_crops_storage_key_shape" CHECK (
  ("kind" = 'MATCH' AND "storage_key" = 'u/' || "user_id" || '/rooms/' || "room_id" || '/crops/' || "object_ref" || '/' || "index" || '.jpg')
  OR ("kind" = 'GEN' AND "storage_key" = 'u/' || "user_id" || '/rooms/' || "room_id" || '/crops/' || "object_ref" || '/gen-' || "index" || '.jpg'));

DROP INDEX "room_object_crops_room_id_object_ref_index_key";
CREATE UNIQUE INDEX "room_object_crops_room_id_object_ref_kind_index_key" ON "room_object_crops"("room_id", "object_ref", "kind", "index");
