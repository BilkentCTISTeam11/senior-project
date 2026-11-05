-- CV2-05v-3a/3b e2e fixture: two synthetic product families cloned from demo-seed products (run AFTER `pnpm seed`).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/web/e2e/fixtures/family-variants.sql
--
-- Only ever run it on a scratch / e2e database. Idempotent: it removes its own rows (slugs `e2e-fam-%`) first.
--
-- Family "sofa" (kanepe, vendor of mercan-ikili-kanepe): colour x2, material, size (too wide for the e2e room), photo chip.
-- Family "mirror" (ayna, vendor of kemer-boy-aynasi): colour, colour + floor stand (the one mount-differing member).
--   The category rule of `ayna` is {WALL}; a floor mirror is therefore outside its siblings' effective anchors
--   once placed on the floor, which is the FLOOR -> WALL re-mount case of the swap plan.
-- Refuse anything but a scratch e2e database (CI never runs this file; a dev or live database must never see it).
DO $$
BEGIN
  IF current_database() !~ '_e2e$' THEN
    RAISE EXCEPTION 'family-variants.sql refuses to run on database "%": its name must end in _e2e', current_database();
  END IF;
END $$;

BEGIN;

DELETE FROM product_family_members WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'e2e-fam-%');
DELETE FROM product_families f WHERE NOT EXISTS (SELECT 1 FROM product_family_members m WHERE m.family_id = f.id)
  AND f.id LIKE 'e2e-fam-%';
DELETE FROM products WHERE slug LIKE 'e2e-fam-%';

DO $$
DECLARE
  m record;
  new_id text;
  src_id text;
  img_id text;
BEGIN
  INSERT INTO product_families (id, vendor_id)
  SELECT 'e2e-fam-sofa', vendor_id FROM products WHERE slug = 'mercan-ikili-kanepe';
  INSERT INTO product_families (id, vendor_id)
  SELECT 'e2e-fam-mirror', vendor_id FROM products WHERE slug = 'kemer-boy-aynasi';

  FOR m IN
    SELECT * FROM (VALUES
      -- family, slug suffix, name tail, source product, image source, label, axis, colour, default, sort, w, d, h, price, anchor
      ('e2e-fam-sofa','sofa-gri',   'Gri',        'mercan-ikili-kanepe','mercan-ikili-kanepe','Gri',        'COLOUR',   '#8e8e8e', true,  0, 1.68, 0.88, 0.84, 58900, 'FLOOR'),
      ('e2e-fam-sofa','sofa-bej',   'Bej',        'mercan-ikili-kanepe','mercan-ikili-kanepe','Bej',        'COLOUR',   '#d8c8a8', false, 1, 1.68, 0.88, 0.84, 58900, 'FLOOR'),
      ('e2e-fam-sofa','sofa-deri',  'Deri',       'mercan-ikili-kanepe','mercan-ikili-kanepe','Deri',       'MATERIAL', NULL,      false, 2, 1.68, 0.88, 0.84, 64900, 'FLOOR'),
      ('e2e-fam-sofa','sofa-buyuk', 'Büyük boy',  'mercan-ikili-kanepe','mercan-ikili-kanepe','460 cm',     'SIZE',     NULL,      false, 3, 4.60, 0.88, 0.84, 99900, 'FLOOR'),
      ('e2e-fam-sofa','sofa-foto',  'Model 5',    'mercan-ikili-kanepe','nisan-kadife-koltuk','Seçenek 5',  'OTHER',    NULL,      false, 4, 1.68, 0.88, 0.84, 61900, 'FLOOR'),
      ('e2e-fam-mirror','mirror-siyah','Siyah',   'kemer-boy-aynasi','kemer-boy-aynasi','Siyah',         'COLOUR', '#1a1a1a', true,  0, 0.72, 0.05, 1.70, 19800, 'WALL'),
      ('e2e-fam-mirror','mirror-zemin','Siyah zemin','kemer-boy-aynasi','kemer-boy-aynasi','Siyah · Zemin','COLOUR', '#1a1a1a', false, 1, 0.72, 0.30, 1.70, 19800, 'FLOOR'),
      ('e2e-fam-mirror','mirror-altin','Altın',   'kemer-boy-aynasi','kemer-boy-aynasi','Altın',         'COLOUR', '#c9a227', false, 2, 0.72, 0.05, 1.70, 21800, 'WALL')
    ) AS t(fam, suffix, tail, src, imgsrc, label, axis, hex, is_default, sort, w, d, h, price, anchor)
  LOOP
    new_id := gen_random_uuid()::text;
    SELECT id INTO src_id FROM products WHERE slug = m.src;
    INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, currency, width, depth, height,
                          anchor_type, fixture_type, materials, colours, style_tags, status, updated_at, content_version,
                          moderated_version, moderated_at, kind, average_score, review_count)
    SELECT new_id, vendor_id, category_id, 'E2E ' || p.name || ', ' || m.tail, 'e2e-fam-' || m.suffix, p.description,
           m.price, p.currency, m.w, m.d, m.h, m.anchor::"AnchorType", p.fixture_type, p.materials, p.colours, p.style_tags,
           'ACTIVE', now(), p.content_version, p.content_version, now(), 'OBJECT', 0, 0
      FROM products p WHERE p.id = src_id;
    INSERT INTO assets_3d (id, product_id, tier, source_format, glb_object_key, glb_url, thumbnail_url, triangle_count, file_size,
                           bounds_width, bounds_depth, bounds_height, version, status, is_current, updated_at)
    SELECT gen_random_uuid()::text, new_id, tier, source_format, glb_object_key, glb_url, thumbnail_url, triangle_count, file_size,
           m.w, m.d, m.h, version, 'VALIDATED', true, now()
      FROM assets_3d WHERE product_id = src_id AND is_current AND status = 'VALIDATED' LIMIT 1;
    INSERT INTO product_images (id, product_id, object_key, url, width, height, sort_order)
    SELECT gen_random_uuid()::text, new_id, i.object_key, i.url, i.width, i.height, i.sort_order
      FROM product_images i JOIN products ip ON ip.id = i.product_id WHERE ip.slug = m.imgsrc;
    INSERT INTO product_family_members (product_id, family_id, label, axis, colour_hex, is_default, sort_order)
    VALUES (new_id, m.fam, m.label, m.axis::"FamilyAxis", m.hex, m.is_default, m.sort);
  END LOOP;
END $$;

COMMIT;
