-- Reviewed manual rollback of 20261212130000_pro_v1_2_client_projects (PRO-V1-2). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner
-- named, and only AFTER the API code that reads clients and projects has been rolled back. Drops the new tables and enum only;
-- no existing table is touched. Destroys every client, project, home link and project share link.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "project_shares";
DROP TABLE IF EXISTS "project_homes";
DROP TABLE IF EXISTS "projects";
DROP TABLE IF EXISTS "clients";
DROP TYPE IF EXISTS "ProjectStatus";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261212130000_pro_v1_2_client_projects';
COMMIT;
