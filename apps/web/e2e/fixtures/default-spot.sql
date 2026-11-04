-- CV2-16c2 e2e fixture: the default ceiling spot (CV2-16c1 `spot-slim-100`, fixed id) and one ordinary floor product for the
-- `newRoom` + `place` case, owned by an approved test vendor. Run AFTER `prisma migrate deploy` + the production bootstrap:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/web/e2e/fixtures/default-spot.sql
--
-- Only ever on a scratch database (`keyif_cv216_scratch_<8 hex>`, created and dropped by apps/api/test/run-default-spots.cjs).
-- Idempotent: it removes its own rows (ids `cv216c2-%`, the fixed spot id) first. No object storage: the GLB URLs point at
-- `/cv216c2-assets/`, which the Playwright spec answers locally from the committed seed model.
DO $$
BEGIN
  IF current_database() !~ '^keyif_cv216_scratch_[0-9a-f]{8}$' THEN
    RAISE EXCEPTION 'default-spot.sql refuses to run on database "%": scratch databases only', current_database();
  END IF;
END $$;

BEGIN;

DELETE FROM assets_3d WHERE product_id IN ('9b0a658e-f766-579a-9ce0-09fc8bfebf02', '0192f0a1-7c3e-7000-8000-00000016c2a1', 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952');
DELETE FROM products WHERE id IN ('9b0a658e-f766-579a-9ce0-09fc8bfebf02', '0192f0a1-7c3e-7000-8000-00000016c2a1', 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952');
DELETE FROM vendor_profiles WHERE id = 'cv216c2-vendor';
DELETE FROM users WHERE id = 'cv216c2-vendor-user';

INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
VALUES ('cv216c2-vendor-user', 'cv216c2-vendor@test.local', 'x', 'VENDOR_USER', 'Renoda Stüdyo (test)', true, now());
INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at)
SELECT 'cv216c2-vendor', 'cv216c2-vendor-user', 'Renoda Stüdyo Test', 'cv216c2-renoda-studyo', '2222222222', id, 'APPROVED', now()
  FROM plan_definitions WHERE code = 'vendor_free';

INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, currency, width, depth, height, kind,
                      anchor_type, fixture_type, status, updated_at)
SELECT '9b0a658e-f766-579a-9ce0-09fc8bfebf02', 'cv216c2-vendor', id, 'Sıva Üstü İnce LED Spot Ø100', 'cv216c2-ince-led-spot',
       'Sıva üstü LED spot, Ø 100 × 35 mm, beyaz.', 250, 'TRY', 0.1, 0.1, 0.035, 'OBJECT', 'CEILING', 'SPOT', 'ACTIVE', now()
  FROM categories WHERE slug = 'spot';
INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, currency, width, depth, height, kind,
                      anchor_type, fixture_type, status, updated_at)
SELECT '0192f0a1-7c3e-7000-8000-00000016c2a1', 'cv216c2-vendor', id, 'E2E Tabure', 'cv216c2-tabure', 'Test taburesi.', 1000, 'TRY', 0.4, 0.4, 0.45,
       'OBJECT', 'FLOOR', 'NONE', 'ACTIVE', now()
  FROM categories WHERE slug = 'tabure';
-- CV2-16c2 §11: the Ø200 size (3000 lm) of the same family, for the brightness comparison.
INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, currency, width, depth, height, kind,
                      anchor_type, fixture_type, status, updated_at)
SELECT 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952', 'cv216c2-vendor', id, 'Sıva Üstü İnce LED Spot Ø200', 'cv216c2-ince-led-spot-200',
       'Sıva üstü LED spot, Ø 200 × 45 mm, beyaz.', 800, 'TRY', 0.2, 0.2, 0.045, 'OBJECT', 'CEILING', 'SPOT', 'ACTIVE', now()
  FROM categories WHERE slug = 'spot';
UPDATE products SET moderated_version = content_version, moderated_at = now()
 WHERE id IN ('9b0a658e-f766-579a-9ce0-09fc8bfebf02', '0192f0a1-7c3e-7000-8000-00000016c2a1', 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952');

INSERT INTO assets_3d (id, product_id, tier, source_format, glb_url, triangle_count, file_size, bounds_width, bounds_depth,
                       bounds_height, version, status, is_current, updated_at)
VALUES
  ('cv216c2-spot-asset', '9b0a658e-f766-579a-9ce0-09fc8bfebf02', 'TIER1_TEAM', 'GLB',
   'http://localhost:5274/cv216c2-assets/spot.glb', 200, 4096, 0.1, 0.1, 0.035, 1, 'VALIDATED', true, now()),
  ('cv216c2-stool-asset', '0192f0a1-7c3e-7000-8000-00000016c2a1', 'TIER1_TEAM', 'GLB',
   'http://localhost:5274/cv216c2-assets/stool.glb', 12, 1024, 0.4, 0.4, 0.45, 1, 'VALIDATED', true, now()),
  ('cv216c2-spot200-asset', 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952', 'TIER1_TEAM', 'GLB',
   'http://localhost:5274/cv216c2-assets/spot-200.glb', 200, 4096, 0.2, 0.2, 0.045, 1, 'VALIDATED', true, now());

-- Both products must exist: a missing category slug would silently insert nothing.
DO $$
BEGIN
  IF (SELECT count(*) FROM products WHERE id IN ('9b0a658e-f766-579a-9ce0-09fc8bfebf02', '0192f0a1-7c3e-7000-8000-00000016c2a1', 'db583ed9-dc35-5cbe-9d34-e1e1e2e68952')) <> 3 THEN
    RAISE EXCEPTION 'default-spot.sql: a category (spot or tabure) is missing';
  END IF;
END $$;

COMMIT;
