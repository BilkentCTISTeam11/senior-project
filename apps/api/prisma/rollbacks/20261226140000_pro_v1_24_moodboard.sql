-- Reviewed manual rollback of 20261226140000_pro_v1_24_moodboard (PRO-V1-24). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner
-- named, with MOODBOARD_ENABLED off, in this order:
--   1. UPDATE "project_presentations" SET "home_design_id" = '' WHERE "home_design_id" IS NULL;
--      The API that still runs does not read the value; the older one expects one in every row it loads.
--   2. Put the older API in place. It does not know moodboard_items in the list of tables that name files (isNamed), so the daily
--      deletion of files is paused until this script has run, or the table is empty.
--   3. Run this script. It repeats step 1 for a row that came in between.
-- Destroys the moodboards of every project: tiles, notes and captions. Their picture files (moodboard/ inside each project's folder
-- under presentations/ in the asset bucket) are not removed by this script; they still go when the project or the account is deleted.
-- Published presentations stay. To hide the feature without losing data, turn MOODBOARD_ENABLED off instead.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "moodboard_items";
DROP TYPE IF EXISTS "MoodboardItemKind";
UPDATE "project_presentations" SET "home_design_id" = '' WHERE "home_design_id" IS NULL;
ALTER TABLE "project_presentations" ALTER COLUMN "home_design_id" SET NOT NULL;
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261226140000_pro_v1_24_moodboard';
COMMIT;
