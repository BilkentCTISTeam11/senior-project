-- Reviewed manual rollback of 20261114120000_room_match_runs (M9-4 P1a). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target the owner
-- named, and only AFTER the API and matcher code that writes these tables has been rolled back (stop the `matcher` service, deploy
-- the older API, then run this).
--
-- Both tables are derived data: runs hold proposals computed from rooms and the catalogue, vectors are embeddings of catalogue images.
-- Nothing else references them, and dropping them loses nothing the room, design or catalogue rows do not still hold. The vectors
-- cost one ops run to rebuild (about 17.8k images), so step 1 refuses while vectors exist unless it is acknowledged:
--   SET keyif.m94_drop_vectors = 'yes';
-- Remove the matcher database role (infra/matcher-db-role.sql, `DROP OWNED BY keyif_matcher; DROP ROLE keyif_matcher;`) separately.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  vectors bigint;
BEGIN
  SELECT count(*) INTO vectors FROM product_image_vectors;
  IF vectors > 0 AND coalesce(current_setting('keyif.m94_drop_vectors', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'room_match_runs rollback refused: % embedding row(s) exist; SET keyif.m94_drop_vectors = ''yes'' to drop them', vectors;
  END IF;
END $$;

DROP TABLE IF EXISTS "product_image_vectors";
DROP TABLE IF EXISTS "room_match_runs";

-- The migration record is removed by hand, so a later deploy can apply the migration again:
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261114120000_room_match_runs';
COMMIT;
