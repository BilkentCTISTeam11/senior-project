-- CV3-01b-1 review (C1/S1, S2): fail-closed guards for the two reserved identities CV3-01b keys on.
-- Forward-only. Adds two CHECKs and two triggers; rewrites no row. Preflight is read-only and stops the deploy when a
-- reserved identity is already held by someone else (nothing is repaired).
--  * The configurable-module leaf `mutfak-modulu`: every exclusivity rule (config_template_consistency, the vendor/CSV/
--    importer refusals, template authoring) finds it by slug, so its slug, parent and HIDDEN status are fixed, it gets no
--    children and cannot be deleted, no other row may take its slug, and its placement rule cannot change or go away.
--    Opening the leaf (05a) is a migration, not an admin edit. Refused with 23514 config_module_category_reserved.
--  * The platform line owner's fixed address and store slug (apps/api/src/config-lines/platform-owner.ts) belong only to
--    the fixed ids, so registration can never squat them and block authoring.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE lower(email) = 'platform-lines@renoda.invalid' AND id <> '599e2d9f-163e-58d7-9181-ca677bf2b403') THEN
    RAISE EXCEPTION 'cv3_reserved_guards preflight: platform-lines@renoda.invalid belongs to another account';
  END IF;
  IF EXISTS (SELECT 1 FROM vendor_profiles WHERE slug = 'renoda-standart-seri' AND id <> '186fb96a-720c-5213-bb10-b76255bbb527') THEN
    RAISE EXCEPTION 'cv3_reserved_guards preflight: the store slug renoda-standart-seri belongs to another vendor';
  END IF;
END $$;

ALTER TABLE "users" ADD CONSTRAINT "users_platform_owner_email_reserved"
  CHECK (lower("email") <> 'platform-lines@renoda.invalid' OR "id" = '599e2d9f-163e-58d7-9181-ca677bf2b403');
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_platform_owner_slug_reserved"
  CHECK ("slug" <> 'renoda-standart-seri' OR "id" = '186fb96a-720c-5213-bb10-b76255bbb527');

CREATE FUNCTION "config_module_category_guard"() RETURNS trigger AS $$
DECLARE
  reserved CONSTANT text := 'mutfak-modulu';
  refuse boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'categories' THEN
    IF TG_OP = 'DELETE' THEN
      refuse := OLD.slug = reserved;
    ELSIF TG_OP = 'UPDATE' AND OLD.slug = reserved THEN
      refuse := (NEW.slug, NEW.parent_id, NEW.status) IS DISTINCT FROM (OLD.slug, OLD.parent_id, OLD.status);
    ELSE
      -- Another row taking the slug, or a child under the leaf (insert or move).
      refuse := (NEW.slug = reserved AND (TG_OP = 'INSERT' OR OLD.slug IS DISTINCT FROM reserved))
        OR (NEW.parent_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id)
            AND EXISTS (SELECT 1 FROM categories c WHERE c.id = NEW.parent_id AND c.slug = reserved));
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    refuse := EXISTS (SELECT 1 FROM categories c WHERE c.id = OLD.category_id AND c.slug = reserved);
  ELSE
    refuse := EXISTS (SELECT 1 FROM categories c WHERE c.id IN (OLD.category_id, NEW.category_id) AND c.slug = reserved)
      AND (NEW.category_id, NEW.default_anchor, NEW.default_fixture, NEW.allowed_anchors, NEW.carries_items, NEW.accepts_recessed, NEW.default_recess_depth)
          IS DISTINCT FROM (OLD.category_id, OLD.default_anchor, OLD.default_fixture, OLD.allowed_anchors, OLD.carries_items, OLD.accepts_recessed, OLD.default_recess_depth);
  END IF;
  IF refuse THEN
    RAISE EXCEPTION 'The mutfak-modulu category and its placement rule are reserved for configurable modules'
      USING ERRCODE = '23514', CONSTRAINT = 'config_module_category_reserved', TABLE = TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "categories_config_module_guard_trg" BEFORE INSERT OR UPDATE OF "slug", "parent_id", "status" OR DELETE ON "categories"
  FOR EACH ROW EXECUTE FUNCTION "config_module_category_guard"();
CREATE TRIGGER "category_placement_rules_config_module_guard_trg" BEFORE UPDATE OR DELETE ON "category_placement_rules"
  FOR EACH ROW EXECUTE FUNCTION "config_module_category_guard"();
