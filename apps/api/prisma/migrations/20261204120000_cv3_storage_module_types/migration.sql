-- CV3-09a: made-to-measure storage module types (docs/tasks/catalog/CV3-09-storage-systems.md §3.1, §6). Adds five values to
-- "ConfigModuleType". Values only: nothing in this file uses them (PostgreSQL forbids using an enum value in the transaction
-- that added it), and no row, constraint or trigger changes. The category leaf and the two template triggers follow in 09f.
-- INVERSE: none. Enum values cannot be dropped; they stay harmlessly. An API image older than CV3-09a only breaks if a
-- product_config_templates row holds one of the new values (its Prisma client cannot read it). The admin API refuses to create
-- such a template until 09f, so before any older API image is deployed it is enough to check
--   SELECT product_id FROM product_config_templates WHERE module_type::text LIKE 'STORAGE%';
-- returns no row.
SET LOCAL lock_timeout = '10s';

ALTER TYPE "ConfigModuleType" ADD VALUE IF NOT EXISTS 'STORAGE';
ALTER TYPE "ConfigModuleType" ADD VALUE IF NOT EXISTS 'STORAGE_SLIDING';
ALTER TYPE "ConfigModuleType" ADD VALUE IF NOT EXISTS 'STORAGE_CORNER';
ALTER TYPE "ConfigModuleType" ADD VALUE IF NOT EXISTS 'STORAGE_FILLER';
ALTER TYPE "ConfigModuleType" ADD VALUE IF NOT EXISTS 'STORAGE_END_PANEL';
