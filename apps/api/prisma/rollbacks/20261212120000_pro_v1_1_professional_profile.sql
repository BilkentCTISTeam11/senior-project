-- Reviewed manual rollback of 20261212120000_pro_v1_1_professional_profile (PRO-V1-1). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner
-- named, and only AFTER the API code that reads professional profiles and plan_definitions.pro_tools has been rolled back.
--
-- It DELETES every professional profile and document row (the badge disappears). Private-bucket objects under
-- `professionals/` are not touched here: delete them with the storage tool after this ran. Acknowledge in the same session:
--   SET keyif.pro_v1_1_drop_profiles = 'yes';

BEGIN;

DO $$
BEGIN
  IF current_setting('keyif.pro_v1_1_drop_profiles', true) IS DISTINCT FROM 'yes'
     AND EXISTS (SELECT 1 FROM "professional_profiles") THEN
    RAISE EXCEPTION 'professional_profiles has rows; SET keyif.pro_v1_1_drop_profiles = ''yes'' to drop them';
  END IF;
END $$;

DROP TABLE "professional_documents";
DROP TABLE "professional_profiles";
DROP TYPE "ProfessionalTitle";
DROP TYPE "ProfessionalStatus";
ALTER TABLE "plan_definitions" DROP COLUMN "pro_tools";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261212120000_pro_v1_1_professional_profile';

COMMIT;
