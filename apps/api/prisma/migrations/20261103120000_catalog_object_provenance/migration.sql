-- CV2-16c1 M5 (spec docs/tasks/catalog/CV2-16c1-spot-product.md §4): provenance for imported OBJECT products of the CV2-16 object waves
-- (`--kind object`, source `renoda-blender`). Additive: no existing row is read-modified or rewritten. 1. batch kind BULK_OBJECT;
-- 2. catalog_source_products accepts `renoda-blender` with the key `renoda-blender:<assetId>`; 3. (rev 5, folded in: M5 only ever ran on
-- dropped scratch databases) catalog_source_families accepts `renoda-blender` (the size families). catalog_source_models /
-- catalog_source_images need nothing new (no source or key CHECK on them). Constraint names are never guessed: the two CHECKs of catalog_source_products are found in
-- pg_constraint by their columns (conkey, compared as a set) and must carry the M4 names; the postcondition asserts the result by name and conkey.
SET LOCAL lock_timeout = '10s';   -- house pattern (20261102130000_catalog_surface_provenance)

-- 1. Batch kinds: the one CHECK on {kind} found by conkey (no definition text match), name-checked, replaced; postcondition by conkey.
DO $$
DECLARE
  kind_attnum smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_import_batches'::regclass AND attname = 'kind');
  kind_checks text[];
BEGIN
  SELECT array_agg(conname ORDER BY conname) INTO kind_checks FROM pg_constraint
    WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c' AND conkey && ARRAY[kind_attnum];
  IF kind_checks IS DISTINCT FROM ARRAY['catalog_import_batches_kind_check']::text[] THEN
    RAISE EXCEPTION 'expected exactly one kind CHECK on catalog_import_batches (catalog_import_batches_kind_check), found %', kind_checks;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c'
                   AND conname = 'catalog_import_batches_kind_check' AND conkey @> ARRAY[kind_attnum] AND conkey <@ ARRAY[kind_attnum]) THEN
    RAISE EXCEPTION 'expected exactly one kind CHECK on catalog_import_batches: catalog_import_batches_kind_check is not on {kind} alone';
  END IF;
  ALTER TABLE catalog_import_batches DROP CONSTRAINT catalog_import_batches_kind_check;
  ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check
    CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','BULK_SURFACE','BULK_OBJECT','DEACTIVATE','REACTIVATE'));
  SELECT array_agg(conname ORDER BY conname) INTO kind_checks FROM pg_constraint
    WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c' AND conkey && ARRAY[kind_attnum];
  IF kind_checks IS DISTINCT FROM ARRAY['catalog_import_batches_kind_check']::text[]
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c'
                      AND conname = 'catalog_import_batches_kind_check' AND conkey @> ARRAY[kind_attnum] AND conkey <@ ARRAY[kind_attnum]) THEN
    RAISE EXCEPTION 'expected exactly one kind CHECK on catalog_import_batches after the replacement, found %', kind_checks;
  END IF;
END $$;

-- 2. catalog_source_products accepts `renoda-blender` with the key `renoda-blender:<assetId>`. catalog_source_models / catalog_source_images
-- need nothing new (no source or key CHECK on them). Constraint names are never guessed: the two CHECKs of catalog_source_products are found in
-- pg_constraint by their columns (conkey, compared as a set) and must carry the M4 names; the postcondition asserts the result by name and conkey.
SET LOCAL lock_timeout = '10s';   -- house pattern (20261102130000_catalog_surface_provenance)

-- 1. Batch kinds: the full union, then exactly one kind CHECK.
ALTER TABLE catalog_import_batches DROP CONSTRAINT IF EXISTS catalog_import_batches_kind_check;
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check
  CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','BULK_SURFACE','BULK_OBJECT','DEACTIVATE','REACTIVATE'));
DO $$ BEGIN
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%kind%') <> 1 THEN
    RAISE EXCEPTION 'expected exactly one kind CHECK on catalog_import_batches';
  END IF;
END $$;

-- 2. catalog_source_products: source and key CHECKs replaced (renoda-blender added).
DO $$
DECLARE
  src_attnum smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_products'::regclass AND attname = 'source');
  key_attnum smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_products'::regclass AND attname = 'product_key');
  source_checks text[];
  key_checks text[];
  found_checks text[];
BEGIN
  SELECT array_agg(conname ORDER BY conname) INTO source_checks FROM pg_constraint
    WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
      AND conkey @> ARRAY[src_attnum] AND conkey <@ ARRAY[src_attnum];
  SELECT array_agg(conname ORDER BY conname) INTO key_checks FROM pg_constraint
    WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
      AND conkey @> ARRAY[src_attnum, key_attnum] AND conkey <@ ARRAY[src_attnum, key_attnum];
  IF coalesce(array_length(source_checks, 1), 0) <> 1 OR coalesce(array_length(key_checks, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'catalog_source_products: expected exactly one CHECK on {source} and one on {source,product_key}, found % and %',
      source_checks, key_checks;
  END IF;
  IF source_checks[1] <> 'catalog_source_products_source_check' OR key_checks[1] <> 'catalog_source_products_key_check' THEN
    RAISE EXCEPTION 'catalog_source_products: unexpected CHECK names % and %', source_checks[1], key_checks[1];
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
               AND conkey && ARRAY[src_attnum, key_attnum] AND conname NOT IN (source_checks[1], key_checks[1])) THEN
    RAISE EXCEPTION 'catalog_source_products: an unexpected CHECK touches source or product_key';
  END IF;
  EXECUTE format('ALTER TABLE catalog_source_products DROP CONSTRAINT %I', source_checks[1]);
  EXECUTE format('ALTER TABLE catalog_source_products DROP CONSTRAINT %I', key_checks[1]);

  ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_source_check
    CHECK (source IN ('abo','renoda-fixture','renoda-sam3d','renoda-paint','ambientcg','polyhaven','renoda-blender'));
  ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_key_check
    CHECK ((source IN ('abo','renoda-fixture','renoda-sam3d') AND product_key ~ ('^' || source || ':family:[a-f0-9]{32}$'))
        OR (source IN ('renoda-paint','ambientcg','polyhaven') AND product_key ~ ('^' || source || ':[a-z0-9-]{1,64}$'))
        OR (source = 'renoda-blender' AND product_key ~ '^renoda-blender:[a-z0-9-]{1,64}$'));

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
                   AND conname = 'catalog_source_products_source_check' AND conkey @> ARRAY[src_attnum] AND conkey <@ ARRAY[src_attnum])
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
                   AND conname = 'catalog_source_products_key_check'
                   AND conkey @> ARRAY[src_attnum, key_attnum] AND conkey <@ ARRAY[src_attnum, key_attnum]) THEN
    RAISE EXCEPTION 'catalog_source_products: postcondition failed (expected the two CV2-16c1 CHECKs)';
  END IF;
  SELECT array_agg(conname ORDER BY conname) INTO found_checks FROM pg_constraint
    WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c' AND conkey && ARRAY[src_attnum, key_attnum];
  IF found_checks IS DISTINCT FROM ARRAY['catalog_source_products_key_check', 'catalog_source_products_source_check']::text[] THEN
    RAISE EXCEPTION 'catalog_source_products: CHECKs on source/product_key are %, expected exactly the two new ones', found_checks;
  END IF;
END $$;

-- 3. catalog_source_families: the one CHECK on {source} found by name and conkey, replaced; every existing row (the ABO families) must
--    still satisfy it (ADD CONSTRAINT validates them; asserted again explicitly), postcondition by conkey.
DO $$
DECLARE
  fsrc smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_families'::regclass AND attname = 'source');
  fchecks text[];
BEGIN
  SELECT array_agg(conname ORDER BY conname) INTO fchecks FROM pg_constraint
    WHERE conrelid = 'catalog_source_families'::regclass AND contype = 'c' AND conkey && ARRAY[fsrc];
  IF fchecks IS DISTINCT FROM ARRAY['catalog_source_families_source_check']::text[]
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_families'::regclass AND contype = 'c'
                      AND conname = 'catalog_source_families_source_check' AND conkey @> ARRAY[fsrc] AND conkey <@ ARRAY[fsrc]) THEN
    RAISE EXCEPTION 'catalog_source_families: expected exactly catalog_source_families_source_check on {source}, found %', fchecks;
  END IF;
  ALTER TABLE catalog_source_families DROP CONSTRAINT catalog_source_families_source_check;
  ALTER TABLE catalog_source_families ADD CONSTRAINT catalog_source_families_source_check
    CHECK (source IN ('abo','renoda-blender'));
  SELECT array_agg(conname ORDER BY conname) INTO fchecks FROM pg_constraint
    WHERE conrelid = 'catalog_source_families'::regclass AND contype = 'c' AND conkey && ARRAY[fsrc];
  IF fchecks IS DISTINCT FROM ARRAY['catalog_source_families_source_check']::text[]
     OR EXISTS (SELECT 1 FROM catalog_source_families WHERE source NOT IN ('abo','renoda-blender')) THEN
    RAISE EXCEPTION 'catalog_source_families: postcondition failed (CHECKs %, or an existing row outside abo/renoda-blender)', fchecks;
  END IF;
END $$;

-- Inverse (operator reset on a scratch or rehearsal copy only; refuses while any object row exists). Run every `--|` line in ONE
-- BEGIN … COMMIT (runbook §11.6): the last statement re-asserts the restored CHECKs by conkey and RAISEs (rolling everything back) otherwise.
--| DO $$ BEGIN IF EXISTS (SELECT 1 FROM catalog_source_families WHERE source = 'renoda-blender') OR EXISTS (SELECT 1 FROM catalog_source_products WHERE source = 'renoda-blender') OR EXISTS (SELECT 1 FROM catalog_import_batches WHERE kind = 'BULK_OBJECT') THEN RAISE EXCEPTION 'object rows exist: the M5 inverse refuses'; END IF; END $$;
--| ALTER TABLE catalog_source_families DROP CONSTRAINT catalog_source_families_source_check;
--| ALTER TABLE catalog_source_families ADD CONSTRAINT catalog_source_families_source_check CHECK (source IN ('abo'));
--| ALTER TABLE catalog_source_products DROP CONSTRAINT catalog_source_products_key_check;
--| ALTER TABLE catalog_source_products DROP CONSTRAINT catalog_source_products_source_check;
--| ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_source_check CHECK (source IN ('abo','renoda-fixture','renoda-sam3d','renoda-paint','ambientcg','polyhaven'));
--| ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_key_check CHECK ((source IN ('abo','renoda-fixture','renoda-sam3d') AND product_key ~ ('^' || source || ':family:[a-f0-9]{32}$')) OR (source IN ('renoda-paint','ambientcg','polyhaven') AND product_key ~ ('^' || source || ':[a-z0-9-]{1,64}$')));
--| ALTER TABLE catalog_import_batches DROP CONSTRAINT catalog_import_batches_kind_check;
--| ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','BULK_SURFACE','DEACTIVATE','REACTIVATE'));
--| DO $$ DECLARE src smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_products'::regclass AND attname = 'source'); pk smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_products'::regclass AND attname = 'product_key'); kd smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_import_batches'::regclass AND attname = 'kind'); fs smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_families'::regclass AND attname = 'source'); BEGIN IF (SELECT array_agg(conname::text ORDER BY conname) FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c' AND conkey && ARRAY[src, pk]) IS DISTINCT FROM ARRAY['catalog_source_products_key_check', 'catalog_source_products_source_check']::text[] OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND conname = 'catalog_source_products_source_check' AND conkey @> ARRAY[src] AND conkey <@ ARRAY[src] AND pg_get_constraintdef(oid) NOT LIKE '%renoda-blender%') OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND conname = 'catalog_source_products_key_check' AND conkey @> ARRAY[src, pk] AND conkey <@ ARRAY[src, pk] AND pg_get_constraintdef(oid) NOT LIKE '%renoda-blender%') OR (SELECT array_agg(conname::text ORDER BY conname) FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c' AND conkey && ARRAY[kd]) IS DISTINCT FROM ARRAY['catalog_import_batches_kind_check']::text[] OR EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND conname = 'catalog_import_batches_kind_check' AND pg_get_constraintdef(oid) LIKE '%BULK_OBJECT%') OR (SELECT array_agg(conname::text ORDER BY conname) FROM pg_constraint WHERE conrelid = 'catalog_source_families'::regclass AND contype = 'c' AND conkey && ARRAY[fs]) IS DISTINCT FROM ARRAY['catalog_source_families_source_check']::text[] OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_families'::regclass AND conname = 'catalog_source_families_source_check' AND conkey @> ARRAY[fs] AND conkey <@ ARRAY[fs] AND pg_get_constraintdef(oid) NOT LIKE '%renoda-blender%') THEN RAISE EXCEPTION 'M5 inverse postcondition failed: the restored CHECKs are not the M4 set'; END IF; END $$;
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261103120000_catalog_object_provenance';
