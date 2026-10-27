-- CV2-03c: admit nonpublic SURFACE metadata drafts. One transactional DDL change (the whole script runs as a single
-- implicit transaction; lock/statement timeouts are local to it).
--
-- Replaces the closed 03a gate `products_kind_admission` only after every replacement constraint, association
-- trigger and content trigger exists in the same transaction, so there is no unconstrained interval:
--   * SURFACE rows can only be DRAFT (live) or DELETED (soft-deleted): products_surface_publication_closed.
--   * SURFACE rows have no geometry, no bundle flag, TRY currency and no unit inventory.
--   * OBJECT rows must keep positive finite dimensions plus anchor/fixture (products_kind_shape).
--   * assets_3d / model_requests / product_variants / bundle_members can only reference OBJECT products.
--   * every SURFACE has exactly one product_surface_profiles row and no OBJECT has one (deferred constraint triggers).
-- Existing rows, ids, timestamps, content/moderation versions and relations are not touched: there is no UPDATE.
--
-- Preflight (twice, the second time under the table locks) STOPS the migration instead of repairing data: an
-- unexpected SURFACE row, an OBJECT with a missing/nonpositive/nonfinite dimension or a broken association must be
-- handled by a separately reviewed repair, never silently coerced here.
--
-- Rollback is fail-closed operationally (disable the surface routes; keep every constraint). Do not reinstall the
-- OBJECT-only gate or the NOT NULL columns while surface drafts exist: that needs a reviewed preservation plan.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE FUNCTION "surface_admission_preflight"() RETURNS void AS $$
DECLARE
  enum_labels text[];
  bad bigint;
BEGIN
  SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) INTO enum_labels
    FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ProductKind';
  IF enum_labels IS DISTINCT FROM ARRAY['OBJECT', 'SURFACE'] THEN
    RAISE EXCEPTION 'surface_draft_admission preflight: unexpected ProductKind enum %', enum_labels;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.products'::regclass AND conname = 'products_kind_admission' AND convalidated) THEN
    RAISE EXCEPTION 'surface_draft_admission preflight: closed gate products_kind_admission is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.products'::regclass AND tgname = 'products_kind_immutable_trg' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'surface_draft_admission preflight: products_kind_immutable_trg is missing';
  END IF;
  SELECT count(*) INTO bad FROM products WHERE kind <> 'OBJECT';
  IF bad > 0 THEN
    RAISE EXCEPTION 'surface_draft_admission preflight: % unexpected non-OBJECT product row(s); ids: %', bad,
      (SELECT string_agg(id, ',') FROM (SELECT id FROM products WHERE kind <> 'OBJECT' ORDER BY id LIMIT 20) s);
  END IF;
  SELECT count(*) INTO bad FROM products
   WHERE NOT (width > 0 AND depth > 0 AND height > 0
     AND width < 'Infinity'::float8 AND depth < 'Infinity'::float8 AND height < 'Infinity'::float8);
  IF bad > 0 THEN
    RAISE EXCEPTION 'surface_draft_admission preflight: % OBJECT product(s) without positive finite dimensions; ids: %', bad,
      (SELECT string_agg(id, ',') FROM (SELECT id FROM products
        WHERE NOT (width > 0 AND depth > 0 AND height > 0
          AND width < 'Infinity'::float8 AND depth < 'Infinity'::float8 AND height < 'Infinity'::float8) ORDER BY id LIMIT 20) s);
  END IF;
  SELECT count(*) INTO bad FROM products WHERE anchor_type IS NULL OR fixture_type IS NULL;
  IF bad > 0 THEN
    RAISE EXCEPTION 'surface_draft_admission preflight: % product(s) without anchor/fixture', bad;
  END IF;
  SELECT (SELECT count(*) FROM assets_3d a JOIN products p ON p.id = a.product_id WHERE p.kind <> 'OBJECT')
       + (SELECT count(*) FROM model_requests r JOIN products p ON p.id = r.product_id WHERE p.kind <> 'OBJECT')
       + (SELECT count(*) FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.kind <> 'OBJECT')
       + (SELECT count(*) FROM bundle_members b JOIN products p ON p.id IN (b.bundle_product_id, b.member_product_id) WHERE p.kind <> 'OBJECT')
    INTO bad;
  IF bad > 0 THEN
    RAISE EXCEPTION 'surface_draft_admission preflight: % association(s) point at a non-OBJECT product', bad;
  END IF;
END;
$$ LANGUAGE plpgsql;

SELECT "surface_admission_preflight"();

-- Same acquisition order as the promotion paths (product, asset, request); nothing else takes these together.
LOCK TABLE "products" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "assets_3d", "model_requests", "product_variants", "bundle_members" IN SHARE ROW EXCLUSIVE MODE;

SELECT "surface_admission_preflight"();
DROP FUNCTION "surface_admission_preflight"();

-- ───────────────────────── profile storage ─────────────────────────
CREATE TYPE "SurfaceTarget" AS ENUM ('FLOOR', 'WALL', 'CEILING');

CREATE TABLE "product_surface_profiles" (
    "product_id" TEXT NOT NULL,
    "targets" "SurfaceTarget"[] NOT NULL,

    CONSTRAINT "product_surface_profiles_pkey" PRIMARY KEY ("product_id"),
    CONSTRAINT "product_surface_profiles_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- Nonempty unique one-dimensional subset without NULL elements. Explicit branches: a NULL result would pass a CHECK.
    CONSTRAINT "surface_profile_targets_valid" CHECK (COALESCE(
      array_ndims("targets") = 1 AND array_lower("targets", 1) = 1 AND array_position("targets", NULL) IS NULL AND (
        cardinality("targets") = 1
        OR (cardinality("targets") = 2 AND "targets"[1] <> "targets"[2])
        OR (cardinality("targets") = 3 AND "targets"[1] <> "targets"[2] AND "targets"[1] <> "targets"[3] AND "targets"[2] <> "targets"[3])
      ), false))
);

-- ───────────────────────── product shape / publication ─────────────────────────
ALTER TABLE "products"
  ALTER COLUMN "width" DROP NOT NULL,
  ALTER COLUMN "depth" DROP NOT NULL,
  ALTER COLUMN "height" DROP NOT NULL,
  ALTER COLUMN "anchor_type" DROP NOT NULL,
  ALTER COLUMN "fixture_type" DROP NOT NULL;

-- Explicit IS NOT NULL / IS NULL branches; NaN and +/-Infinity fail the OBJECT numeric branch.
ALTER TABLE "products" ADD CONSTRAINT "products_kind_shape" CHECK (
  ("kind" = 'OBJECT'::"ProductKind"
    AND "width" IS NOT NULL AND "depth" IS NOT NULL AND "height" IS NOT NULL
    AND "anchor_type" IS NOT NULL AND "fixture_type" IS NOT NULL
    AND "width" > 0 AND "depth" > 0 AND "height" > 0
    AND "width" < 'Infinity'::float8 AND "depth" < 'Infinity'::float8 AND "height" < 'Infinity'::float8)
  OR
  ("kind" = 'SURFACE'::"ProductKind"
    AND "width" IS NULL AND "depth" IS NULL AND "height" IS NULL
    AND "anchor_type" IS NULL AND "fixture_type" IS NULL
    AND "is_bundle" = false)
);

-- Publication stays closed even for an internal writer that bypasses HTTP. Soft-deleted rows keep every check.
ALTER TABLE "products" ADD CONSTRAINT "products_surface_publication_closed" CHECK (
  "kind" <> 'SURFACE'::"ProductKind"
  OR ("status" = 'DRAFT'::"ProductStatus" AND "deleted_at" IS NULL)
  OR ("status" = 'DELETED'::"ProductStatus" AND "deleted_at" IS NOT NULL)
);

-- Price stays Decimal(12,2) per square metre (derived unit); pack/unit inventory is not area inventory.
ALTER TABLE "products" ADD CONSTRAINT "products_surface_commercial" CHECK (
  "kind" <> 'SURFACE'::"ProductKind"
  OR ("currency" = 'TRY' AND "price" >= 0 AND "price" <> 'NaN'::numeric AND "price" < 'Infinity'::numeric
      AND "stock" IS NULL AND "min_stock" IS NULL AND "lead_time_days" IS NULL)
);

-- ───────────────────────── authoritative associations ─────────────────────────
-- Kind is immutable, so a plain read suffices (no new product lock, no child -> parent lock inversion in the
-- reviewed promotion paths). A missing parent keeps the foreign-key failure.
CREATE FUNCTION "require_object_product_parent"() RETURNS trigger AS $$
DECLARE
  parent_ids text[];
  parent_id text;
  parent_kind "ProductKind";
  constraint_name text := TG_ARGV[0];
BEGIN
  IF TG_TABLE_NAME = 'bundle_members' THEN
    parent_ids := ARRAY[NEW.bundle_product_id, NEW.member_product_id];
  ELSE
    parent_ids := ARRAY[NEW.product_id];
  END IF;
  FOREACH parent_id IN ARRAY parent_ids LOOP
    SELECT kind INTO parent_kind FROM products WHERE id = parent_id;
    IF FOUND AND parent_kind <> 'OBJECT' THEN
      RAISE EXCEPTION 'Only OBJECT products can be referenced by %', TG_TABLE_NAME
        USING ERRCODE = '23514', CONSTRAINT = constraint_name, TABLE = TG_TABLE_NAME;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "assets_3d_object_parent_ins" BEFORE INSERT ON "assets_3d"
  FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('assets_3d_object_parent');
CREATE TRIGGER "assets_3d_object_parent_upd" BEFORE UPDATE OF "product_id" ON "assets_3d"
  FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id")
  EXECUTE FUNCTION "require_object_product_parent"('assets_3d_object_parent');
CREATE TRIGGER "model_requests_object_parent_ins" BEFORE INSERT ON "model_requests"
  FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('model_requests_object_parent');
CREATE TRIGGER "model_requests_object_parent_upd" BEFORE UPDATE OF "product_id" ON "model_requests"
  FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id")
  EXECUTE FUNCTION "require_object_product_parent"('model_requests_object_parent');
CREATE TRIGGER "product_variants_object_parent_ins" BEFORE INSERT ON "product_variants"
  FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('product_variants_object_parent');
CREATE TRIGGER "product_variants_object_parent_upd" BEFORE UPDATE OF "product_id" ON "product_variants"
  FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id")
  EXECUTE FUNCTION "require_object_product_parent"('product_variants_object_parent');
CREATE TRIGGER "bundle_members_object_parents_ins" BEFORE INSERT ON "bundle_members"
  FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('bundle_members_object_parents');
CREATE TRIGGER "bundle_members_object_parents_upd" BEFORE UPDATE OF "bundle_product_id", "member_product_id" ON "bundle_members"
  FOR EACH ROW WHEN (NEW."bundle_product_id" IS DISTINCT FROM OLD."bundle_product_id" OR NEW."member_product_id" IS DISTINCT FROM OLD."member_product_id")
  EXECUTE FUNCTION "require_object_product_parent"('bundle_members_object_parents');

-- ───────────────────────── profile <-> kind constraint triggers ─────────────────────────
-- At commit a surviving SURFACE has its profile and a surviving OBJECT has none. The check follows rows that were
-- hard-deleted in the same transaction (cascade) by looking the product up again.
CREATE FUNCTION "product_surface_profile_consistency"() RETURNS trigger AS $$
DECLARE
  pids text[] := ARRAY[]::text[];
  pid text;
  pkind "ProductKind";
  has_profile boolean;
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    pids := ARRAY[NEW.id];
  ELSIF TG_OP = 'INSERT' THEN
    pids := ARRAY[NEW.product_id];
  ELSIF TG_OP = 'DELETE' THEN
    pids := ARRAY[OLD.product_id];
  ELSE
    pids := ARRAY[NEW.product_id, OLD.product_id];
  END IF;
  FOREACH pid IN ARRAY pids LOOP
    SELECT kind INTO pkind FROM products WHERE id = pid;
    IF NOT FOUND THEN CONTINUE; END IF;
    has_profile := EXISTS (SELECT 1 FROM product_surface_profiles WHERE product_id = pid);
    IF pkind = 'SURFACE' AND NOT has_profile THEN
      RAISE EXCEPTION 'A SURFACE product requires exactly one surface profile'
        USING ERRCODE = '23514', CONSTRAINT = 'product_surface_profile_required', TABLE = 'product_surface_profiles';
    ELSIF pkind = 'OBJECT' AND has_profile THEN
      RAISE EXCEPTION 'An OBJECT product cannot have a surface profile'
        USING ERRCODE = '23514', CONSTRAINT = 'product_surface_profile_object_forbidden', TABLE = 'product_surface_profiles';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "products_surface_profile_consistency_trg"
  AFTER INSERT OR UPDATE OF "kind" ON "products"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "product_surface_profile_consistency"();
CREATE CONSTRAINT TRIGGER "product_surface_profiles_consistency_trg"
  AFTER INSERT OR UPDATE OR DELETE ON "product_surface_profiles"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "product_surface_profile_consistency"();

-- A profile never moves between products.
CREATE FUNCTION "product_surface_profiles_parent_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    RAISE EXCEPTION 'A surface profile cannot change its product'
      USING ERRCODE = '23514', CONSTRAINT = 'product_surface_profiles_parent_immutable', TABLE = 'product_surface_profiles';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "product_surface_profiles_parent_immutable_trg"
  BEFORE UPDATE OF "product_id" ON "product_surface_profiles"
  FOR EACH ROW EXECUTE FUNCTION "product_surface_profiles_parent_immutable"();

-- Immediate guard: deleting a profile while its product still exists is refused outright, so DELETE + INSERT
-- replacement cannot dodge the content-version invalidation. Cascading from a hard-deleted parent is allowed
-- because the parent row is already gone when the cascade runs.
CREATE FUNCTION "product_surface_profiles_delete_guard"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM products WHERE id = OLD.product_id) THEN
    RAISE EXCEPTION 'A surface profile cannot be deleted while its product exists'
      USING ERRCODE = '23514', CONSTRAINT = 'product_surface_profiles_delete_guard', TABLE = 'product_surface_profiles';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "product_surface_profiles_delete_guard_trg"
  BEFORE DELETE ON "product_surface_profiles"
  FOR EACH ROW EXECUTE FUNCTION "product_surface_profiles_delete_guard"();

-- ───────────────────────── content version ─────────────────────────
-- Initial profile INSERT shares the new product's version 1. Only an actual targets change invalidates review.
CREATE FUNCTION "surface_profile_content_touch"() RETURNS trigger AS $$
BEGIN
  IF NEW."targets" IS DISTINCT FROM OLD."targets" THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1
     WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "surface_profile_content_touch_trg"
  AFTER UPDATE ON "product_surface_profiles"
  FOR EACH ROW EXECUTE FUNCTION "surface_profile_content_touch"();

-- Same comparison as migration 20261003180000 for OBJECT; SKU is editable customer-visible metadata for SURFACE only.
CREATE OR REPLACE FUNCTION "products_content_touch"() RETURNS trigger AS $$
BEGIN
  IF (NEW.name, NEW.description, NEW.price, NEW.currency, NEW.width, NEW.depth, NEW.height, NEW.anchor_type,
      NEW.fixture_type, NEW.materials, NEW.colours, NEW.style_tags, NEW.external_url, NEW.brand, NEW.category_id,
      NEW.status)
     IS DISTINCT FROM
     (OLD.name, OLD.description, OLD.price, OLD.currency, OLD.width, OLD.depth, OLD.height, OLD.anchor_type,
      OLD.fixture_type, OLD.materials, OLD.colours, OLD.style_tags, OLD.external_url, OLD.brand, OLD.category_id,
      OLD.status)
     OR (NEW.kind = 'SURFACE' AND NEW.sku IS DISTINCT FROM OLD.sku) THEN
    NEW.content_updated_at := CURRENT_TIMESTAMP;
    NEW.content_version := OLD.content_version + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ───────────────────────── gate replacement ─────────────────────────
-- Last: every replacement above is in force before the OBJECT-only gate goes (and the whole script is atomic).
ALTER TABLE "products" DROP CONSTRAINT "products_kind_admission";
