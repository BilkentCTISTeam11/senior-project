-- CV2-05v-2b latency fixture: ~7,650 synthetic ACTIVE object products (the size of the live catalogue after wave 1) on a SCRATCH
-- database that already holds the demo seed (migrations + `pnpm seed`). Run only against a disposable database:
--   psql "$SCRATCH_URL" -v ON_ERROR_STOP=1 -v n=7650 -f synthetic-catalog.sql
-- Rows are tagged by the slug prefix `syn-`; `DELETE FROM products WHERE slug LIKE 'syn-%'` removes them (families cascade away).
-- ~85 % sit under one vendor (like the ABO placeholder vendor), ~72 % have a current VALIDATED asset, ~1 % are < 14 days old.
BEGIN;
INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, width, depth, height, anchor_type,
                      materials, colours, style_tags, status, place_count, view_count, created_at, updated_at)
SELECT gen_random_uuid()::text,
       (SELECT id FROM vendor_profiles WHERE slug = CASE WHEN g % 100 < 85 THEN 'mera-form' ELSE 'lal-ev' END),
       cat.id,
       cat.name || ' ' || (ARRAY['Alfa','Beta','Luna','Nora','Vera','Mira','Atlas','Orion','Lima','Sera'])[1 + g % 10] || ' ' || (g % 977)
         || ' ' || (ARRAY['Gri','Beyaz','Siyah','Ceviz','Mavi','Yesil','Krem','Antrasit'])[1 + (g / 7) % 8],
       'syn-' || g,
       'Sentetik performans urunu ' || g,
       (200 + (g * 37) % 40000)::numeric(12,2),
       0.3 + (g % 17) * 0.1, 0.3 + (g % 11) * 0.07, 0.4 + (g % 13) * 0.12,
       CASE WHEN cat.slug IN ('duvar-aplik','duvar-rafi','duvar-saati','tablo','ayna') THEN 'WALL'::"AnchorType" ELSE 'FLOOR'::"AnchorType" END,
       ARRAY[(ARRAY['ahsap','metal','kumas','cam','deri'])[1 + g % 5]],
       ARRAY[(ARRAY['gri','beyaz','siyah','kahverengi','mavi','yesil','bej','antrasit'])[1 + (g / 7) % 8]],
       ARRAY[(ARRAY['modern','klasik','iskandinav','endustriyel'])[1 + g % 4]],
       'ACTIVE', (g * 13) % 500, (g * 29) % 3000,
       now() - ((CASE WHEN g % 100 = 0 THEN (g % 13) ELSE 14 + (g * 7) % 380 END)::text || ' days')::interval - ((g % 1440)::text || ' minutes')::interval,
       now()
  FROM generate_series(1, :n) g
  CROSS JOIN LATERAL (
    SELECT c.id, c.slug, c.name FROM categories c
     WHERE c.depth = 1 AND c.slug NOT IN ('boya','parke','duvar-kagidi','fayans','kapi','pencere','perde','hali-kaplama','set')
     ORDER BY c.slug OFFSET (g * 31) % (SELECT count(*) FROM categories WHERE depth = 1 AND slug NOT IN ('boya','parke','duvar-kagidi','fayans','kapi','pencere','perde','hali-kaplama','set')) LIMIT 1
  ) cat;
INSERT INTO assets_3d (id, product_id, tier, source_format, glb_url, version, status, is_current, bounds_width, bounds_depth, bounds_height, updated_at)
SELECT gen_random_uuid()::text, p.id, 'TIER1_TEAM', 'GLB', 'http://localhost/syn/' || p.slug || '.glb', 1, 'VALIDATED', true, p.width, p.depth, p.height, now()
  FROM products p WHERE p.slug LIKE 'syn-%' AND right(p.slug, 1) NOT IN ('3','7','9');
COMMIT;
ANALYZE products;
ANALYZE assets_3d;
