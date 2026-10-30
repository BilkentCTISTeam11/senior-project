-- CV2-05f3a fingerprints F0-F9 of migration 20261031090000_catalog_mount_widening_bulk (spec CV2-05f3a section 7.2).
-- READ ONLY apart from one session-local function in pg_temp (it disappears with the session; no table, row or setting is written).
-- Output: one line per fingerprint, `F<n>|<what>|<value>`, nothing else. Run it BEFORE the migration, AFTER it, and (F9) after a second
-- run of the migration body inside BEGIN ... ROLLBACK; then compare the files with
--     node apps/api/test/run-mount-widening-bulk.cjs compare before.txt after.txt [second.txt]
-- psql form (live-copy rehearsal on the restored scratch database ONLY, never on live):
--     psql -X -At -v ON_ERROR_STOP=1 -d keyif_restore_rehearsal -f apps/api/test/mount-widening-bulk-fingerprints.sql > before.txt
-- The same file is run by the local runner through `pg` (simple query protocol, one statement after the other).
-- Row order inside a fingerprint is `ORDER BY to_jsonb(t)::text` (pk-independent, deterministic); each value is `count:md5(string_agg(row, '|'))`.

CREATE OR REPLACE FUNCTION pg_temp.fp(tbl text, filter text DEFAULT 'true', cols text DEFAULT 'to_jsonb(t)') RETURNS text
LANGUAGE plpgsql AS $fn$
DECLARE out_value text;
BEGIN
  IF to_regclass(format('public.%I', tbl)) IS NULL THEN RETURN 'absent'; END IF;
  EXECUTE format(
    'SELECT count(*)::text || '':'' || coalesce(md5(string_agg((%s)::text, ''|'' ORDER BY (%s)::text)), ''-'') FROM public.%I t WHERE %s',
    cols, cols, tbl, filter) INTO out_value;
  RETURN out_value;
END $fn$;

-- F0: migration history
SELECT 'F0|finished|' || CASE WHEN to_regclass('public._prisma_migrations') IS NULL THEN 'absent'
  ELSE (SELECT count(*)::text FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) END;
SELECT 'F0|unresolved|' || CASE WHEN to_regclass('public._prisma_migrations') IS NULL THEN 'absent'
  ELSE (SELECT count(*)::text FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL) END;
SELECT 'F0|others|' || CASE WHEN to_regclass('public._prisma_migrations') IS NULL THEN 'absent'
  ELSE (SELECT count(*)::text || ':' || coalesce(md5(string_agg(migration_name || '/' || checksum, '|' ORDER BY migration_name)), '-')
        FROM _prisma_migrations WHERE migration_name <> '20261031090000_catalog_mount_widening_bulk') END;
SELECT 'F0|new|' || CASE WHEN to_regclass('public._prisma_migrations') IS NULL THEN 'absent'
  ELSE coalesce((SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261031090000_catalog_mount_widening_bulk' AND finished_at IS NOT NULL AND rolled_back_at IS NULL), 'absent') END;

-- F1: categories, all columns
SELECT 'F1|categories|' || pg_temp.fp('categories');

-- F2: placement rules. a = every other category (all columns); b = the four rows without allowed_anchors/updated_at; c = the four rows' allowed set
SELECT 'F2a|other-rules|' || pg_temp.fp('category_placement_rules',
  $$category_id NOT IN (SELECT id FROM categories WHERE slug IN ('klima','dolap','vantilator','vazo-obje'))$$);
SELECT 'F2b|four-rows-without-allowed-and-updated_at|' || pg_temp.fp('category_placement_rules',
  $$category_id IN (SELECT id FROM categories WHERE slug IN ('klima','dolap','vantilator','vazo-obje'))$$,
  $$to_jsonb(t) - 'allowed_anchors' - 'updated_at'$$);
SELECT 'F2c|' || c.slug || '|allowed=' || coalesce(array_to_string(r.allowed_anchors, ','), '-') || '|default=' || coalesce(r.default_anchor::text, '-')
  || '|updated_at=' || coalesce(r.updated_at::text, '-')
FROM (VALUES ('klima'), ('dolap'), ('vantilator'), ('vazo-obje')) AS s(slug)
LEFT JOIN categories c ON c.slug = s.slug
LEFT JOIN category_placement_rules r ON r.category_id = c.id
ORDER BY s.slug;

-- F3: products, all columns (incl. content_version, moderated_version, updated_at)
SELECT 'F3|products|' || pg_temp.fp('products');

-- F4: media, import provenance, families
SELECT 'F4|' || x.tbl || '|' || pg_temp.fp(x.tbl)
FROM (SELECT tablename AS tbl FROM pg_tables WHERE schemaname = 'public'
  AND (tablename IN ('assets_3d', 'product_images', 'product_families', 'product_family_members')
       OR tablename LIKE 'catalog\_source\_%' OR tablename LIKE 'catalog\_import\_%')) x
ORDER BY x.tbl;

-- F5: accounts
SELECT 'F5|' || t || '|' || pg_temp.fp(t) FROM unnest(ARRAY['users', 'vendor_profiles', 'vendor_members', 'admin_members']) AS t ORDER BY t;

-- F6: user data
SELECT 'F6|' || t || '|' || pg_temp.fp(t) FROM unnest(ARRAY['designs', 'rooms']) AS t ORDER BY t;

-- F7: type and field tables
SELECT 'F7|' || t || '|' || pg_temp.fp(t) FROM unnest(ARRAY['placement_types', 'category_fields', 'proxy_mesh_templates']) AS t ORDER BY t;

-- F8: derived effective anchors and `mountable` per product (SQL twins of allowsAnchorSql / mountableSql, apps/api/src/catalog/placement.ts).
-- a = every product outside the four categories (one fingerprint); b = one line per product of the four categories.
CREATE OR REPLACE VIEW pg_temp.f8_products AS
SELECT p.id, c.slug,
  concat_ws(',',
    CASE WHEN a.floor THEN 'FLOOR' END, CASE WHEN a.wall THEN 'WALL' END,
    CASE WHEN a.ceiling THEN 'CEILING' END, CASE WHEN a.surface THEN 'SURFACE' END) AS anchors,
  (p.kind = 'OBJECT' AND NOT p.is_bundle) AS eligible,
  (p.kind = 'OBJECT' AND NOT p.is_bundle AND a.wall AND (a.floor OR a.surface)) AS mountable
FROM products p
JOIN categories c ON c.id = p.category_id
LEFT JOIN category_placement_rules r ON r.category_id = p.category_id
CROSS JOIN LATERAL (SELECT
  (p.anchor_type IS NOT DISTINCT FROM 'FLOOR'::"AnchorType" OR 'FLOOR'::"AnchorType" = ANY (coalesce(r.allowed_anchors, '{}'::"AnchorType"[]))) AS floor,
  (p.anchor_type IS NOT DISTINCT FROM 'WALL'::"AnchorType" OR 'WALL'::"AnchorType" = ANY (coalesce(r.allowed_anchors, '{}'::"AnchorType"[]))) AS wall,
  (p.anchor_type IS NOT DISTINCT FROM 'CEILING'::"AnchorType" OR 'CEILING'::"AnchorType" = ANY (coalesce(r.allowed_anchors, '{}'::"AnchorType"[]))) AS ceiling,
  (p.anchor_type IS NOT DISTINCT FROM 'SURFACE'::"AnchorType" OR 'SURFACE'::"AnchorType" = ANY (coalesce(r.allowed_anchors, '{}'::"AnchorType"[]))) AS surface) a;
SELECT 'F8a|other-products|' || count(*)::text || ':' || coalesce(md5(string_agg(id || '/' || slug || '/' || anchors || '/' || mountable::text, '|' ORDER BY id)), '-')
FROM pg_temp.f8_products WHERE slug NOT IN ('klima', 'dolap', 'vantilator', 'vazo-obje');
SELECT 'F8b|' || slug || '|' || id || '|eligible=' || eligible::text || '|anchors=' || anchors || '|mountable=' || mountable::text
FROM pg_temp.f8_products WHERE slug IN ('klima', 'dolap', 'vantilator', 'vazo-obje') ORDER BY slug, id;

-- Context for the report only (not compared): products per widened category and own anchor (spec 7.1)
SELECT 'CTX|' || c.slug || '|' || p.anchor_type::text || '|' || count(*)::text
FROM products p JOIN categories c ON c.id = p.category_id
WHERE c.slug IN ('klima', 'dolap', 'vantilator', 'vazo-obje') AND p.deleted_at IS NULL GROUP BY c.slug, p.anchor_type ORDER BY 1;
