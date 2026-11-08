-- CV2-04g S2b/S4 e2e fixture: a Family B (deep anti-glare) recessed spot family of three SIZE members, owned by an approved test vendor.
-- Nominal size = cut-out, ring = cut-out + 16 mm; min drops 15 / 25 / 40 mm. Run AFTER `prisma migrate deploy` + the production
-- bootstrap, only on a scratch database (`keyif_cv216_scratch_<8 hex>`, created and dropped by apps/api/test/run-recessed-ceiling.cjs).
-- Idempotent. No object storage: the GLB URL points at `/cv204g-assets/`, answered locally by the Playwright spec from the committed seed model.
DO $$
BEGIN
  IF current_database() !~ '^keyif_cv216_scratch_[0-9a-f]{8}$' THEN
    RAISE EXCEPTION 'recess-deep-spot.sql refuses to run on database "%": scratch databases only', current_database();
  END IF;
END $$;

BEGIN;

DELETE FROM product_family_members WHERE family_id = 'cv204g-deep-family';
DELETE FROM product_families WHERE id = 'cv204g-deep-family';
DELETE FROM assets_3d WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'cv204g-derin-spot-%');
DELETE FROM products WHERE slug LIKE 'cv204g-derin-spot-%';
DELETE FROM vendor_profiles WHERE id = 'cv204g-deep-vendor';
DELETE FROM users WHERE id = 'cv204g-deep-vendor-user';

INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
VALUES ('cv204g-deep-vendor-user', 'cv204g-deep-vendor@test.local', 'x', 'VENDOR_USER', 'Derin Spot Stüdyo (test)', true, now());
INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at)
SELECT 'cv204g-deep-vendor', 'cv204g-deep-vendor-user', 'Derin Spot Stüdyo Test', 'cv204g-derin-studyo', '4444444444', id, 'APPROVED', now()
  FROM plan_definitions WHERE code = 'vendor_free';
INSERT INTO product_families (id, vendor_id) VALUES ('cv204g-deep-family', 'cv204g-deep-vendor');

DO $$
DECLARE
  m record;
  pid text;
BEGIN
  FOR m IN
    SELECT * FROM (VALUES
      -- id suffix, slug size, label, ring (m), depth (m), price, default, sort
      ('0001', '75',  'Ø75',  0.091, 0.095, 300, true,  0),
      ('0002', '90',  'Ø90',  0.106, 0.105, 340, false, 1),
      ('0003', '110', 'Ø110', 0.126, 0.120, 380, false, 2)
    ) AS t(suffix, size, label, ring, depth, price, is_default, sort)
  LOOP
    pid := '0192f0a1-7c3e-7000-8000-0000004b' || m.suffix;
    INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, currency, width, depth, height, kind,
                          anchor_type, fixture_type, status, updated_at)
    SELECT pid, 'cv204g-deep-vendor', id, 'E2E Derin Spot Ø' || m.size, 'cv204g-derin-spot-' || m.size,
           'Derin kasalı, kamaşmasız tavan spotu. Asma tavan gerektirir.', m.price, 'TRY', m.ring, m.ring, m.depth + 0.003,
           'OBJECT', 'CEILING', 'SPOT', 'ACTIVE', now()
      FROM categories WHERE slug = 'spot';
    UPDATE products SET moderated_version = content_version, moderated_at = now() WHERE id = pid;
    INSERT INTO assets_3d (id, product_id, tier, source_format, glb_url, triangle_count, file_size, bounds_width, bounds_depth,
                           bounds_height, version, status, is_current, recess_depth, recess_shape, updated_at)
    VALUES ('cv204g-deep-asset-' || m.size, pid, 'TIER1_TEAM', 'GLB', 'http://localhost:5274/cv204g-assets/spot.glb', 1200, 4096,
            m.ring, m.ring, m.depth + 0.003, 1, 'VALIDATED', true, m.depth, 'CIRCLE', now());
    INSERT INTO product_family_members (product_id, family_id, label, axis, colour_hex, is_default, sort_order)
    VALUES (pid, 'cv204g-deep-family', m.label, 'SIZE'::"FamilyAxis", NULL, m.is_default, m.sort);
  END LOOP;
END $$;

DO $$
BEGIN
  IF (SELECT count(*) FROM products WHERE slug LIKE 'cv204g-derin-spot-%') <> 3
     OR (SELECT count(*) FROM product_family_members WHERE family_id = 'cv204g-deep-family') <> 3 THEN
    RAISE EXCEPTION 'recess-deep-spot.sql: fixture rows missing (category slug spot absent?)';
  END IF;
END $$;

COMMIT;
