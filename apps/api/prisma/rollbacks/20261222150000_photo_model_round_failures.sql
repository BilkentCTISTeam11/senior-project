-- Reviewed manual rollback of 20261222150000_photo_model_round_failures (OC-36). NOT a Prisma migration: it is never applied
-- automatically. Run it in ONE psql session, after a manual backup, on the target the owner named, and only once no running
-- build writes the table (the build of OC-36 fails to end a failed round without it).
--
-- NOT NEEDED to roll the application back: the build before OC-36 does not know the table. The rows are a week's counts only.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE "photo_model_round_failures";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261222150000_photo_model_round_failures';
COMMIT;
