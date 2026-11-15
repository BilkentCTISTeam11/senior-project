-- Reviewed manual rollback of 20261116140000_asset_capture_facts (OC-07 07e). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own transaction),
-- after a manual backup, on the target the owner named.
--
-- ORDER: deploy the build before 07e first (API and worker), then run this file. An API of 07e or later selects and writes
-- `capture_facts` through its Prisma client and fails every asset query without the column.
--
-- WHAT IT LOSES: the phone's capture facts of every scan uploaded since the migration. The closed-side records already
-- computed from them stay in `repair_metadata.closedSide` (this file does not touch them); an older build ignores them.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE "assets_3d" DROP CONSTRAINT IF EXISTS "assets_3d_capture_facts_object";
ALTER TABLE "assets_3d" DROP COLUMN IF EXISTS "capture_facts";

-- Forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261116140000_asset_capture_facts';

COMMIT;
-- Verify: SELECT count(*) FROM information_schema.columns WHERE table_name = 'assets_3d' AND column_name = 'capture_facts' -> 0;
--         SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261116140000_asset_capture_facts' -> 0.
