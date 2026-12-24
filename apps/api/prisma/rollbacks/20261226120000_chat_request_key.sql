-- Reviewed manual rollback of 20261226120000_chat_request_key. NOT a Prisma migration: it lives outside prisma/migrations and is
-- never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner named, and only AFTER the API code
-- that reads these rows has been rolled back. Drops the new table only; no existing table is touched.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "ai_chat_requests";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261226120000_chat_request_key';
COMMIT;
