-- Reviewed manual rollback of 20261030120000_cv3_config_templates (CV3-01b). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target
-- the owner named, and only after the API code that reads these tables has been rolled back (or stopped).
--
-- What it keeps hidden (fail-closed, review F4): before anything is dropped, every template product is set INACTIVE and
-- soft-deleted, and the platform owner vendor stays SUSPENDED, so older code (which knows no platform binding) never
-- republishes them through its APPROVED checks. The product, vendor and user rows themselves stay (designs may point at
-- them; they render as unpriced/unknown items).
--
-- Step 0 (before this file): export the authored content, which Step 2 destroys and nothing else holds:
--   \copy (SELECT * FROM config_lines) TO 'config-lines.csv' CSV HEADER
--   \copy (SELECT * FROM product_config_templates) TO 'config-templates.csv' CSV HEADER
--   \copy (SELECT * FROM product_config_template_revs) TO 'config-template-revs.csv' CSV HEADER
--   \copy (SELECT * FROM platform_vendors) TO 'platform-vendors.csv' CSV HEADER
-- If a design still references a template product, Step 1 refuses. To roll back anyway (those items then show as
-- unknown products), acknowledge it in the same session ("--force-orphan"):
--   SET keyif.config_force_orphan = 'yes';
--
-- Run prisma/rollbacks/20261030140000_cv3_carcass_freeze.sql first when that migration is applied (CV3-02a).
-- Run prisma/rollbacks/20261030150000_cv3_template_seed_key.sql before that one when it is applied (CV3-02c).
--
-- The kitchen leaf (20261030120100_cv3_kitchen_module_leaf) is NOT rolled back here: the HIDDEN `mutfak-modulu` category
-- and its rule stay (the hidden template products still reference the category), and that migration stays recorded.

BEGIN;

-- Step 1: refuse to orphan design items silently; hide the template products and keep the owner suspended.
DO $$
DECLARE
  referenced bigint;
BEGIN
  SELECT count(DISTINCT d.id) INTO referenced
    FROM designs d, jsonb_array_elements(CASE WHEN jsonb_typeof(d.scene->'items') = 'array' THEN d.scene->'items' ELSE '[]'::jsonb END) item
   WHERE item->>'productId' IN (SELECT product_id FROM product_config_templates);
  IF referenced > 0 AND coalesce(current_setting('keyif.config_force_orphan', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'config templates rollback: % design(s) reference a template product; SET keyif.config_force_orphan = ''yes'' to orphan them', referenced;
  END IF;
END $$;

UPDATE products SET status = 'INACTIVE', deleted_at = COALESCE(deleted_at, CURRENT_TIMESTAMP)
 WHERE id IN (SELECT product_id FROM product_config_templates);
UPDATE vendor_profiles SET status = 'SUSPENDED' WHERE id IN (SELECT vendor_id FROM platform_vendors) AND status <> 'SUSPENDED';

-- Step 2: drop the triggers, functions, tables and enums the migration added (reverse order).
DROP TRIGGER "vendor_profiles_platform_status_trg" ON "vendor_profiles";
DROP TRIGGER "platform_vendors_owner_trg" ON "platform_vendors";
DROP TRIGGER "config_lines_platform_owner_trg" ON "config_lines";
DROP FUNCTION "platform_owner_consistency"();
DROP TRIGGER "config_lines_owner_immutable_trg" ON "config_lines";
DROP FUNCTION "config_lines_owner_immutable"();
DROP TRIGGER "products_config_template_consistency_trg" ON "products";
DROP TRIGGER "product_config_template_revs_consistency_trg" ON "product_config_template_revs";
DROP TRIGGER "product_config_templates_consistency_trg" ON "product_config_templates";
DROP FUNCTION "config_template_consistency"();
DROP TRIGGER "product_config_templates_content_touch_trg" ON "product_config_templates";
DROP FUNCTION "product_config_templates_content_touch"();
DROP TRIGGER "product_config_templates_guard_trg" ON "product_config_templates";
DROP FUNCTION "product_config_templates_guard"();
DROP TRIGGER "product_config_template_revs_guard_trg" ON "product_config_template_revs";
DROP FUNCTION "product_config_template_revs_guard"();
DROP TRIGGER "product_config_template_revs_object_parent_ins" ON "product_config_template_revs";
DROP TRIGGER "product_config_templates_object_parent_ins" ON "product_config_templates";

DROP TABLE "product_config_templates";
DROP TABLE "product_config_template_revs";
DROP TABLE "config_lines";
DROP TABLE "platform_vendors";
DROP TYPE "ConfigModuleType";
DROP TYPE "ConfigLineStatus";
DROP TYPE "ConfigLineKind";
DROP TYPE "ConfigLineOwnerKind";
DROP TYPE "PlatformVendorPurpose";

-- Step 3: forget the migration (equivalent to `prisma migrate resolve --rolled-back` plus deleting the row), so a
-- corrected migration of the same name is applied again instead of reported as drift.
DELETE FROM _prisma_migrations WHERE migration_name = '20261030120000_cv3_config_templates';

COMMIT;

-- Step 4 (after this file): verify
--   SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261030120000_cv3_config_templates';  -> 0
--   SELECT status FROM vendor_profiles WHERE slug = 'renoda-standart-seri';                                 -> SUSPENDED (or no row)
--   SELECT count(*) FROM products p JOIN categories c ON c.id = p.category_id
--    WHERE c.slug = 'mutfak-modulu' AND (p.status <> 'INACTIVE' OR p.deleted_at IS NULL);                   -> 0
