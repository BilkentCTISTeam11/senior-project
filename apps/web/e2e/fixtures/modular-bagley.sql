\set ON_ERROR_STOP on
-- E2E-ONLY FILE. It deletes and creates users, vendors, products and modular systems, and switches a guard trigger off while it
-- does so. It must never run on a development, staging or live database: the next statement stops psql unless the database
-- name ends in `_e2e`, and every block that touches the trigger checks the name again.
--
-- MOD-2 e2e fixture: two Bagley-like vendors (one per Playwright project, so the mobile and desktop runs never share a product)
-- with synthetic OBJECT products of the MOD-0 survey Dove footprints (docs/tasks/catalog/MOD-0-survey.json), under moduler-kanepe,
-- the configurator vendor and an end user (modular-configurator.spec.ts), plus the Stone armless chair, whose footprint is 8.2 cm off (it must be refused in the matrix), and an ANALYST staff user with
-- its own fixed test password (e2e-analyst-password-1).
--
--   psql "$DATABASE_URL" -f apps/web/e2e/fixtures/modular-bagley.sql                    (set up, idempotent)
--   psql "$DATABASE_URL" -v purge_only=1 -f apps/web/e2e/fixtures/modular-bagley.sql    (clean up only)
--
-- It first removes everything it owns (vendors `e2e-bagley-%`, their systems and products, the `e2e-bagley-%@test.local` users).
-- Published systems cannot be deleted while the guard trigger is on, so it is switched off inside that one transaction.

-- Hard stop before any other statement.
SELECT current_database() ~ '_e2e$' AS is_e2e_db \gset
\if :is_e2e_db
\else
  \echo 'modular-bagley.sql refuses to run: the database name must end in _e2e'
  \quit
\endif

BEGIN;

DO $fx$
BEGIN
  IF current_database() !~ '_e2e$' THEN
    RAISE EXCEPTION 'modular-bagley.sql: database "%" is not an e2e database', current_database();
  END IF;
  ALTER TABLE modular_systems DISABLE TRIGGER modular_systems_guard_trg;
  DELETE FROM modular_systems WHERE vendor_id IN (SELECT id FROM vendor_profiles WHERE slug LIKE 'e2e-bagley-%');
  ALTER TABLE modular_systems ENABLE TRIGGER modular_systems_guard_trg;
  DELETE FROM products WHERE slug LIKE 'e2e-bagley-%';
  DELETE FROM vendor_profiles WHERE slug LIKE 'e2e-bagley-%';
  DELETE FROM users WHERE email LIKE 'e2e-bagley-%@test.local';
END $fx$;

COMMIT;

\if :{?purge_only}
  \quit
\endif

BEGIN;

DO $fx$
DECLARE
  lane text;
  uid text;
  vid text;
  plan text;
  cat text;
  p record;
BEGIN
  IF current_database() !~ '_e2e$' THEN
    RAISE EXCEPTION 'modular-bagley.sql: database "%" is not an e2e database', current_database();
  END IF;
  SELECT plan_id INTO plan FROM vendor_profiles WHERE status = 'APPROVED' LIMIT 1;
  SELECT id INTO cat FROM categories WHERE slug = 'moduler-kanepe';
  IF plan IS NULL OR cat IS NULL THEN
    RAISE EXCEPTION 'the e2e database needs an approved vendor and the moduler-kanepe category (run pnpm seed first)';
  END IF;
  FOREACH lane IN ARRAY ARRAY['mobile', 'desktop'] LOOP
    uid := gen_random_uuid()::text;
    vid := gen_random_uuid()::text;
    INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
    VALUES (uid, 'e2e-bagley-' || lane || '@test.local', '!no-login', 'VENDOR_USER', 'E2E Bagley ' || lane, true, now());
    INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, status, plan_id, updated_at)
    VALUES (vid, uid, 'E2E Bagley ' || lane, 'e2e-bagley-' || lane, '0000000000', 'APPROVED', plan, now());
    FOR p IN
      SELECT * FROM (VALUES
        -- slug suffix, name, width (m), depth (m), height (m), price
        ('laf-loveseat',     'Bagley Left-Facing Loveseat, Dove',       1.388, 0.991, 0.989, 49000),
        ('armless-chair',    'Bagley Armless Chair, Dove',              0.674, 1.020, 1.058, 49450),
        ('raf-loveseat',     'Bagley Right-Facing Loveseat, Dove',      1.388, 0.991, 0.989, 49000),
        ('laf-sofa',         'Bagley Left-Facing Sofa, Dove',           1.962, 1.034, 0.946, 59000),
        ('corner',           'Bagley Corner, Dove',                     1.084, 1.146, 1.002, 39000),
        ('laf-corner-sofa',  'Bagley Left-Facing Corner Sofa, Dove',    2.317, 1.061, 0.962, 79000),
        ('wedge',            'Bagley Wedge, Dove',                      1.050, 1.042, 0.937, 45000),
        -- MOD-0: the Stone armless chair is 8.2 cm too small (62.1 x 93.8 cm against 67.4 x 102 cm)
        ('armless-chair-stone', 'Bagley Armless Chair, Stone',          0.621, 0.938, 0.970, 21650)
      ) AS t(suffix, name, w, d, h, price)
    LOOP
      INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at,
                            content_version, moderated_version, moderated_at, kind)
      VALUES (gen_random_uuid()::text, vid, cat, 'E2E ' || p.name, 'e2e-bagley-' || lane || '-' || p.suffix, p.price, p.w, p.d, p.h,
              'ACTIVE', now(), 1, 1, now(), 'OBJECT');
    END LOOP;
  END LOOP;
  -- The configurator vendor (modular-configurator.spec.ts builds its ACTIVE system through the admin API): Dove for every module
  -- of the presets, Linen for only some of them (so the Linen group finish is partial), prices all different.
  uid := gen_random_uuid()::text;
  vid := gen_random_uuid()::text;
  INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
  VALUES (uid, 'e2e-bagley-config@test.local', '!no-login', 'VENDOR_USER', 'E2E Bagley config', true, now());
  INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, status, plan_id, updated_at)
  VALUES (vid, uid, 'E2E Bagley config', 'e2e-bagley-config', '0000000000', 'APPROVED', plan, now());
  FOR p IN
    SELECT * FROM (VALUES
      ('laf-loveseat-dove',  'Cfg Left-Facing Loveseat, Dove',  1.388, 0.991, 0.989, 49000),
      ('armless-chair-dove', 'Cfg Armless Chair, Dove',         0.674, 1.020, 1.058, 49450),
      ('raf-loveseat-dove',  'Cfg Right-Facing Loveseat, Dove', 1.388, 0.991, 0.989, 49000),
      ('corner-dove',        'Cfg Corner, Dove',                1.084, 1.146, 1.002, 39000),
      -- Linen covers three of the four modules: the corner is missing, so the group finish "Linen" is partial.
      ('laf-loveseat-linen',  'Cfg Left-Facing Loveseat, Linen',  1.388, 0.991, 0.989, 31000),
      ('armless-chair-linen', 'Cfg Armless Chair, Linen',         0.674, 1.020, 1.058, 22000),
      ('raf-loveseat-linen',  'Cfg Right-Facing Loveseat, Linen', 1.388, 0.991, 0.989, 30000),
      -- MOD-4: a plain product of the same vendor that no system maps (no "Cfg", so the admin candidate search ignores it)
      ('plain-stool-dove', 'Plain Stool, Dove', 0.45, 0.45, 0.45, 9000)
    ) AS t(suffix, name, w, d, h, price)
  LOOP
    INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at,
                          content_version, moderated_version, moderated_at, kind)
    VALUES (gen_random_uuid()::text, vid, cat, 'E2E ' || p.name, 'e2e-bagley-config-' || p.suffix, p.price, p.w, p.d, p.h,
            'ACTIVE', now(), 1, 1, now(), 'OBJECT');
  END LOOP;
  -- MOD-3b: the editor catalogue lists only products with a current VALIDATED 3D asset, so each configurator product borrows one
  -- (the file of any validated asset already in the e2e database; bounds follow the product's own footprint). No asset in the
  -- database -> no rows, and the editor specs then fail loudly instead of the fixture inventing a file.
  INSERT INTO assets_3d (id, product_id, tier, source_format, glb_object_key, glb_url, thumbnail_url, triangle_count, file_size,
                         bounds_width, bounds_depth, bounds_height, version, status, is_current, updated_at)
  SELECT gen_random_uuid()::text, pr.id, src.tier, src.source_format, src.glb_object_key, src.glb_url, src.thumbnail_url,
         src.triangle_count, src.file_size, pr.width, pr.depth, pr.height, 1, 'VALIDATED', true, now()
    FROM products pr
    CROSS JOIN (SELECT * FROM assets_3d WHERE status = 'VALIDATED' AND is_current ORDER BY id LIMIT 1) src
   WHERE pr.slug LIKE 'e2e-bagley-config-%';
  -- An end user (own fixed test password, onboarding seen) who places the sofa into a room.
  INSERT INTO users (id, email, password_hash, role, name, email_verified, onboarding_seen, updated_at)
  VALUES (gen_random_uuid()::text, 'e2e-bagley-user@test.local',
          '$argon2id$v=19$m=65536,p=4,t=3$14VYWtW0gKtPw+bYCkG12A$HhaBLA/bq9C4CrXYDw8DmHZPwwq7TAqO553R2wfOeuM',
          'END_USER', 'E2E Bagley user', true, true, now());
  -- A read-only staff member with its own fixed test password (argon2id of 'e2e-analyst-password-1', made with the API's
  -- hashPassword). The hash of a real account is never copied.
  uid := gen_random_uuid()::text;
  INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
  VALUES (uid, 'e2e-bagley-analyst@test.local',
          '$argon2id$v=19$m=65536,p=4,t=3$14VYWtW0gKtPw+bYCkG12A$HhaBLA/bq9C4CrXYDw8DmHZPwwq7TAqO553R2wfOeuM',
          'ADMIN', 'E2E Bagley analyst', true, now());
  INSERT INTO admin_members (user_id, role, status, updated_at) VALUES (uid, 'ANALYST', 'ACTIVE', now());
END $fx$;

COMMIT;
