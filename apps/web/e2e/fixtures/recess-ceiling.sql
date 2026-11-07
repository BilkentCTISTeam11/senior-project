-- CV2-04g S2 e2e fixture: one Ø100 recessed ceiling spot (CIRCLE flange, model 68 mm, recess_depth 65 mm) owned by an approved test
-- vendor. Run AFTER `prisma migrate deploy` + the production bootstrap, only on a scratch database
-- (`keyif_cv216_scratch_<8 hex>`, created and dropped by apps/api/test/run-recessed-ceiling.cjs). Idempotent. No object storage:
-- the GLB URL points at `/cv204g-assets/`, answered locally by the Playwright spec from the committed seed model.
DO $$
BEGIN
  IF current_database() !~ '^keyif_cv216_scratch_[0-9a-f]{8}$' THEN
    RAISE EXCEPTION 'recess-ceiling.sql refuses to run on database "%": scratch databases only', current_database();
  END IF;
END $$;

BEGIN;

DELETE FROM assets_3d WHERE product_id = '0192f0a1-7c3e-7000-8000-0000004a0001';
DELETE FROM products WHERE id = '0192f0a1-7c3e-7000-8000-0000004a0001';
DELETE FROM vendor_profiles WHERE id = 'cv204g-vendor';
DELETE FROM users WHERE id = 'cv204g-vendor-user';

INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
VALUES ('cv204g-vendor-user', 'cv204g-vendor@test.local', 'x', 'VENDOR_USER', 'Gömme Spot Stüdyo (test)', true, now());
INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at)
SELECT 'cv204g-vendor', 'cv204g-vendor-user', 'Gömme Spot Stüdyo Test', 'cv204g-gomme-studyo', '3333333333', id, 'APPROVED', now()
  FROM plan_definitions WHERE code = 'vendor_free';

INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, currency, width, depth, height, kind,
                      anchor_type, fixture_type, status, updated_at)
SELECT '0192f0a1-7c3e-7000-8000-0000004a0001', 'cv204g-vendor', id, 'E2E Gömme Spot Ø100', 'cv204g-gomme-spot-100',
       'Tavana gömme LED spot, Ø 100, beyaz.', 250, 'TRY', 0.1, 0.1, 0.068, 'OBJECT', 'CEILING', 'SPOT', 'ACTIVE', now()
  FROM categories WHERE slug = 'spot';
UPDATE products SET moderated_version = content_version, moderated_at = now()
 WHERE id = '0192f0a1-7c3e-7000-8000-0000004a0001';

INSERT INTO assets_3d (id, product_id, tier, source_format, glb_url, triangle_count, file_size, bounds_width, bounds_depth,
                       bounds_height, version, status, is_current, recess_depth, recess_shape, updated_at)
VALUES ('cv204g-spot-asset', '0192f0a1-7c3e-7000-8000-0000004a0001', 'TIER1_TEAM', 'GLB',
        'http://localhost:5274/cv204g-assets/spot.glb', 1200, 4096, 0.1, 0.1, 0.068, 1, 'VALIDATED', true, 0.065, 'CIRCLE', now());

DO $$
BEGIN
  IF (SELECT count(*) FROM products WHERE id = '0192f0a1-7c3e-7000-8000-0000004a0001') <> 1
     OR (SELECT count(*) FROM assets_3d WHERE id = 'cv204g-spot-asset') <> 1 THEN
    RAISE EXCEPTION 'recess-ceiling.sql: fixture rows missing (category slug spot absent?)';
  END IF;
END $$;

COMMIT;
