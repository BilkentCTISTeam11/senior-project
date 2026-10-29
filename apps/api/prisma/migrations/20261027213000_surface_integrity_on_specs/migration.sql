-- CV2-03r: integrity rules for the surface and opening product model that main's PR #25 introduced
-- (migration 20261011173430). This migration is incremental on top of it: it creates no type, column or table of #25.
-- It replaces the earlier 03a/03c migrations (which created a parallel model and collided with #25); those never reached
-- the live database. Order: preflight (read-only, fail-closed) -> locks -> preflight again -> DDL. It never repairs data.
--
-- Local inverse (documentation only; a deployed rollback is forward-only): drop the named triggers
-- (products_kind_immutable_trg, assets_3d_object_parent_*, model_requests_object_parent_*, bundle_members_object_parents_*,
-- product_opening_spec_object_only_*, products_surface_spec_consistency_trg, product_surface_specs_consistency_trg,
-- product_surface_specs_parent_immutable_trg, surface_spec_content_touch_trg, product_surface_specs_delete_guard_trg), then the
-- functions with the same names and the constraints products_dims_positive_finite, products_surface_not_bundle,
-- products_surface_commercial, surface_spec_targets_valid, surface_spec_ranges, surface_spec_paint_shape.

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE FUNCTION "surface_integrity_preflight"() RETURNS void AS $$
DECLARE
  bad bigint;
  ids text;
BEGIN
  IF (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ProductKind') IS DISTINCT FROM ARRAY['OBJECT','SURFACE'] THEN
    RAISE EXCEPTION 'surface_integrity preflight: unexpected ProductKind labels (expected OBJECT, SURFACE)';
  END IF;
  IF to_regclass('public.product_surface_specs') IS NULL OR to_regclass('public.product_opening_specs') IS NULL THEN
    RAISE EXCEPTION 'surface_integrity preflight: product_surface_specs / product_opening_specs are missing (migration 20261011173430 not applied)';
  END IF;

  SELECT count(*), string_agg(id, ', ') FILTER (WHERE rn <= 20) INTO bad, ids FROM (
    SELECT id, row_number() OVER (ORDER BY id) rn FROM products
    WHERE NOT (width > 0 AND depth > 0 AND height > 0 AND width < 'Infinity'::float8 AND depth < 'Infinity'::float8 AND height < 'Infinity'::float8)) x;
  IF bad > 0 THEN RAISE EXCEPTION 'surface_integrity preflight: % product(s) without positive finite dimensions (first ids: %)', bad, ids; END IF;

  SELECT count(*), string_agg(id, ', ') FILTER (WHERE rn <= 20) INTO bad, ids FROM (
    SELECT p.id, row_number() OVER (ORDER BY p.id) rn FROM products p
    WHERE (p.kind = 'SURFACE') <> EXISTS (SELECT 1 FROM product_surface_specs s WHERE s.product_id = p.id)) x;
  IF bad > 0 THEN RAISE EXCEPTION 'surface_integrity preflight: % product(s) whose kind disagrees with their surface spec (first ids: %)', bad, ids; END IF;

  SELECT count(*), string_agg(id, ', ') FILTER (WHERE rn <= 20) INTO bad, ids FROM (
    SELECT id, row_number() OVER (ORDER BY id) rn FROM products
    WHERE kind = 'SURFACE' AND (is_bundle OR currency <> 'TRY' OR stock IS NOT NULL OR min_stock IS NOT NULL OR lead_time_days IS NOT NULL
      OR price < 0 OR price = 'NaN'::numeric OR price = 'Infinity'::numeric)) x;
  IF bad > 0 THEN RAISE EXCEPTION 'surface_integrity preflight: % SURFACE product(s) violate the commercial shape: bundle, non-TRY currency, stock/lead time or an invalid price (first ids: %)', bad, ids; END IF;

  SELECT count(*), string_agg(pid, ', ') FILTER (WHERE rn <= 20) INTO bad, ids FROM (
    SELECT pid, row_number() OVER (ORDER BY pid) rn FROM (
      SELECT a.product_id AS pid FROM assets_3d a JOIN products p ON p.id = a.product_id WHERE p.kind <> 'OBJECT'
      UNION ALL SELECT r.product_id FROM model_requests r JOIN products p ON p.id = r.product_id WHERE p.kind <> 'OBJECT'
      UNION ALL SELECT p.id FROM bundle_members b JOIN products p ON p.id IN (b.bundle_product_id, b.member_product_id) WHERE p.kind <> 'OBJECT') u) x;
  IF bad > 0 THEN RAISE EXCEPTION 'surface_integrity preflight: % assets_3d / model_requests / bundle_members row(s) point at a SURFACE product (first product ids: %)', bad, ids; END IF;

  SELECT count(*), string_agg(o.product_id, ', ') FILTER (WHERE rn <= 20) INTO bad, ids FROM (
    SELECT o.product_id, row_number() OVER (ORDER BY o.product_id) rn FROM product_opening_specs o JOIN products p ON p.id = o.product_id WHERE p.kind <> 'OBJECT') o;
  IF bad > 0 THEN RAISE EXCEPTION 'surface_integrity preflight: % opening spec(s) belong to a SURFACE product (first ids: %)', bad, ids; END IF;

  SELECT count(*), string_agg(product_id, ', ') FILTER (WHERE rn <= 20) INTO bad, ids FROM (
    SELECT s.product_id, row_number() OVER (ORDER BY s.product_id) rn FROM product_surface_specs s WHERE NOT (
      COALESCE(array_ndims(s.targets) = 1 AND array_lower(s.targets, 1) = 1 AND array_position(s.targets, NULL) IS NULL AND cardinality(s.targets) BETWEEN 1 AND 3
        AND cardinality(s.targets) = (SELECT count(DISTINCT t) FROM unnest(s.targets) t), false)
      AND s.repeat_width BETWEEN 0.05 AND 5 AND s.repeat_height BETWEEN 0.05 AND 5 AND s.coats BETWEEN 1 AND 3)) x;
  IF bad > 0 THEN RAISE EXCEPTION 'surface_integrity preflight: % surface spec(s) outside the target/range rules (first ids: %)', bad, ids; END IF;

  SELECT count(*), string_agg(product_id, ', ') FILTER (WHERE rn <= 20) INTO bad, ids FROM (
    SELECT s.product_id, row_number() OVER (ORDER BY s.product_id) rn FROM product_surface_specs s
    WHERE s.price_unit = 'LITRE' AND NOT (s.paint_hex IS NOT NULL AND s.coverage_m2_per_litre IS NOT NULL
      AND s.color_map_url IS NULL AND s.normal_map_url IS NULL AND s.roughness_map_url IS NULL)) x;
  IF bad > 0 THEN RAISE EXCEPTION 'surface_integrity preflight: % paint spec(s) (LITRE) violate the paint shape: a colour and coverage are required and no texture maps (first ids: %)', bad, ids; END IF;
END;
$$ LANGUAGE plpgsql;

SELECT "surface_integrity_preflight"();
LOCK TABLE "products" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "product_surface_specs", "product_opening_specs", "assets_3d", "model_requests", "bundle_members" IN SHARE ROW EXCLUSIVE MODE;
SELECT "surface_integrity_preflight"();
DROP FUNCTION "surface_integrity_preflight"();

CREATE FUNCTION "products_kind_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'Product kind cannot be changed' USING ERRCODE = '23514', CONSTRAINT = 'products_kind_immutable', TABLE = 'products';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "products_kind_immutable_trg" BEFORE UPDATE OF "kind" ON "products" FOR EACH ROW EXECUTE FUNCTION "products_kind_immutable"();

ALTER TABLE "products"
  ADD CONSTRAINT "products_dims_positive_finite" CHECK ("width" > 0 AND "depth" > 0 AND "height" > 0
    AND "width" < 'Infinity'::float8 AND "depth" < 'Infinity'::float8 AND "height" < 'Infinity'::float8),
  ADD CONSTRAINT "products_surface_not_bundle" CHECK ("kind" <> 'SURFACE'::"ProductKind" OR "is_bundle" = false),
  ADD CONSTRAINT "products_surface_commercial" CHECK ("kind" <> 'SURFACE'::"ProductKind"
    OR ("currency" = 'TRY' AND "price" >= 0 AND "price" <> 'NaN'::numeric AND "price" < 'Infinity'::numeric
        AND "stock" IS NULL AND "min_stock" IS NULL AND "lead_time_days" IS NULL));

ALTER TABLE "product_surface_specs"
  ADD CONSTRAINT "surface_spec_targets_valid" CHECK (COALESCE(
    array_ndims("targets") = 1 AND array_lower("targets", 1) = 1 AND array_position("targets", NULL) IS NULL AND (
      cardinality("targets") = 1
      OR (cardinality("targets") = 2 AND "targets"[1] <> "targets"[2])
      OR (cardinality("targets") = 3 AND "targets"[1] <> "targets"[2] AND "targets"[1] <> "targets"[3] AND "targets"[2] <> "targets"[3])), false)),
  ADD CONSTRAINT "surface_spec_ranges" CHECK ("repeat_width" BETWEEN 0.05 AND 5 AND "repeat_height" BETWEEN 0.05 AND 5 AND "coats" BETWEEN 1 AND 3),
  ADD CONSTRAINT "surface_spec_paint_shape" CHECK ("price_unit" <> 'LITRE'::"SurfacePriceUnit"
    OR ("paint_hex" IS NOT NULL AND "coverage_m2_per_litre" IS NOT NULL AND "color_map_url" IS NULL AND "normal_map_url" IS NULL AND "roughness_map_url" IS NULL));

CREATE FUNCTION "require_object_product_parent"() RETURNS trigger AS $$
DECLARE parent_ids text[]; parent_id text; parent_kind "ProductKind"; constraint_name text := TG_ARGV[0];
BEGIN
  IF TG_TABLE_NAME = 'bundle_members' THEN parent_ids := ARRAY[NEW.bundle_product_id, NEW.member_product_id];
  ELSE parent_ids := ARRAY[NEW.product_id]; END IF;
  FOREACH parent_id IN ARRAY parent_ids LOOP
    SELECT kind INTO parent_kind FROM products WHERE id = parent_id;
    IF FOUND AND parent_kind <> 'OBJECT' THEN
      RAISE EXCEPTION 'Only OBJECT products can be referenced by %', TG_TABLE_NAME USING ERRCODE = '23514', CONSTRAINT = constraint_name, TABLE = TG_TABLE_NAME;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "assets_3d_object_parent_ins" BEFORE INSERT ON "assets_3d" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('assets_3d_object_parent');
CREATE TRIGGER "assets_3d_object_parent_upd" BEFORE UPDATE OF "product_id" ON "assets_3d" FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id") EXECUTE FUNCTION "require_object_product_parent"('assets_3d_object_parent');
CREATE TRIGGER "model_requests_object_parent_ins" BEFORE INSERT ON "model_requests" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('model_requests_object_parent');
CREATE TRIGGER "model_requests_object_parent_upd" BEFORE UPDATE OF "product_id" ON "model_requests" FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id") EXECUTE FUNCTION "require_object_product_parent"('model_requests_object_parent');
CREATE TRIGGER "bundle_members_object_parents_ins" BEFORE INSERT ON "bundle_members" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('bundle_members_object_parents');
CREATE TRIGGER "bundle_members_object_parents_upd" BEFORE UPDATE OF "bundle_product_id", "member_product_id" ON "bundle_members" FOR EACH ROW WHEN (NEW."bundle_product_id" IS DISTINCT FROM OLD."bundle_product_id" OR NEW."member_product_id" IS DISTINCT FROM OLD."member_product_id") EXECUTE FUNCTION "require_object_product_parent"('bundle_members_object_parents');

CREATE TRIGGER "product_opening_spec_object_only_ins" BEFORE INSERT ON "product_opening_specs" FOR EACH ROW EXECUTE FUNCTION "require_object_product_parent"('product_opening_spec_object_only');
CREATE TRIGGER "product_opening_spec_object_only_upd" BEFORE UPDATE OF "product_id" ON "product_opening_specs" FOR EACH ROW WHEN (NEW."product_id" IS DISTINCT FROM OLD."product_id") EXECUTE FUNCTION "require_object_product_parent"('product_opening_spec_object_only');

CREATE FUNCTION "product_surface_spec_consistency"() RETURNS trigger AS $$
DECLARE pids text[]; pid text; pkind "ProductKind"; has_spec boolean;
BEGIN
  IF TG_TABLE_NAME = 'products' THEN pids := ARRAY[NEW.id];
  ELSIF TG_OP = 'INSERT' THEN pids := ARRAY[NEW.product_id];
  ELSIF TG_OP = 'DELETE' THEN pids := ARRAY[OLD.product_id];
  ELSE pids := ARRAY[NEW.product_id, OLD.product_id]; END IF;
  FOREACH pid IN ARRAY pids LOOP
    SELECT kind INTO pkind FROM products WHERE id = pid;
    IF NOT FOUND THEN CONTINUE; END IF;
    has_spec := EXISTS (SELECT 1 FROM product_surface_specs WHERE product_id = pid);
    IF pkind = 'SURFACE' AND NOT has_spec THEN
      RAISE EXCEPTION 'A SURFACE product requires a surface spec' USING ERRCODE = '23514', CONSTRAINT = 'product_surface_spec_required', TABLE = 'product_surface_specs';
    ELSIF pkind = 'OBJECT' AND has_spec THEN
      RAISE EXCEPTION 'An OBJECT product cannot have a surface spec' USING ERRCODE = '23514', CONSTRAINT = 'product_surface_spec_object_forbidden', TABLE = 'product_surface_specs';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "products_surface_spec_consistency_trg" AFTER INSERT OR UPDATE OF "kind" ON "products" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "product_surface_spec_consistency"();
CREATE CONSTRAINT TRIGGER "product_surface_specs_consistency_trg" AFTER INSERT OR UPDATE OR DELETE ON "product_surface_specs" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "product_surface_spec_consistency"();

CREATE FUNCTION "product_surface_specs_parent_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    RAISE EXCEPTION 'A surface spec cannot change its product' USING ERRCODE = '23514', CONSTRAINT = 'product_surface_specs_parent_immutable', TABLE = 'product_surface_specs';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "product_surface_specs_parent_immutable_trg" BEFORE UPDATE OF "product_id" ON "product_surface_specs" FOR EACH ROW EXECUTE FUNCTION "product_surface_specs_parent_immutable"();

CREATE FUNCTION "surface_spec_content_touch"() RETURNS trigger AS $$
BEGIN
  IF (NEW.targets, NEW.price_unit, NEW.repeat_width, NEW.repeat_height, NEW.color_map_url, NEW.normal_map_url, NEW.roughness_map_url, NEW.paint_hex, NEW.paint_code, NEW.coverage_m2_per_litre, NEW.coats)
     IS DISTINCT FROM
     (OLD.targets, OLD.price_unit, OLD.repeat_width, OLD.repeat_height, OLD.color_map_url, OLD.normal_map_url, OLD.roughness_map_url, OLD.paint_hex, OLD.paint_code, OLD.coverage_m2_per_litre, OLD.coats) THEN
    UPDATE "products" SET "content_updated_at" = CURRENT_TIMESTAMP, "content_version" = "content_version" + 1 WHERE "id" = NEW."product_id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "surface_spec_content_touch_trg" AFTER UPDATE ON "product_surface_specs" FOR EACH ROW EXECUTE FUNCTION "surface_spec_content_touch"();

CREATE FUNCTION "product_surface_specs_delete_guard"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM products WHERE id = OLD.product_id) THEN
    RAISE EXCEPTION 'A surface spec cannot be deleted while its product exists' USING ERRCODE = '23514', CONSTRAINT = 'product_surface_specs_delete_guard', TABLE = 'product_surface_specs';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "product_surface_specs_delete_guard_trg" BEFORE DELETE ON "product_surface_specs" FOR EACH ROW EXECUTE FUNCTION "product_surface_specs_delete_guard"();
