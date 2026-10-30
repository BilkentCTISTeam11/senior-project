-- Fixtures for the row-level contract scenario (test/run-migration-chain.cjs, S3).
-- This file is versioned with the HEAD schema: it runs on the database built from the checkout, so a change that adds a
-- NOT NULL column or renames one updates this file freely. S2 uses its own copy, chain-base.sql, which stays valid on the PR base.
DO $$
DECLARE
  has_specs boolean := to_regclass('public.product_surface_specs') IS NOT NULL AND to_regclass('public.product_opening_specs') IS NOT NULL;
  has_config boolean := to_regclass('public.config_lines') IS NOT NULL;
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

  IF has_config THEN
    -- CV3-01b: the platform owner (SUSPENDED, bound by platform_vendors), its PLATFORM line and one template product in the
    -- exclusive leaf, written the way the admin API writes them: product, revision 1, template, all in this transaction.
    INSERT INTO users (id, email, password_hash, role, name, updated_at)
      VALUES ('chain-user-p', 'chain-platform@example.invalid', 'x', 'VENDOR_USER', 'Chain platform', now());
    INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at)
      VALUES ('chain-platform', 'chain-user-p', 'Chain platform', 'chain-platform', 'platform', 'chain-plan', 'SUSPENDED', now());
    INSERT INTO platform_vendors (vendor_id, purpose) VALUES ('chain-platform', 'CONFIG_LINE');
    INSERT INTO config_lines (id, slug, owner_vendor_id, owner_kind, name, kind, carcass_defaults, options, updated_at)
      VALUES ('chain-line', 'chain-line', 'chain-platform', 'PLATFORM', 'Chain line', 'KITCHEN', '{}'::jsonb,
              '{"frontFinish": [], "handle": [], "carcass": [], "worktop": []}'::jsonb, now());
    INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at)
      VALUES ('chain-tpl', 'chain-platform', (SELECT id FROM categories WHERE slug = 'mutfak-modulu'), 'Chain base unit',
              'chain-base-unit', 0, 0.6, 0.56, 0.72, 'ACTIVE', now());
    INSERT INTO product_config_template_revs (product_id, rev, payload_version, payload, created_by_id)
      VALUES ('chain-tpl', 1, 1, '{"params": {"width": {"min": 0.3, "max": 1.2}, "height": {"min": 0.72, "max": 0.72}, "depth": {"min": 0.56, "max": 0.56}}, "options": {}, "finishKinds": []}'::jsonb, 'chain-user-u');
    INSERT INTO product_config_templates (product_id, line_id, module_type, current_rev, updated_at)
      VALUES ('chain-tpl', 'chain-line', 'BASE', 1, now());
  END IF;

  -- A room and a design that references the surface and the door the way PR #25 saves them.
  INSERT INTO rooms (id, name, source, floor_polygon, ceiling_height, document, updated_at)
    VALUES ('chain-room', 'Chain room', 'CONFIGURATOR_RECT', '[[0,0],[4,0],[4,3],[0,3]]'::jsonb, 2.7, '{}'::jsonb, now());
  INSERT INTO designs (id, user_id, room_id, name, scene, updated_at)
    VALUES ('chain-design', 'chain-user-u', 'chain-room', 'Chain design',
      jsonb_build_object('items', '[]'::jsonb, 'productIds', jsonb_build_array('chain-obj', 'chain-surf', 'chain-door')), now());
END
$$;
