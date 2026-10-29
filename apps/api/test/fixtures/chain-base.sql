-- Fixtures for the base-to-head migration chain scenario (test/run-migration-chain.cjs, S2).
-- This file is versioned with the BASE schema: it must run on the schema of the PR base (the live schema), and only uses
-- columns that exist there. It never names a head-only object. Tables the base may not have yet (the surface and opening
-- spec tables of PR #25) are used only when they exist, so the same file serves an older base as well.
-- Do not reuse this file for the head schema (S3 has chain-head.sql). The scenario applies the head migrations afterwards and proves that every row below survives untouched.
DO $$
DECLARE
  has_specs boolean := to_regclass('public.product_surface_specs') IS NOT NULL AND to_regclass('public.product_opening_specs') IS NOT NULL;
BEGIN
  INSERT INTO plan_definitions (id, audience, code, name)
    VALUES ('chain-plan', 'VENDOR', 'chain_vendor_plan', 'Chain vendor');
  INSERT INTO users (id, email, password_hash, name, updated_at)
    VALUES ('chain-user-v', 'chain-vendor@example.test', 'x', 'Chain vendor', now()),
           ('chain-user-u', 'chain-user@example.test', 'x', 'Chain user', now());
  INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at)
    VALUES ('chain-vendor', 'chain-user-v', 'Chain vendor', 'chain-vendor', '0000000000', 'chain-plan', 'APPROVED', now());
  INSERT INTO categories (id, name, slug) VALUES ('chain-cat', 'Chain leaf', 'chain-leaf');

  -- An ordinary object with a variant and an image (the OBJECT control row).
  INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at)
    VALUES ('chain-obj', 'chain-vendor', 'chain-cat', 'Chain object', 'chain-object', 100, 1, 1, 1, 'ACTIVE', now());
  INSERT INTO product_variants (id, product_id, name, type, value) VALUES ('chain-obj-v', 'chain-obj', 'Colour', 'COLOUR', '#ffffff');

  IF has_specs THEN
    -- Written the way PR #25 writes them: placeholder dimensions, kind SURFACE, one spec, in one transaction.
    INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
      VALUES ('chain-surf', 'chain-vendor', 'chain-cat', 'Chain parquet', 'chain-parquet', 180, 1, 1, 0.01, 'SURFACE', 'ACTIVE', now()),
             ('chain-paint', 'chain-vendor', 'chain-cat', 'Chain paint', 'chain-paint', 330, 1, 1, 0.01, 'SURFACE', 'DRAFT', now()),
             ('chain-door', 'chain-vendor', 'chain-cat', 'Chain door', 'chain-door', 900, 0.9, 0.05, 2.1, 'OBJECT', 'ACTIVE', now());
    INSERT INTO product_surface_specs (product_id, targets, price_unit, repeat_width, repeat_height, color_map_url)
      VALUES ('chain-surf', ARRAY['FLOOR']::"SurfaceTarget"[], 'M2', 1, 1, 'http://localhost/chain/color.jpg');
    INSERT INTO product_surface_specs (product_id, targets, price_unit, repeat_width, repeat_height, paint_hex, coverage_m2_per_litre)
      VALUES ('chain-paint', ARRAY['WALL','CEILING']::"SurfaceTarget"[], 'LITRE', 1, 1, '#a3b3a1', 10);
    INSERT INTO product_opening_specs (product_id, opening_type, operation) VALUES ('chain-door', 'DOOR', 'SINGLE_LEAF');
    INSERT INTO product_variants (id, product_id, name, type, value) VALUES ('chain-surf-v', 'chain-surf', 'Finish', 'FINISH', 'matt');
    INSERT INTO product_images (id, product_id, object_key, url) VALUES ('chain-surf-i', 'chain-surf', 'chain/surf.jpg', 'http://localhost/chain/surf.jpg');
  END IF;

  -- A room and a design that references the surface and the door the way PR #25 saves them.
  INSERT INTO rooms (id, name, source, floor_polygon, ceiling_height, document, updated_at)
    VALUES ('chain-room', 'Chain room', 'CONFIGURATOR_RECT', '[[0,0],[4,0],[4,3],[0,3]]'::jsonb, 2.7, '{}'::jsonb, now());
  INSERT INTO designs (id, user_id, room_id, name, scene, updated_at)
    VALUES ('chain-design', 'chain-user-u', 'chain-room', 'Chain design',
      jsonb_build_object('items', '[]'::jsonb, 'productIds', jsonb_build_array('chain-obj', 'chain-surf', 'chain-door')), now());
END
$$;
