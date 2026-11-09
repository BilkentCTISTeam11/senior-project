-- CV2-05f3a fingerprints F0-F9 of migration 20261031090000_catalog_mount_widening_bulk (spec CV2-05f3a section 7.2).
-- PURE SELECTs: no function, view, temp object or setting is created, so the file also runs in a read-only session. The per-table
-- fingerprints use query_to_xml() to run one generated SELECT per table inside an ordinary SELECT.
-- Output: one line per fingerprint, `F<n>|<what>|<value>`, nothing else (use -At). Each table value is `count:md5(string_agg(md5(row), '|' ORDER BY md5(row)))`
-- with row = to_jsonb(t)::text: every row is hashed first (bounded memory on a 7,500-product table) and the order is pk independent and deterministic.
-- `absent` means the table does not exist; `compare` fails on it.
--
-- SESSION FORMATS. to_jsonb(row)::text renders timestamps and floats according to the session. All three files (before, after, second) MUST come from the same
-- client setup, so every capture command below pins TimeZone, DateStyle and extra_float_digits through PGOPTIONS (the local runner `SET`s the same three on
-- each pg client). Do not mix captures from different clients or settings.
--
-- Capture BEFORE and AFTER (read only; restored live copy / scratch database ONLY, never live). PGOPTIONS makes the SESSION read only; note that
-- `--set=default_transaction_read_only=on` would only set a psql variable and protects nothing:
--     PGOPTIONS='-c default_transaction_read_only=on -c TimeZone=UTC -c DateStyle=ISO,MDY -c extra_float_digits=1' \
--       psql -X -At -v ON_ERROR_STOP=1 -d keyif_restore_rehearsal -f apps/api/test/mount-widening-bulk-fingerprints.sql > before.txt
--     ... prisma migrate deploy against the SCRATCH url only ...
--     (the same command with > after.txt)
--
-- F9, the second run of the body (a WRITE session, rolled back; NOT read only, same three formats). Run it ONLY after `\conninfo` shows
-- keyif_restore_rehearsal: the sequence below checks that itself (it quits before BEGIN on any other database) and prints \conninfo. Exactly this one session;
-- the NOTICE goes to stderr, so capture it, it is the F9 evidence ("0 anchor(s) appended, 0 rule(s) inserted"):
--     PGOPTIONS='-c TimeZone=UTC -c DateStyle=ISO,MDY -c extra_float_digits=1' \
--     psql -X -At -v ON_ERROR_STOP=1 -d keyif_restore_rehearsal 2> second-notices.txt <<'SQL'
--     SELECT current_database() = 'keyif_restore_rehearsal' AS on_scratch \gset
--     \if :on_scratch
--     \else
--     \echo 'STOP: not connected to keyif_restore_rehearsal'
--     \quit
--     \endif
--     \conninfo
--     BEGIN;
--     \i apps/api/prisma/migrations/20261031090000_catalog_mount_widening_bulk/migration.sql
--     \o second.txt
--     \i apps/api/test/mount-widening-bulk-fingerprints.sql
--     \o
--     ROLLBACK;
--     SQL
-- then
--     node apps/api/test/run-mount-widening-bulk.cjs compare before.txt after.txt second.txt second-notices.txt
-- (`compare` fails F9 without the notices file or without that NOTICE line.) The same file is run by the local runner through `pg`.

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

-- F1-F7: whole-table fingerprints. Columns: label, table, row filter, row expression.
--   F2a every other rule (all columns); F2b the four rows without allowed_anchors / updated_at.
SELECT t.label || '|' ||
  CASE WHEN to_regclass(format('public.%I', t.tbl)) IS NULL THEN 'absent' ELSE
    (xpath('/row/v/text()', query_to_xml(format(
      'SELECT count(*)::text || '':'' || coalesce(md5(string_agg(md5((%s)::text), ''|'' ORDER BY md5((%s)::text))), ''-'') AS v FROM public.%I t WHERE %s',
      t.cols, t.cols, t.tbl, t.filter), false, true, '')))[1]::text END
FROM (VALUES
  ('F1|categories', 'categories', 'true', 'to_jsonb(t)'),
  ('F2a|other-rules', 'category_placement_rules',
     $$category_id NOT IN (SELECT id FROM categories WHERE slug IN ('klima','dolap','vantilator','vazo-obje'))$$, 'to_jsonb(t)'),
  ('F2b|four-rows-without-allowed-and-updated_at', 'category_placement_rules',
     $$category_id IN (SELECT id FROM categories WHERE slug IN ('klima','dolap','vantilator','vazo-obje'))$$,
     $$to_jsonb(t) - 'allowed_anchors' - 'updated_at'$$),
  ('F3|products', 'products', 'true', 'to_jsonb(t)'),
  ('F5|users', 'users', 'true', 'to_jsonb(t)'),
  ('F5|vendor_profiles', 'vendor_profiles', 'true', 'to_jsonb(t)'),
  ('F5|vendor_members', 'vendor_members', 'true', 'to_jsonb(t)'),
  ('F5|admin_members', 'admin_members', 'true', 'to_jsonb(t)'),
  ('F6|designs', 'designs', 'true', 'to_jsonb(t)'),
  ('F6|rooms', 'rooms', 'true', 'to_jsonb(t)'),
  ('F7|placement_types', 'placement_types', 'true', 'to_jsonb(t)'),
  ('F7|category_fields', 'category_fields', 'true', 'to_jsonb(t)'),
  ('F7|proxy_mesh_templates', 'proxy_mesh_templates', 'true', 'to_jsonb(t)')
) AS t(label, tbl, filter, cols)
ORDER BY t.label;

-- F2c: the four rules' allowed set, default and updated_at. `allowed=-` means the category or its rule row is ABSENT: investigate, do not proceed.
SELECT 'F2c|' || s.slug || '|allowed=' || coalesce(array_to_string(r.allowed_anchors, ','), '-') || '|default=' || coalesce(r.default_anchor::text, '-')
  || '|updated_at=' || coalesce(r.updated_at::text, '-')
FROM (VALUES ('klima'), ('dolap'), ('vantilator'), ('vazo-obje')) AS s(slug)
LEFT JOIN categories c ON c.slug = s.slug
LEFT JOIN category_placement_rules r ON r.category_id = c.id
ORDER BY s.slug;

-- F4: media, import provenance, families (every such table that exists)
SELECT 'F4|' || x.tbl || '|' || (xpath('/row/v/text()', query_to_xml(format(
  'SELECT count(*)::text || '':'' || coalesce(md5(string_agg(md5(to_jsonb(t)::text), ''|'' ORDER BY md5(to_jsonb(t)::text))), ''-'') AS v FROM public.%I t', x.tbl), false, true, '')))[1]::text
FROM (SELECT tablename AS tbl FROM pg_tables WHERE schemaname = 'public'
  AND (tablename IN ('assets_3d', 'product_images', 'product_families', 'product_family_members')
       OR tablename LIKE 'catalog\_source\_%' OR tablename LIKE 'catalog\_import\_%')) x
ORDER BY x.tbl;

-- FX: catch-all over EVERY public table except category_placement_rules (the one that must change) and _prisma_migrations (F0), so a table the lists above
-- forgot cannot change unseen. One line per table plus one summary line (count of tables : md5 of the per-table values).
WITH per_table AS (
  SELECT tablename AS tbl,
    (xpath('/row/v/text()', query_to_xml(format(
      'SELECT count(*)::text || '':'' || coalesce(md5(string_agg(md5(to_jsonb(t)::text), ''|'' ORDER BY md5(to_jsonb(t)::text))), ''-'') AS v FROM public.%I t', tablename), false, true, '')))[1]::text AS fp
  FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('category_placement_rules', '_prisma_migrations')
)
SELECT line FROM (
  SELECT 'FX|' || tbl || '|' || fp AS line FROM per_table
  UNION ALL
  SELECT 'FX|all-tables|' || count(*)::text || ':' || coalesce(md5(string_agg(tbl || '=' || fp, '|' ORDER BY tbl)), '-') FROM per_table
) u ORDER BY line;

-- F8: derived effective anchors and `mountable` per product (SQL twins of allowsAnchorSql / mountableSql, apps/api/src/catalog/placement.ts).
-- F8a = every product outside the four categories (one fingerprint); F8b = one line per product of the four categories.
WITH f8 AS (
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
    (p.anchor_type IS NOT DISTINCT FROM 'SURFACE'::"AnchorType" OR 'SURFACE'::"AnchorType" = ANY (coalesce(r.allowed_anchors, '{}'::"AnchorType"[]))) AS surface) a
)
SELECT line FROM (
  SELECT 'F8a|other-products|' || count(*)::text || ':' || coalesce(md5(string_agg(id || '/' || slug || '/' || anchors || '/' || mountable::text, '|' ORDER BY id)), '-') AS line
  FROM f8 WHERE slug NOT IN ('klima', 'dolap', 'vantilator', 'vazo-obje')
  UNION ALL
  SELECT 'F8b|' || slug || '|' || id || '|eligible=' || eligible::text || '|anchors=' || anchors || '|mountable=' || mountable::text
  FROM f8 WHERE slug IN ('klima', 'dolap', 'vantilator', 'vazo-obje')
) u ORDER BY line;

-- Context for the report only (not compared): products per widened category and own anchor (spec 7.1)
SELECT 'CTX|' || c.slug || '|' || p.anchor_type::text || '|' || count(*)::text
FROM products p JOIN categories c ON c.id = p.category_id
WHERE c.slug IN ('klima', 'dolap', 'vantilator', 'vazo-obje') AND p.deleted_at IS NULL GROUP BY c.slug, p.anchor_type ORDER BY 1;
