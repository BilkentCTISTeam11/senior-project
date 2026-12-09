-- CV3-09f (docs/tasks/catalog/CV3-09-storage-systems.md §6, §16 R4): the second reserved category leaf `dolap-modulu` ("Dolap Modülü",
-- HIDDEN, under `depolama`) for made-to-measure storage template products, and the two functions that key on the reserved leaf:
--   * config_module_category_guard (20261030130000): the slug, parent and HIDDEN status of the leaf, its childlessness, its
--     deletion and its placement rule are fixed; now for BOTH reserved slugs (`mutfak-modulu`, `dolap-modulu`).
--   * config_template_consistency (20261030120000): hard-coded `mutfak-modulu` for both the exclusive-leaf rule and the template
--     category rule. It now reads the line kind: a template's category must be the leaf of its line's kind (KITCHEN ->
--     mutfak-modulu, STORAGE -> dolap-modulu) and each leaf holds template products only.
-- Both are CREATE OR REPLACE with the same trigger and constraint names (the triggers keep pointing at the functions), so no trigger
-- is dropped or recreated and no existing row is touched. Kitchen behaviour is byte-identical for kitchen lines. The leaf is created
-- BEFORE the guard is replaced (the old guard only knows mutfak-modulu). Placement rule as the kitchen leaf (20261030120100): no
-- anchors listed (the template's module type decides), carries items, accepts recessed guests.
-- The preflight is read-only and fail-closed: a pre-existing `dolap-modulu` must already be a HIDDEN childless leaf under `depolama`
-- holding no products, else the deploy stops and nothing is repaired.
-- INVERSE: forward-only for the leaf (a category row is data). To go back to the 20261030 functions: run the two CREATE OR REPLACE
-- statements from 20261030120000 (config_template_consistency) and 20261030130000 (config_module_category_guard) again, after
--   SELECT product_id FROM product_config_templates t JOIN config_lines l ON l.id = t.line_id WHERE l.kind = 'STORAGE';
-- returns no row (deleting those templates' products first), then DELETE the leaf's placement rule and category row `dolap-modulu`.
-- Older API images are not affected by the leaf; they cannot create a storage template (the 09a admin refusal).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE
  storage_id text;
  storage_depth integer;
  storage_parent_id text;
  leaf_id text;
BEGIN
  SELECT id, depth, parent_id INTO storage_id, storage_depth, storage_parent_id FROM categories WHERE slug = 'depolama';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cv3_storage_module_leaf preflight: depolama parent missing';
  END IF;
  IF storage_depth IS DISTINCT FROM 0 OR storage_parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'cv3_storage_module_leaf preflight: depolama must be a root';
  END IF;

  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
  VALUES (gen_random_uuid()::text, storage_id, 'Dolap Modülü', 'Storage Modules', 'dolap-modulu',
          storage_depth + 1, 100, ARRAY[]::"RoomType"[], 'HIDDEN')
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO leaf_id FROM categories WHERE slug = 'dolap-modulu' AND parent_id IS NOT DISTINCT FROM storage_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cv3_storage_module_leaf preflight: existing dolap-modulu has a different parent';
  END IF;
  IF EXISTS (SELECT 1 FROM categories WHERE parent_id = leaf_id) THEN
    RAISE EXCEPTION 'cv3_storage_module_leaf preflight: dolap-modulu must be a leaf';
  END IF;
  IF EXISTS (SELECT 1 FROM categories WHERE id = leaf_id AND status <> 'HIDDEN') THEN
    RAISE EXCEPTION 'cv3_storage_module_leaf preflight: existing dolap-modulu is not HIDDEN';
  END IF;
  IF EXISTS (SELECT 1 FROM products WHERE category_id = leaf_id) THEN
    RAISE EXCEPTION 'cv3_storage_module_leaf preflight: existing dolap-modulu already holds products';
  END IF;

  INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items,
                                        accepts_recessed, default_recess_depth, updated_at)
  VALUES (leaf_id, 'FLOOR', 'NONE', ARRAY[]::"AnchorType"[], true, true, NULL, CURRENT_TIMESTAMP)
  ON CONFLICT (category_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION "config_module_category_guard"() RETURNS trigger AS $$
DECLARE
  reserved CONSTANT text[] := ARRAY['mutfak-modulu', 'dolap-modulu'];
  refuse boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'categories' THEN
    IF TG_OP = 'DELETE' THEN
      refuse := OLD.slug = ANY (reserved);
    ELSIF TG_OP = 'UPDATE' AND OLD.slug = ANY (reserved) THEN
      refuse := (NEW.slug, NEW.parent_id, NEW.status) IS DISTINCT FROM (OLD.slug, OLD.parent_id, OLD.status);
    ELSE
      -- Another row taking a reserved slug, or a child under a leaf (insert or move).
      refuse := (NEW.slug = ANY (reserved) AND (TG_OP = 'INSERT' OR OLD.slug IS DISTINCT FROM NEW.slug))
        OR (NEW.parent_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id)
            AND EXISTS (SELECT 1 FROM categories c WHERE c.id = NEW.parent_id AND c.slug = ANY (reserved)));
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    refuse := EXISTS (SELECT 1 FROM categories c WHERE c.id = OLD.category_id AND c.slug = ANY (reserved));
  ELSE
    refuse := EXISTS (SELECT 1 FROM categories c WHERE c.id IN (OLD.category_id, NEW.category_id) AND c.slug = ANY (reserved))
      AND (NEW.category_id, NEW.default_anchor, NEW.default_fixture, NEW.allowed_anchors, NEW.carries_items, NEW.accepts_recessed, NEW.default_recess_depth)
          IS DISTINCT FROM (OLD.category_id, OLD.default_anchor, OLD.default_fixture, OLD.allowed_anchors, OLD.carries_items, OLD.accepts_recessed, OLD.default_recess_depth);
  END IF;
  IF refuse THEN
    RAISE EXCEPTION 'The mutfak-modulu and dolap-modulu categories and their placement rules are reserved for configurable modules'
      USING ERRCODE = '23514', CONSTRAINT = 'config_module_category_reserved', TABLE = TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "config_template_consistency"() RETURNS trigger AS $$
DECLARE
  pid text;
  r RECORD;
  expected_leaf text;
BEGIN
  IF TG_TABLE_NAME = 'products' THEN pid := NEW.id; ELSE pid := NEW.product_id; END IF;
  SELECT p.kind AS kind, p.is_bundle AS is_bundle, p.price AS price, p.vendor_id AS vendor_id, c.slug AS category_slug,
         t.product_id IS NOT NULL AS templated, l.owner_vendor_id AS owner_vendor_id, l.kind AS line_kind
    INTO r
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN product_config_templates t ON t.product_id = p.id
    LEFT JOIN config_lines l ON l.id = t.line_id
   WHERE p.id = pid
     FOR SHARE OF p;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT r.templated THEN
    IF TG_TABLE_NAME = 'product_config_template_revs' THEN
      RAISE EXCEPTION 'A template revision requires its template' USING ERRCODE = '23514', CONSTRAINT = 'product_config_template_revs_template_required', TABLE = 'product_config_template_revs';
    END IF;
    IF r.category_slug IN ('mutfak-modulu', 'dolap-modulu') THEN
      RAISE EXCEPTION 'The mutfak-modulu and dolap-modulu categories hold configurable template products only' USING ERRCODE = '23514', CONSTRAINT = 'config_module_category_exclusive', TABLE = 'products';
    END IF;
    RETURN NULL;
  END IF;
  -- The leaf of the line's kind (R4). An unknown kind maps to no leaf, so such a template is refused fail-closed.
  expected_leaf := CASE r.line_kind::text WHEN 'KITCHEN' THEN 'mutfak-modulu' WHEN 'STORAGE' THEN 'dolap-modulu' END;
  IF r.kind <> 'OBJECT' OR r.is_bundle OR r.price <> 0 THEN
    RAISE EXCEPTION 'A template product is a price-0 OBJECT product, not a bundle' USING ERRCODE = '23514', CONSTRAINT = 'config_template_product_shape', TABLE = 'product_config_templates';
  ELSIF r.vendor_id IS DISTINCT FROM r.owner_vendor_id THEN
    RAISE EXCEPTION 'A template product belongs to its line owner' USING ERRCODE = '23514', CONSTRAINT = 'config_template_vendor_match', TABLE = 'product_config_templates';
  ELSIF expected_leaf IS NULL OR r.category_slug <> expected_leaf THEN
    RAISE EXCEPTION 'A template product is filed under the module leaf of its line kind (% for a % line)', expected_leaf, r.line_kind USING ERRCODE = '23514', CONSTRAINT = 'config_template_category', TABLE = 'product_config_templates';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
