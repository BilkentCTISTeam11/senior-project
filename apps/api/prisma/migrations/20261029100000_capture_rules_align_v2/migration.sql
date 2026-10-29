-- Align the placement rules that 20261013150000_capture_categories (M8-20) created with the catalogue v2 values.
--
-- That migration sorts before the catalogue v2 migrations. On a database that already had v2 it inserts nothing; on an empty database
-- it runs first, creates create-only rules for 8 categories, and the later v2 placement migrations keep them (they never overwrite
-- an existing row). A fresh database therefore ended up with different mount rules than an upgraded one. This forward migration
-- (no DELETE, no DROP) moves exactly those rows to the v2 values.
--
-- Every UPDATE is guarded by the full M8-20 value (default anchor, default fixture and the allowed set in its stored order), so it is
-- a no-op on an upgraded database and on any row an admin has edited since.
UPDATE "category_placement_rules" AS r
SET "default_anchor" = v.v2_default::"AnchorType",
    "allowed_anchors" = v.v2_allowed::"AnchorType"[],
    "updated_at" = now()
FROM "categories" AS c,
     (VALUES
       ('batarya',          'SURFACE', ARRAY['SURFACE','WALL'],         'SURFACE', ARRAY['SURFACE']),
       ('firin',            'FLOOR',   ARRAY['FLOOR','WALL'],           'FLOOR',   ARRAY['FLOOR']),
       ('klima',            'WALL',    ARRAY['WALL','CEILING','FLOOR'], 'WALL',    ARRAY['WALL']),
       ('klozet',           'FLOOR',   ARRAY['FLOOR','WALL'],           'FLOOR',   ARRAY['FLOOR']),
       ('kornis',           'WALL',    ARRAY['WALL','CEILING'],         'WALL',    ARRAY['WALL']),
       ('kurutma-makinesi', 'FLOOR',   ARRAY['FLOOR','SURFACE'],        'FLOOR',   ARRAY['FLOOR']),
       ('mikrodalga',       'SURFACE', ARRAY['SURFACE','WALL'],         'SURFACE', ARRAY['SURFACE']),
       ('televizyon',       'WALL',    ARRAY['WALL','SURFACE'],         'SURFACE', ARRAY['WALL','SURFACE'])
     ) AS v(slug, m8_default, m8_allowed, v2_default, v2_allowed)
WHERE c."slug" = v.slug
  AND r."category_id" = c."id"
  AND r."default_fixture" = 'NONE'
  AND r."default_anchor"::text = v.m8_default
  AND r."allowed_anchors"::text[] = v.m8_allowed;
