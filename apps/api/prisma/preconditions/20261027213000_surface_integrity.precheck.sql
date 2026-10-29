-- CV2-03r live precheck for migration 20261027213000_surface_integrity_on_specs. READ ONLY: it changes nothing.
-- Run it immediately before `infra/deploy.sh origin/main` (runbook CV2-05h, step 1.1) through the `c exec psql` helper:
--   c exec -T postgres psql -U keyif -d keyif -v ON_ERROR_STOP=1 -f - < apps/api/prisma/preconditions/20261027213000_surface_integrity.precheck.sql
-- The first DO block runs the same predicates as the migration's own preflight (a unit test compares the two texts). An exception
-- names the problem with counts and up to 20 ids; otherwise stdout is exactly BEGIN, DO, DO, ROLLBACK.
-- A hit stops the deploy. The row is then inspected and repaired by a separately reviewed statement - never by a silent
-- UPDATE inside the migration - and the owner decides (CV2-03r section 12, question 1).
-- The second DO block is informational only (a NOTICE on stderr, never a refusal): ACTIVE surfaces that sit outside the
-- yuzey-malzemeleri subtree stay public after the deploy but cannot be edited until the vendor moves them (SURFACE_CATEGORY_INVALID).
BEGIN READ ONLY;
DO $$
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
$$;
DO $$
DECLARE outside bigint;
BEGIN
  SELECT count(*) INTO outside FROM products p
   WHERE p.kind = 'SURFACE' AND p.status = 'ACTIVE' AND p.deleted_at IS NULL
     AND NOT EXISTS (
       WITH RECURSIVE up AS (
         SELECT id, parent_id, slug, 0 AS lvl FROM categories WHERE id = p.category_id
         UNION ALL
         SELECT c.id, c.parent_id, c.slug, up.lvl + 1 FROM categories c JOIN up ON c.id = up.parent_id)
       SELECT 1 FROM up WHERE slug = 'yuzey-malzemeleri' AND lvl > 0);
  RAISE NOTICE 'surface_integrity info: % ACTIVE surface product(s) sit outside yuzey-malzemeleri (informational)', outside;
END;
$$;
ROLLBACK;
