-- CV2-05v-6a: provenance for product families (wave 2: ABO siblings attached to their anchor as family variants).
-- Spec: docs/tasks/catalog/CV2-05v-2-6-wave2-spec.md section 3. Provenance tables only: no products, assets_3d,
-- product_images, designs or product_family* row is read-modified or rewritten. Forward-only; the operator reset is
-- apps/api/test/run-catalog-family-provenance.cjs (rehearsed on scratch databases only).
--
-- Order: lock bound -> batch kinds (+ single-CHECK assertion) -> model rows name their own product (backfill, guards,
-- NOT NULL, UNIQUE, FK) -> indexes -> catalog_source_families.
SET LOCAL lock_timeout = '10s';   -- house pattern (20261027213000_surface_integrity_on_specs); the FKs below take SHARE ROW EXCLUSIVE on products

-- 1. Batch kinds. 05f3 adds BULK_ABO; this migration states the full union so the order of the two migrations does not matter.
ALTER TABLE catalog_import_batches DROP CONSTRAINT IF EXISTS catalog_import_batches_kind_check;
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check
  CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','DEACTIVATE','REACTIVATE'));
DO $$ BEGIN   -- the inline CHECK name was the Postgres default; if it differed, DROP IF EXISTS would have been a silent no-op
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%kind%') <> 1 THEN
    RAISE EXCEPTION 'expected exactly one kind CHECK on catalog_import_batches';
  END IF;
END $$;

-- 2. A model row names its own product (the anchor model: its source product's product; a sibling model: the sibling).
ALTER TABLE catalog_source_models ADD COLUMN product_id TEXT;
UPDATE catalog_source_models m SET product_id = a.product_id FROM assets_3d a WHERE a.id = m.asset_id;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM catalog_source_models WHERE product_id IS NULL) THEN
    RAISE EXCEPTION 'catalog_source_models.product_id backfill incomplete';
  END IF;
  IF EXISTS (SELECT 1 FROM catalog_source_models m JOIN catalog_source_products p ON p.id = m.source_product_id
              WHERE p.product_id <> m.product_id) THEN
    RAISE EXCEPTION 'a pre-existing model is not the model of its source product';   -- today: one model per product
  END IF;
END $$;
ALTER TABLE catalog_source_models ALTER COLUMN product_id SET NOT NULL;
ALTER TABLE catalog_source_models ADD CONSTRAINT catalog_source_models_product_id_key UNIQUE (product_id);
ALTER TABLE catalog_source_models ADD CONSTRAINT catalog_source_models_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX catalog_source_models_source_product_idx ON catalog_source_models(source_product_id);   -- retain rule, FK checks, attach snapshot
CREATE UNIQUE INDEX catalog_source_products_key_product_idx ON catalog_source_products(source, product_key, product_id);

-- 3. Which batch created which family (insert-only; the anchor is the source product's product).
CREATE TABLE catalog_source_families (
  id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  source TEXT NOT NULL,
  product_key TEXT NOT NULL,
  family_id TEXT NOT NULL,
  anchor_product_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT catalog_source_families_pkey PRIMARY KEY (id),
  CONSTRAINT catalog_source_families_source_check CHECK (source IN ('abo')),
  CONSTRAINT catalog_source_families_family_id_key UNIQUE (family_id),
  CONSTRAINT catalog_source_families_anchor_product_id_key UNIQUE (anchor_product_id),
  CONSTRAINT catalog_source_families_source_product_key_key UNIQUE (source, product_key),
  CONSTRAINT catalog_source_families_batch_id_fkey FOREIGN KEY (batch_id)
    REFERENCES catalog_import_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT catalog_source_families_family_id_fkey FOREIGN KEY (family_id)
    REFERENCES product_families(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  -- the anchor is a product: a single-column FK so a product delete / the rollback reference scan sees this table directly
  CONSTRAINT catalog_source_families_anchor_product_id_fkey FOREIGN KEY (anchor_product_id)
    REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  -- one composite FK: the key and the anchor must name the SAME source product
  CONSTRAINT catalog_source_families_source_key_anchor_fkey FOREIGN KEY (source, product_key, anchor_product_id)
    REFERENCES catalog_source_products(source, product_key, product_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX catalog_source_families_batch_idx ON catalog_source_families(batch_id);
