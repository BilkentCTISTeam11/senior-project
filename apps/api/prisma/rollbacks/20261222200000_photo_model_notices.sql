-- Reviewed manual rollback of 20261222200000_photo_model_notices (OC-37). NOT a Prisma migration: it is never applied automatically.
-- Run it in ONE psql session, after a manual backup, on the target the owner named, and only with `PHOTO_MODEL_VENDOR_MAIL` off on
-- every running build (with it on, a round cannot end without the table).
--
-- NOT NEEDED to roll the application back: the build before OC-37 does not know the table. Notices not yet sent are lost.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE "photo_model_notices";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261222200000_photo_model_notices';
COMMIT;
