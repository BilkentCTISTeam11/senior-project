-- Reviewed manual rollback of 20261030150000_cv3_template_seed_key (CV3-02c). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target
-- the owner named, and only after the API code that reads or writes `seed_key` (the config-line seed CLI) has been rolled
-- back. It drops the seed keys themselves (templates and their revisions stay); a later re-run of the seed CLI could then
-- no longer recognise the templates it created, so do not run the seed CLI against a rolled-back database.
-- Run it BEFORE 20261030140000_cv3_carcass_freeze.sql and 20261030120000_cv3_config_templates.sql when those are rolled
-- back too.

BEGIN;
DROP INDEX "product_config_templates_line_id_seed_key_key";
ALTER TABLE "product_config_templates" DROP CONSTRAINT "product_config_templates_seed_key_valid";
ALTER TABLE "product_config_templates" DROP COLUMN "seed_key";
DELETE FROM _prisma_migrations WHERE migration_name = '20261030150000_cv3_template_seed_key';
COMMIT;

-- Verify:
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'product_config_templates' AND column_name = 'seed_key';  -> 0
--   SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261030150000_cv3_template_seed_key';                    -> 0
