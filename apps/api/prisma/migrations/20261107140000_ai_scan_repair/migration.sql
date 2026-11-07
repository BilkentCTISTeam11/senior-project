-- Additive only; apply through the normal reviewed migration process.
ALTER TABLE "assets_3d"
  ADD COLUMN "repair_source_asset_id" TEXT,
  ADD COLUMN "repair_input_hash" TEXT,
  ADD COLUMN "repair_algorithm_version" TEXT,
  ADD COLUMN "repair_strategy" TEXT,
  ADD COLUMN "repair_metadata" JSONB;

ALTER TABLE "assets_3d" ADD CONSTRAINT "assets_3d_repair_source_asset_id_fkey"
  FOREIGN KEY ("repair_source_asset_id") REFERENCES "assets_3d"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "assets_3d_repair_attempt_key"
  ON "assets_3d"("repair_source_asset_id", "repair_input_hash", "repair_algorithm_version");
