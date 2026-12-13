-- OC-10a part 10, review M2, M4 and minor 1: one row per accept of a photo-model version (= per asset it makes).
-- Additive: one table, no change to an existing table. Locks: the foreign keys take a brief SHARE ROW EXCLUSIVE lock on
-- products, photo_model_runs, photo_model_versions, assets_3d and users (lock_timeout bounds it). Deploy off-peak.
--
-- Why a table and not `assets_3d.repair_metadata` (the repair children's outbox): the raw key must be recorded BEFORE the
-- copy is written and before any asset row exists (M4: an orphan copy after a crash between the put and the commit must be
-- findable), each asset keeps its own acceptance record (minor 1: re-accepting a version unlinks the earlier asset from the
-- version), and a non-null `repair_metadata` makes the asset routes show a `repairReview` block and is read by the judge.
--
--   state COPYING           the row is written, the copy may be in storage, no asset exists yet (a crash leaves it here:
--                           the accept sweep deletes the copy after a bound);
--         ENQUEUE_PENDING   the asset exists (same transaction as the accept), process-asset not yet confirmed queued;
--         ENQUEUED          the job was queued;
--         ABANDONED         the accept was refused, its enqueue failed for good, or its copy was orphaned.
--   files_deleted_at        the raw copy and the processed files of a non-VALIDATED asset were deleted (M4).
--   enqueue_since, job_id   when the current wait for a confirmed process-asset job began (the accept's commit, or an
--                           admin's retry of the asset) and that job's id; the sweep's re-send uses the id and its two
--                           bounds count from the time (after f4e04259: a retry whose enqueue and put-back both failed).
--   updated_at              the row's last change; also the moment its product or asset row was deleted (the trigger
--                           below), from which the sweep's delete grace counts; and the sweep's claim of its files.
-- Reviewed rollback: prisma/rollbacks/20261213110500_photo_model_accepts.sql.
SET LOCAL lock_timeout = '10s';

-- Delete rules: nothing that owns the row's files may take the row with it. A hard product delete (or an asset delete) leaves
-- the row with its raw key and `asset_ref` (the asset's id as plain text), so the accept sweep still deletes the raw copy and
-- `products/<id>/assets/<asset_ref>.*` (the product's id is in the raw key). Hence SET NULL everywhere, never CASCADE.
CREATE TABLE "photo_model_accepts" (
    "id" TEXT NOT NULL,
    "product_id" TEXT,
    "run_id" TEXT,
    "version_id" TEXT,
    "asset_id" TEXT,
    "asset_ref" TEXT,
    "raw_key" TEXT NOT NULL,
    "accepted_by_id" TEXT,
    "acceptance" JSONB,
    "state" TEXT NOT NULL DEFAULT 'COPYING',
    "enqueue_tries" INTEGER NOT NULL DEFAULT 0,
    "enqueue_after" TIMESTAMP(3),
    "enqueue_since" TIMESTAMP(3),
    "job_id" TEXT,
    "files_deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_model_accepts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "photo_model_accepts_state_check" CHECK ("state" IN ('COPYING', 'ENQUEUE_PENDING', 'ENQUEUED', 'ABANDONED')),
    -- The upload's key scheme for the product's raw files (asset-intake.ts `putRawModel`), a GLB.
    CONSTRAINT "photo_model_accepts_raw_key_check" CHECK (("product_id" IS NULL OR starts_with("raw_key", 'products/' || "product_id" || '/raw/'))
        AND "raw_key" ~ '^products/[^/]+/raw/[0-9a-z]+-[0-9a-f]{12}\.glb$'),
    -- A COPYING row has no asset yet; from ENQUEUE_PENDING on `asset_ref` names it for good (`asset_id` goes NULL with the asset).
    CONSTRAINT "photo_model_accepts_asset_check" CHECK (("state" <> 'COPYING' OR ("asset_id" IS NULL AND "asset_ref" IS NULL))
        AND ("asset_id" IS NULL OR "asset_ref" = "asset_id")),
    CONSTRAINT "photo_model_accepts_acceptance_check" CHECK ("acceptance" IS NULL OR jsonb_typeof("acceptance") = 'object'),
    CONSTRAINT "photo_model_accepts_enqueue_check" CHECK ("enqueue_tries" BETWEEN 0 AND 10),
    -- A wait for a confirmed enqueue knows when it began and which job it waits for (the re-send uses that job id).
    CONSTRAINT "photo_model_accepts_outbox_check" CHECK ("state" <> 'ENQUEUE_PENDING' OR ("enqueue_since" IS NOT NULL AND "job_id" IS NOT NULL))
);

CREATE UNIQUE INDEX "photo_model_accepts_asset_id_key" ON "photo_model_accepts"("asset_id");
CREATE UNIQUE INDEX "photo_model_accepts_raw_key_key" ON "photo_model_accepts"("raw_key");
CREATE INDEX "photo_model_accepts_run_id_idx" ON "photo_model_accepts"("run_id");
CREATE INDEX "photo_model_accepts_product_id_idx" ON "photo_model_accepts"("product_id");
CREATE INDEX "photo_model_accepts_version_id_idx" ON "photo_model_accepts"("version_id");
CREATE INDEX "photo_model_accepts_accepted_by_id_idx" ON "photo_model_accepts"("accepted_by_id");
-- The accept sweep's work: rows whose files may still exist.
CREATE INDEX "photo_model_accepts_open_idx" ON "photo_model_accepts"("updated_at") WHERE "files_deleted_at" IS NULL;

ALTER TABLE "photo_model_accepts" ADD CONSTRAINT "photo_model_accepts_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "photo_model_accepts" ADD CONSTRAINT "photo_model_accepts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "photo_model_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "photo_model_accepts" ADD CONSTRAINT "photo_model_accepts_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "photo_model_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "photo_model_accepts" ADD CONSTRAINT "photo_model_accepts_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets_3d"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "photo_model_accepts" ADD CONSTRAINT "photo_model_accepts_accepted_by_id_fkey" FOREIGN KEY ("accepted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Review of 82ad7418 (m6): a delete of the product or the asset empties `product_id` / `asset_id` here (SET NULL above), but
-- would leave `updated_at` at the row's last change, so the accept sweep's delete grace would count from the accept, not
-- from the delete (a worker still in process-asset may write the derivatives after it). The referential action is an
-- UPDATE of this table, so this row trigger fires for it and stamps the moment. `updated_at` is set only when one of the two
-- goes from a value to NULL; any other update keeps what its statement wrote.
CREATE FUNCTION "photo_model_accepts_detached"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD."product_id" IS NOT NULL AND NEW."product_id" IS NULL) OR (OLD."asset_id" IS NOT NULL AND NEW."asset_id" IS NULL) THEN
    NEW."updated_at" := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "photo_model_accepts_detached" BEFORE UPDATE ON "photo_model_accepts" FOR EACH ROW EXECUTE FUNCTION "photo_model_accepts_detached"();

-- Backfill: every version accepted before this migration has its asset row; its record and raw key come from there. A raw
-- key that does not have the scheme's shape (none should exist) is left out rather than failing the migration.
-- Review of 82ad7418 (m5): this backfill covers only assets a version still names (an asset whose version was accepted again
-- is left out) and records them as ENQUEUED (an asset still PENDING is then never re-sent by the accept sweep). That is
-- deliberate and harmless: part 10 (0f0d5682) was never deployed anywhere, so no production database holds an accepted
-- photo model before this migration; it is expected to insert no row. (On a development database with older accepts, an
-- asset still PENDING after it is not re-sent: fail it by hand and accept the version again.)
INSERT INTO "photo_model_accepts" ("id", "product_id", "run_id", "version_id", "asset_id", "asset_ref", "raw_key", "accepted_by_id", "acceptance", "state",
  "enqueue_since", "job_id", "created_at", "updated_at")
SELECT gen_random_uuid()::text, a."product_id", v."run_id", v."id", a."id", a."id", a."raw_object_key", v."accepted_by_id", v."acceptance", 'ENQUEUED',
       COALESCE(v."accepted_at", a."created_at"), 'asset-' || a."id", COALESCE(v."accepted_at", a."created_at"), now()
FROM "photo_model_versions" v JOIN "assets_3d" a ON a."id" = v."asset_id"
WHERE a."tier"::text = 'TIER3_PHOTO_MODEL' AND a."raw_object_key" ~ ('^products/' || a."product_id" || '/raw/[0-9a-z]+-[0-9a-f]{12}\.glb$');
