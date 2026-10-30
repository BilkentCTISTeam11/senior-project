-- CV3-01b §3.4: the exclusive leaf for configurable kitchen modules. Additive only (the 20261024090000 kirlent pattern):
-- preserve existing rows and admin edits, fail closed on topology drift. Created HIDDEN (the palette shows it from 05a);
-- only template products may be filed here (trigger config_template_consistency, migration 20261030120000).
-- Placement rule: no category anchors (the product's anchorType, set from its module type, decides), carries items
-- (worktop guests), accepts recessed guests (still gated by RECESS_ENABLED).
-- Not in seed/catalog.json, the frozen trees or the catalogue role table: the leaf is not importable or vendor-pickable.
-- The one change to an existing rule: an EMPTY allowed-anchor list ("the product decides") becomes valid; every other row
-- still needs its default anchor among its allowed ones (the admin placement editor keeps requiring that).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE category_placement_rules DROP CONSTRAINT category_placement_rules_default_allowed_check;
ALTER TABLE category_placement_rules ADD CONSTRAINT category_placement_rules_default_allowed_check
  CHECK (default_anchor = ANY (allowed_anchors) OR cardinality(allowed_anchors) = 0);

DO $$
DECLARE
  kitchen_id text;
  kitchen_depth integer;
  kitchen_parent_id text;
  leaf_id text;
BEGIN
  SELECT id, depth, parent_id INTO kitchen_id, kitchen_depth, kitchen_parent_id FROM categories WHERE slug = 'mutfak';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cv3_kitchen_module_leaf: mutfak parent missing';
  END IF;

  IF kitchen_depth IS DISTINCT FROM 0 OR kitchen_parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'cv3_kitchen_module_leaf: mutfak must be a root';
  END IF;

  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
  VALUES (gen_random_uuid()::text, kitchen_id, 'Mutfak Modülü', 'Kitchen Modules', 'mutfak-modulu',
          kitchen_depth + 1, 3, ARRAY['KITCHEN']::"RoomType"[], 'HIDDEN')
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO leaf_id FROM categories WHERE slug = 'mutfak-modulu' AND parent_id IS NOT DISTINCT FROM kitchen_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cv3_kitchen_module_leaf: existing mutfak-modulu has a different parent';
  END IF;
  IF EXISTS (SELECT 1 FROM categories WHERE parent_id = leaf_id) THEN
    RAISE EXCEPTION 'cv3_kitchen_module_leaf: mutfak-modulu must be a leaf';
  END IF;
  -- Fail closed on a pre-existing leaf (review C3): the exclusivity triggers never re-check old rows, so the leaf must
  -- arrive HIDDEN and empty. Read-only: nothing is repaired.
  IF EXISTS (SELECT 1 FROM categories WHERE id = leaf_id AND status <> 'HIDDEN') THEN
    RAISE EXCEPTION 'cv3_kitchen_module_leaf: existing mutfak-modulu is not HIDDEN';
  END IF;
  IF EXISTS (SELECT 1 FROM products WHERE category_id = leaf_id) THEN
    RAISE EXCEPTION 'cv3_kitchen_module_leaf: existing mutfak-modulu already holds products';
  END IF;

  INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items,
                                        accepts_recessed, default_recess_depth, updated_at)
  VALUES (leaf_id, 'FLOOR', 'NONE', ARRAY[]::"AnchorType"[], true, true, NULL, CURRENT_TIMESTAMP)
  ON CONFLICT (category_id) DO NOTHING;
END;
$$;
