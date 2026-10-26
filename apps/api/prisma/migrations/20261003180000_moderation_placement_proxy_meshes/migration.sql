-- Faz 3 (A10/A11 product moderation, A20 Tier 1 delivery, A22 placement dictionary, A23 proxy meshes).
-- Backfills (existing data is touched):
--   * products.content_updated_at := updated_at, so existing products keep their last real change time.
--   content_version starts at 1 for every product; moderated_version starts NULL (never reviewed).
--   * placement_types gets one row per AnchorType/FixtureType value with a Turkish display name.
--   Existing products therefore all enter the A10 queue once (bulk "İncelendi" clears it).
-- Rollback: DROP the two triggers and their functions, DROP TABLE proxy_mesh_templates,
-- category_placement_rules, placement_types; DROP TYPE "ProxyMeshStatus"; DROP the six products columns,
-- the eight products columns and index, and model_requests.delivered_asset_id.

CREATE TYPE "ProxyMeshStatus" AS ENUM ('ACTIVE', 'INVALID', 'ARCHIVED');

ALTER TABLE "model_requests" ADD COLUMN     "delivered_asset_id" TEXT;

ALTER TABLE "products" ADD COLUMN     "content_updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "content_version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "moderated_version" INTEGER,
ADD COLUMN     "moderated_at" TIMESTAMP(3),
ADD COLUMN     "moderated_by_id" TEXT,
ADD COLUMN     "takedown_reason" TEXT,
ADD COLUMN     "taken_down_at" TIMESTAMP(3),
ADD COLUMN     "taken_down_by_id" TEXT;

UPDATE "products" SET "content_updated_at" = "updated_at";

-- content_updated_at / content_version follow what customers see. View and rating counters, search indexing and
-- moderation columns do not count; the vendor's edits (and image changes, below) do. The queue compares versions,
-- not times, so the API host clock and the database clock never have to agree.
CREATE FUNCTION "products_content_touch"() RETURNS trigger AS $$
BEGIN
  IF (NEW.name, NEW.description, NEW.price, NEW.currency, NEW.width, NEW.depth, NEW.height, NEW.anchor_type,
      NEW.fixture_type, NEW.materials, NEW.colours, NEW.style_tags, NEW.external_url, NEW.brand, NEW.category_id,
      NEW.status)
     IS DISTINCT FROM
     (OLD.name, OLD.description, OLD.price, OLD.currency, OLD.width, OLD.depth, OLD.height, OLD.anchor_type,
      OLD.fixture_type, OLD.materials, OLD.colours, OLD.style_tags, OLD.external_url, OLD.brand, OLD.category_id,
      OLD.status) THEN
    NEW.content_updated_at := CURRENT_TIMESTAMP;
    NEW.content_version := OLD.content_version + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "products_content_touch_trg"
  BEFORE UPDATE ON "products"
  FOR EACH ROW EXECUTE FUNCTION "products_content_touch"();

CREATE FUNCTION "product_images_content_touch"() RETURNS trigger AS $$
BEGIN
  UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1
   WHERE "id" = COALESCE(NEW."product_id", OLD."product_id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "product_images_content_touch_trg"
  AFTER INSERT OR UPDATE OR DELETE ON "product_images"
  FOR EACH ROW EXECUTE FUNCTION "product_images_content_touch"();

CREATE TABLE "placement_types" (
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "compatible_anchors" "AnchorType"[] DEFAULT ARRAY[]::"AnchorType"[],
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "placement_types_pkey" PRIMARY KEY ("kind","code"),
    CONSTRAINT "placement_types_kind_check" CHECK ("kind" IN ('anchor', 'fixture')),
    CONSTRAINT "placement_types_label_check" CHECK (char_length("label") BETWEEN 1 AND 60)
);

INSERT INTO "placement_types" ("kind", "code", "label", "compatible_anchors", "updated_at") VALUES
  ('anchor', 'FLOOR', 'Zemin', '{}', CURRENT_TIMESTAMP),
  ('anchor', 'WALL', 'Duvar', '{}', CURRENT_TIMESTAMP),
  ('anchor', 'CEILING', 'Tavan', '{}', CURRENT_TIMESTAMP),
  ('anchor', 'SURFACE', 'Yüzey', '{}', CURRENT_TIMESTAMP),
  ('fixture', 'NONE', 'Aydınlatma yok', '{FLOOR,WALL,CEILING,SURFACE}', CURRENT_TIMESTAMP),
  ('fixture', 'CHANDELIER', 'Avize', '{CEILING}', CURRENT_TIMESTAMP),
  ('fixture', 'PENDANT', 'Sarkıt', '{CEILING}', CURRENT_TIMESTAMP),
  ('fixture', 'SPOT', 'Spot', '{CEILING,WALL}', CURRENT_TIMESTAMP),
  ('fixture', 'LED_STRIP', 'LED şerit', '{WALL,CEILING,SURFACE}', CURRENT_TIMESTAMP),
  ('fixture', 'FLOOR_LAMP', 'Lambader', '{FLOOR}', CURRENT_TIMESTAMP),
  ('fixture', 'TABLE_LAMP', 'Masa lambası', '{SURFACE}', CURRENT_TIMESTAMP),
  ('fixture', 'SCONCE', 'Aplik', '{WALL}', CURRENT_TIMESTAMP);

CREATE TABLE "category_placement_rules" (
    "category_id" TEXT NOT NULL,
    "default_anchor" "AnchorType" NOT NULL,
    "default_fixture" "FixtureType" NOT NULL DEFAULT 'NONE',
    "allowed_anchors" "AnchorType"[],
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "category_placement_rules_pkey" PRIMARY KEY ("category_id"),
    CONSTRAINT "category_placement_rules_default_allowed_check" CHECK ("default_anchor" = ANY ("allowed_anchors"))
);

CREATE TABLE "proxy_mesh_templates" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category_id" TEXT,
    "glb_key" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "triangle_count" INTEGER NOT NULL,
    "bounds_width" DOUBLE PRECISION NOT NULL,
    "bounds_depth" DOUBLE PRECISION NOT NULL,
    "bounds_height" DOUBLE PRECISION NOT NULL,
    "width_min_cm" INTEGER NOT NULL,
    "width_max_cm" INTEGER NOT NULL,
    "depth_min_cm" INTEGER NOT NULL,
    "depth_max_cm" INTEGER NOT NULL,
    "height_min_cm" INTEGER NOT NULL,
    "height_max_cm" INTEGER NOT NULL,
    "anchor_type" "AnchorType" NOT NULL,
    "fixture_type" "FixtureType" NOT NULL DEFAULT 'NONE',
    "status" "ProxyMeshStatus" NOT NULL DEFAULT 'ACTIVE',
    "checks" JSONB NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proxy_mesh_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proxy_mesh_templates_ranges_check" CHECK (
      "width_min_cm" > 0 AND "width_min_cm" <= "width_max_cm" AND
      "depth_min_cm" > 0 AND "depth_min_cm" <= "depth_max_cm" AND
      "height_min_cm" > 0 AND "height_min_cm" <= "height_max_cm")
);

CREATE UNIQUE INDEX "proxy_mesh_templates_code_key" ON "proxy_mesh_templates"("code");
CREATE UNIQUE INDEX "proxy_mesh_templates_glb_key_key" ON "proxy_mesh_templates"("glb_key");
CREATE INDEX "proxy_mesh_templates_status_category_id_idx" ON "proxy_mesh_templates"("status", "category_id");
CREATE UNIQUE INDEX "model_requests_delivered_asset_id_key" ON "model_requests"("delivered_asset_id");
CREATE INDEX "products_status_content_updated_at_idx" ON "products"("status", "content_updated_at");

ALTER TABLE "category_placement_rules" ADD CONSTRAINT "category_placement_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "proxy_mesh_templates" ADD CONSTRAINT "proxy_mesh_templates_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
