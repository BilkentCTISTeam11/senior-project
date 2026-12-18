-- Reviewed manual rollback of 20261214120000_pro_v1_5_presentations (PRO-V1-5). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner
-- named, and only AFTER the API code that reads presentations has been rolled back. Drops the new tables and enum only; no
-- existing table is touched. Destroys every published presentation and every client response. The stored render and plan
-- files under presentations/ in the asset bucket are not removed by this script.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "presentation_responses";
DROP TABLE IF EXISTS "project_presentations";
DROP TYPE IF EXISTS "PresentationResponseKind";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261214120000_pro_v1_5_presentations';
COMMIT;
