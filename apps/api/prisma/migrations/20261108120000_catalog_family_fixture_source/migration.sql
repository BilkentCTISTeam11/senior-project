-- CV2-16g1a: the opening delta (seed doors, source `renoda-fixture`) writes SIZE families (76/86/96 leaf widths of one look). Their
-- provenance row lives in catalog_source_families, whose source CHECK allows only ('abo','renoda-blender') since 20261103120000.
-- This migration widens that ONE CHECK to ('abo','renoda-blender','renoda-fixture'), found by name and conkey, with the same
-- pre/postcondition style as the M5 migration. Additive: every existing row still satisfies it. No data is read or modified.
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
    CHECK (source IN ('abo','renoda-blender','renoda-fixture'));
  SELECT array_agg(conname ORDER BY conname) INTO fchecks FROM pg_constraint
    WHERE conrelid = 'catalog_source_families'::regclass AND contype = 'c' AND conkey && ARRAY[fsrc];
  IF fchecks IS DISTINCT FROM ARRAY['catalog_source_families_source_check']::text[]
     OR EXISTS (SELECT 1 FROM catalog_source_families WHERE source NOT IN ('abo','renoda-blender','renoda-fixture')) THEN
    RAISE EXCEPTION 'catalog_source_families: postcondition failed (CHECKs %, or an existing row outside the allowed sources)', fchecks;
  END IF;
END $$;

-- Inverse (operator reset on a scratch or rehearsal copy only; refuses while any renoda-fixture family row exists). Run every `--|` line in
-- ONE BEGIN ... COMMIT.
--| DO $$ BEGIN IF EXISTS (SELECT 1 FROM catalog_source_families WHERE source = 'renoda-fixture') THEN RAISE EXCEPTION 'renoda-fixture family rows exist: the inverse refuses'; END IF; END $$;
--| ALTER TABLE catalog_source_families DROP CONSTRAINT catalog_source_families_source_check;
--| ALTER TABLE catalog_source_families ADD CONSTRAINT catalog_source_families_source_check CHECK (source IN ('abo','renoda-blender'));
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261108120000_catalog_family_fixture_source';
