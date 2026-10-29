-- CV2-05v-2b latency fixture, second phase: turns synthetic products into ~:families families of 2-4 members (colour/size/colour+size),
-- the worst case of wave 2 (about 1,340 families with 2,700 siblings). Same disposable-database rule as synthetic-catalog.sql.
--   psql "$SCRATCH_URL" -v ON_ERROR_STOP=1 -v families=1340 -f synthetic-families.sql
BEGIN;
CREATE TEMP TABLE syn_pick AS
  SELECT p.id, p.vendor_id, row_number() OVER (ORDER BY p.slug) AS rn
    FROM products p WHERE p.slug LIKE 'syn-%' AND p.vendor_id = (SELECT id FROM vendor_profiles WHERE slug = 'mera-form') AND NOT EXISTS (SELECT 1 FROM product_family_members m WHERE m.product_id = p.id);
CREATE TEMP TABLE syn_fam AS
  SELECT gen_random_uuid()::text AS family_id, f AS fno,
         (SELECT vendor_id FROM syn_pick WHERE rn = (f - 1) * 4 + 1) AS vendor_id,
         2 + f % 3 AS members
    FROM generate_series(1, :families) f;
INSERT INTO product_families (id, vendor_id) SELECT family_id, vendor_id FROM syn_fam WHERE vendor_id IS NOT NULL;
-- member k of family f is the product with rn = (f-1)*4 + k (every picked product is the family vendor's)
INSERT INTO product_family_members (product_id, family_id, label, axis, colour_hex, is_default, sort_order)
SELECT p.id, f.family_id, CASE WHEN f.fno % 3 = 0 THEN 'Seçenek ' || k ELSE 'Opsiyon ' || k END,
       (ARRAY['COLOUR','SIZE','COLOUR_SIZE'])[1 + f.fno % 3]::"FamilyAxis",
       CASE WHEN f.fno % 3 <> 1 THEN '#' || lpad(to_hex(((f.fno * 977 + k * 4093) % 16777215)), 6, '0') END,
       k = 1, k
  FROM syn_fam f
  CROSS JOIN LATERAL generate_series(1, f.members) k
  JOIN syn_pick p ON p.rn = (f.fno - 1) * 4 + k AND p.vendor_id = f.vendor_id
 WHERE f.vendor_id IS NOT NULL;
-- a family needs a default member; drop families whose first member was skipped, then single-member leftovers are harmless
DELETE FROM product_families pf WHERE NOT EXISTS (SELECT 1 FROM product_family_members m WHERE m.family_id = pf.id AND m.is_default);
COMMIT;
ANALYZE product_family_members;
