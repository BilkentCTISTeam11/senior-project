-- OC-30 step 1 (docs/tasks/capture/OC-30-general-architecture-plan.md, step 1 spec S2/A6/A15): the material library's rows.
--
-- Additive: a new table, no change to an existing one. Code from before this migration never names it.
-- LIVE SCHEMA CHANGE (decision D16): the next deploy of a branch carrying this migration applies it; the owner's go and a
-- manual backup come first. On the test stack it is applied only through scripts/matlib-migrate-test.ts (oc_test_oc27).

-- CreateTable
CREATE TABLE "library_material" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "library_version" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "source_asset_id" TEXT,
    "source_url" TEXT,
    "licence_id" TEXT NOT NULL,
    "licence_url" TEXT NOT NULL,
    "licence_page_sha256" TEXT,
    "licence_fetched_at" TIMESTAMPTZ,
    "author" TEXT NOT NULL,
    "changes" TEXT NOT NULL,
    "file_shas" JSONB NOT NULL,
    "derived_from" TEXT,
    "class" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "name_tr" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "tags" TEXT[],
    "colour_lab" DOUBLE PRECISION[],
    "contrast" DOUBLE PRECISION,
    "anisotropy" DOUBLE PRECISION,
    "grain_angle_deg" DOUBLE PRECISION,
    "features" JSONB NOT NULL,
    "repeat_width_mm" DOUBLE PRECISION NOT NULL,
    "repeat_height_mm" DOUBLE PRECISION NOT NULL,
    "scale_estimated" BOOLEAN NOT NULL,
    "tint_mode" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "maps" JSONB NOT NULL,
    "master_keys" JSONB NOT NULL,
    "thumb_key" TEXT,
    "sphere_key" TEXT,
    "level" TEXT NOT NULL DEFAULT 'INGESTED',
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "hidden_reason" TEXT,
    "ai_pickable" BOOLEAN NOT NULL DEFAULT false,
    "duplicate_of_id" TEXT,
    "variation_group" TEXT,
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "library_material_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "library_material_library_version_idx" ON "library_material"("library_version");

-- CreateIndex
CREATE INDEX "library_material_class_family_idx" ON "library_material"("class", "family");

-- CreateIndex
CREATE INDEX "library_material_source_source_asset_id_idx" ON "library_material"("source", "source_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_material_slug_revision_key" ON "library_material"("slug", "revision");


-- Only an admin-reviewed material may be picked by the AI (D4).
ALTER TABLE "library_material" ADD CONSTRAINT "library_material_ai_pickable_reviewed" CHECK (NOT "ai_pickable" OR "level" = 'REVIEWED');
