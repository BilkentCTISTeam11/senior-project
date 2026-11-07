-- CV2-16b1a M4 (spec docs/tasks/catalog/CV2-16b1a-surface-apply-paint.md §5): provenance for imported SURFACE products.
-- Additive: no existing row is read-modified or rewritten. 1. batch kind BULK_SURFACE; 2. catalog_source_products accepts the three
-- surface sources (key `<source>:<assetId>`) and gains record_sha256 (NULL for every existing row); 3. catalog_source_textures.
-- Constraint names are never guessed: the two CHECKs of catalog_source_products are found in pg_constraint by their columns (conkey,
-- compared as a set) and must carry the Postgres default names; the postcondition asserts the result by name and conkey.
SET LOCAL lock_timeout = '10s';   -- house pattern (20261027213000_surface_integrity_on_specs)

-- 1. Batch kinds (pattern 20261030090000): the full union, then exactly one kind CHECK.
ALTER TABLE catalog_import_batches DROP CONSTRAINT IF EXISTS catalog_import_batches_kind_check;
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check
  CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','BULK_SURFACE','DEACTIVATE','REACTIVATE'));
DO $$ BEGIN
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%kind%') <> 1 THEN
    RAISE EXCEPTION 'expected exactly one kind CHECK on catalog_import_batches';
  END IF;
END $$;

-- 2. catalog_source_products: source and key CHECKs replaced, record_sha256 added.
DO $$
DECLARE
  src_attnum smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_products'::regclass AND attname = 'source');
  key_attnum smallint := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_products'::regclass AND attname = 'product_key');
  sha_attnum smallint;
  source_checks text[];
  key_checks text[];
  found_checks text[];
BEGIN
  -- conkey compared as a set (the array order is the attnum order Postgres chose, not ours).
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
  IF source_checks[1] <> 'catalog_source_products_source_check' OR key_checks[1] <> 'catalog_source_products_check' THEN
    RAISE EXCEPTION 'catalog_source_products: unexpected CHECK names % and %', source_checks[1], key_checks[1];
  END IF;
  -- Any other CHECK touching source or product_key would survive the replacement: refuse rather than guess.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
               AND conkey && ARRAY[src_attnum, key_attnum] AND conname NOT IN (source_checks[1], key_checks[1])) THEN
    RAISE EXCEPTION 'catalog_source_products: an unexpected CHECK touches source or product_key';
  END IF;
  EXECUTE format('ALTER TABLE catalog_source_products DROP CONSTRAINT %I', source_checks[1]);
  EXECUTE format('ALTER TABLE catalog_source_products DROP CONSTRAINT %I', key_checks[1]);

  ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_source_check
    CHECK (source IN ('abo','renoda-fixture','renoda-sam3d','renoda-paint','ambientcg','polyhaven'));
  ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_key_check
    CHECK ((source IN ('abo','renoda-fixture','renoda-sam3d') AND product_key ~ ('^' || source || ':family:[a-f0-9]{32}$'))
        OR (source IN ('renoda-paint','ambientcg','polyhaven') AND product_key ~ ('^' || source || ':[a-z0-9-]{1,64}$')));
  ALTER TABLE catalog_source_products ADD COLUMN record_sha256 TEXT
    CONSTRAINT catalog_source_products_record_sha256_check CHECK (record_sha256 IS NULL OR record_sha256 ~ '^[a-f0-9]{64}$');

  -- Postcondition by name and conkey (as a set).
  sha_attnum := (SELECT attnum FROM pg_attribute WHERE attrelid = 'catalog_source_products'::regclass AND attname = 'record_sha256');
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
                   AND conname = 'catalog_source_products_source_check' AND conkey @> ARRAY[src_attnum] AND conkey <@ ARRAY[src_attnum])
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
                   AND conname = 'catalog_source_products_key_check'
                   AND conkey @> ARRAY[src_attnum, key_attnum] AND conkey <@ ARRAY[src_attnum, key_attnum])
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c'
                   AND conname = 'catalog_source_products_record_sha256_check' AND conkey @> ARRAY[sha_attnum] AND conkey <@ ARRAY[sha_attnum]) THEN
    RAISE EXCEPTION 'catalog_source_products: postcondition failed (expected the three CV2-16b1a CHECKs)';
  END IF;
  SELECT array_agg(conname ORDER BY conname) INTO found_checks FROM pg_constraint
    WHERE conrelid = 'catalog_source_products'::regclass AND contype = 'c' AND conkey && ARRAY[src_attnum, key_attnum];
  IF found_checks IS DISTINCT FROM ARRAY['catalog_source_products_key_check', 'catalog_source_products_source_check']::text[] THEN
    RAISE EXCEPTION 'catalog_source_products: CHECKs on source/product_key are %, expected exactly the two new ones', found_checks;
  END IF;
END $$;

-- 3. Texture provenance of a surface product (insert-only by the importer; a thumbnail row names its product image).
CREATE TABLE catalog_source_textures (
  id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  source_product_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  variant_key TEXT,
  shared BOOLEAN NOT NULL,
  sha256 TEXT NOT NULL,
  object_key TEXT,
  product_image_id TEXT,
  source TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  licence_id TEXT NOT NULL,
  licence_url TEXT NOT NULL,
  author TEXT NOT NULL,
  source_url TEXT NOT NULL,
  changes TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT catalog_source_textures_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_source_textures_slot_check CHECK (slot IN ('color','normal','roughness','thumbnail')),
  CONSTRAINT catalog_source_textures_sha256_check CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT catalog_source_textures_source_check CHECK (source IN ('renoda-paint','ambientcg','polyhaven')),
  CONSTRAINT catalog_source_textures_shared_check CHECK (shared = (object_key IS NULL)),
  CONSTRAINT catalog_source_textures_thumbnail_check CHECK (slot <> 'thumbnail' OR product_image_id IS NOT NULL),
  CONSTRAINT catalog_source_textures_product_image_id_key UNIQUE (product_image_id),
  CONSTRAINT catalog_source_textures_batch_id_fkey FOREIGN KEY (batch_id)
    REFERENCES catalog_import_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT catalog_source_textures_source_product_id_fkey FOREIGN KEY (source_product_id)
    REFERENCES catalog_source_products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT catalog_source_textures_product_image_id_fkey FOREIGN KEY (product_image_id)
    REFERENCES product_images(id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX catalog_source_textures_slot_key ON catalog_source_textures(source_product_id, slot, COALESCE(variant_key, ''));
CREATE INDEX catalog_source_textures_batch_idx ON catalog_source_textures(batch_id);

-- Inverse (operator reset on a scratch or rehearsal copy only; refuses while any surface row exists):
--| DO $$ BEGIN IF EXISTS (SELECT 1 FROM catalog_source_textures) OR EXISTS (SELECT 1 FROM catalog_source_products WHERE source IN ('renoda-paint','ambientcg','polyhaven') OR record_sha256 IS NOT NULL) OR EXISTS (SELECT 1 FROM catalog_import_batches WHERE kind = 'BULK_SURFACE') THEN RAISE EXCEPTION 'surface rows exist: the M4 inverse refuses'; END IF; END $$;
--| DROP TABLE catalog_source_textures;
--| ALTER TABLE catalog_source_products DROP COLUMN record_sha256;
--| ALTER TABLE catalog_source_products DROP CONSTRAINT catalog_source_products_key_check;
--| ALTER TABLE catalog_source_products DROP CONSTRAINT catalog_source_products_source_check;
--| ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_source_check CHECK (source IN ('abo','renoda-fixture','renoda-sam3d'));
--| ALTER TABLE catalog_source_products ADD CONSTRAINT catalog_source_products_check CHECK (product_key ~ ('^' || source || ':family:[a-f0-9]{32}$'));
--| ALTER TABLE catalog_import_batches DROP CONSTRAINT catalog_import_batches_kind_check;
--| ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','DEACTIVATE','REACTIVATE'));
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261102130000_catalog_surface_provenance';
