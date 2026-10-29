-- CV2-05a2: additive leaf only. Preserve existing rows/admin edits; fail closed on topology drift.
DO $$
DECLARE
  decor_id text;
  decor_depth integer;
  decor_parent_id text;
BEGIN
  SELECT id, depth, parent_id INTO decor_id, decor_depth, decor_parent_id FROM categories WHERE slug = 'dekorasyon';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'catalog_kirlent_leaf: dekorasyon parent missing';
  END IF;

  IF decor_depth IS DISTINCT FROM 0 OR decor_parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'catalog_kirlent_leaf: dekorasyon must be a root';
  END IF;

  INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types)
  VALUES (gen_random_uuid()::text, decor_id, 'Kirlent ve Minder', 'Cushions', 'kirlent',
          decor_depth + 1, 9, ARRAY['LIVING', 'BEDROOM', 'KIDS', 'OUTDOOR']::"RoomType"[])
  ON CONFLICT (slug) DO NOTHING;

  IF EXISTS (SELECT 1 FROM categories WHERE slug = 'kirlent' AND parent_id IS DISTINCT FROM decor_id) THEN
    RAISE EXCEPTION 'catalog_kirlent_leaf: existing kirlent has a different parent';
  END IF;
END;
$$;
