-- Reviewed manual rollback of 20261213110200_capture_evidence_purpose (OC-10a part 2a). NOT a Prisma migration: it lives
-- outside prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own
-- transaction), after a manual backup, on the target the owner named, and only AFTER the API code that writes or reads
-- `purpose` and `slots` has been rolled back (deploy first, then this SQL): a newer API fails every evidence query without
-- the columns, and its sweep's "due" rule names `purpose`.
--
-- Step 1 refuses while any PRODUCT_PHOTOS row is not purged. Without `purpose` such a row is a set with no asset, which the
-- older API treats as due: its photos would be deleted by the next sweep without anyone having decided that. Set
-- PHOTO_MODEL_ENABLED=false, expire the sets, and let the sweep finish first:
--   UPDATE capture_evidence SET expires_at = LEAST(expires_at, now()) WHERE purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL;
--   SELECT count(*) FROM capture_evidence WHERE purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL;   -- must be 0
-- If part 2b's tables exist (photo_model_runs.evidence_id), roll those back first.
--
-- What is lost: the slot of each photo of purged product sets, and which purged rows were product sets. The purged rows
-- themselves stay (the older schema allows a purged row without an asset).

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse while product photos may still be in the evidence bucket.
LOCK TABLE capture_evidence IN EXCLUSIVE MODE;
DO $$
DECLARE
  live bigint;
BEGIN
  SELECT count(*) INTO live FROM capture_evidence WHERE purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL;
  IF live > 0 THEN
    RAISE EXCEPTION 'capture_evidence_purpose rollback refused: % unpurged PRODUCT_PHOTOS row(s); expire them and let the sweep delete their objects first', live;
  END IF;
END $$;

-- Step 2: the index, the CHECKs, the columns, the enum.
DROP INDEX "capture_evidence_product_photos_key";
ALTER TABLE capture_evidence
    DROP CONSTRAINT "capture_evidence_slots_check",
    DROP CONSTRAINT "capture_evidence_product_photos_asset_check",
    DROP CONSTRAINT "capture_evidence_product_photos_consent_check",
    DROP COLUMN "slots",
    DROP COLUMN "purpose";
DROP TYPE "CaptureEvidencePurpose";

-- Step 3: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261213110200_capture_evidence_purpose';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261213110200_capture_evidence_purpose' -> 0;
--         SELECT count(*) FROM information_schema.columns WHERE table_name = 'capture_evidence' AND column_name IN ('purpose', 'slots') -> 0.
