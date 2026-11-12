-- M9-1b3: object crops of ROOM_DETECTOR test accounts (CON-12 test exception). Additive: an empty table, written only by the
-- crop upload endpoint. The JPEGs live in the private bucket; a row exists only while its object does.
CREATE TABLE "room_object_crops" (
    "id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "object_ref" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "azimuth_bin" INTEGER NOT NULL,
    "storage_key" TEXT NOT NULL,
    "meta" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_object_crops_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_object_crops_object_ref_format" CHECK ("object_ref" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    CONSTRAINT "room_object_crops_index_range" CHECK ("index" BETWEEN 0 AND 7),
    CONSTRAINT "room_object_crops_azimuth_bin_range" CHECK ("azimuth_bin" BETWEEN 0 AND 7),
    CONSTRAINT "room_object_crops_sha256_format" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "room_object_crops_bytes_range" CHECK ("bytes" > 0 AND "bytes" <= 204800),
    CONSTRAINT "room_object_crops_size_positive" CHECK ("width" > 0 AND "height" > 0),
    CONSTRAINT "room_object_crops_storage_key_shape" CHECK (
      "storage_key" = 'u/' || "user_id" || '/rooms/' || "room_id" || '/crops/' || "object_ref" || '/' || "index" || '.jpg')
);

CREATE UNIQUE INDEX "room_object_crops_storage_key_key" ON "room_object_crops"("storage_key");
CREATE UNIQUE INDEX "room_object_crops_room_id_object_ref_index_key" ON "room_object_crops"("room_id", "object_ref", "index");
CREATE INDEX "room_object_crops_user_id_idx" ON "room_object_crops"("user_id");
CREATE INDEX "room_object_crops_created_at_idx" ON "room_object_crops"("created_at");

ALTER TABLE "room_object_crops" ADD CONSTRAINT "room_object_crops_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "room_object_crops" ADD CONSTRAINT "room_object_crops_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
