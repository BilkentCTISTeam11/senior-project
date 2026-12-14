-- OC-10a part 10 (docs/tasks/capture/OC-10a-photo-model-job.md D10, review finding M4): the tier of an asset made by
-- accepting a version of a photo model. Additive: one enum value, nothing else. No CHECK, index, default or function names
-- the value, and nothing in this file uses it (PostgreSQL cannot use an enum value in the transaction that adds it).
--
-- What reads the tier (all in code): the approve rule that expires the photo set the model was built from
-- (capture-evidence.service.ts), the admin detail's photo-model block, process-asset (no scan repair, no review renders,
-- no judgement: every scan-only branch asks for TIER3_VENDOR_SCAN), the worker's live-mirror input enum.
--
-- Deploy: the worker that knows the value (live-mirror-input.ts) goes out with, or before, the API that writes it.
-- Reviewed rollback: prisma/rollbacks/20261116120000_asset_tier_photo_model.sql. PostgreSQL cannot drop an enum value; the
-- rollback rebuilds the type, and refuses while any asset carries the value.
SET LOCAL lock_timeout = '10s';

-- AlterEnum (the new value is not used in this transaction)
ALTER TYPE "AssetTier" ADD VALUE IF NOT EXISTS 'TIER3_PHOTO_MODEL';
