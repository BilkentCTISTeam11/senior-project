-- OC-07 07e (docs/tasks/capture/OC-07-scan-repair-v2.md "07e"): what the phone shot, sent with a vendor's scan upload
-- (`captureFacts`: schemaVersion, userCompletedScanPass, shotsTaken, scanPasses, completedScanPasses; parsed strictly by
-- apps/api/src/assets/capture-facts.ts). NULL means unknown (an app without the field), never "complete".
--
-- Additive: one nullable column without a default (a catalogue change, no table rewrite) and one CHECK added NOT VALID (no
-- scan of the existing rows, which are all NULL; it binds every new and updated row). Locks: ACCESS EXCLUSIVE on assets_3d
-- for the catalogue change only; lock_timeout bounds the wait.
--
-- Who reads it: the worker (the closed-side flag, `repair/closed-side.ts`); the asset routes return it as `captureFacts`.
-- Deploy: the API and the worker of this build together; an older worker never reads the column, an older API never
-- writes it. Reviewed rollback: prisma/rollbacks/20261116140000_asset_capture_facts.sql.
SET LOCAL lock_timeout = '10s';

ALTER TABLE "assets_3d" ADD COLUMN "capture_facts" JSONB;
ALTER TABLE "assets_3d" ADD CONSTRAINT "assets_3d_capture_facts_object"
  CHECK ("capture_facts" IS NULL OR jsonb_typeof("capture_facts") = 'object') NOT VALID;
