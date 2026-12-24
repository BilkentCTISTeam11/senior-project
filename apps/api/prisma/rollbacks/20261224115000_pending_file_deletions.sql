-- Reviewed manual rollback of 20261224115000_pending_file_deletions. NOT a Prisma migration: it lives outside prisma/migrations and is
-- never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner named, and only AFTER the API code
-- that writes these records has been rolled back. Drops the new table and enum only; no existing table is touched. Files that were still
-- recorded are not deleted by this script; they go when their account is deleted.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "pending_file_deletions";
DROP TYPE IF EXISTS "FileBucket";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261224115000_pending_file_deletions';
COMMIT;
