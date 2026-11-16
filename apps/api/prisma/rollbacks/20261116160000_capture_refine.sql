-- Reviewed manual rollback of 20261116160000_capture_refine (OC-11 slice 2a). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own transaction),
-- after a manual backup, on the target the owner named.
--
-- ORDER: first set SCAN_REFINE_ENABLED=false on the worker and CAPTURE_REFINE=off on the API (no new run is made; a run
-- in progress is finalised without AI), wait until no run is in status API or WORKER (or accept that those children are
-- failed by step 1), then deploy the build before slice 2a, then run
-- prisma/rollbacks/20261116170000_capture_refine_worker_lease.sql, then this file.
--
-- WHAT IT LOSES: every run and step record (which faults the AI located, which operations ran, their checks and verdicts,
-- the cost per step). The spend stays in ai_calls (operation id `refine-<step id>`, feature `capture-refine`). Refined
-- children (assets_3d rows with repair_algorithm_version 'refine-v1') stay: they are ordinary versions, with their
-- `repair_metadata.refine` summary. Candidate files stay in the private review bucket under `review/refine/` until removed
-- by hand.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: every refine child that is not finished is marked FAILED, with or without a run row: a child whose run never
-- finished, and a child still waiting for its PREPARE (no run yet), which the build before slice 2a neither reconciles nor
-- runs (it knows no `refine-v1`), would otherwise stay PENDING or CONVERTING for ever. The root is then what the vendor and
-- the admin see, as with any failed repair child. The reason is the stored JSON shape of `issueReason` with a code the web
-- and the phone already render (`assetIssues.PROCESSING_FAILED`), never free text.
UPDATE assets_3d a SET status = 'FAILED', updated_at = now(),
  rejection_reason = '{"issues":[{"code":"PROCESSING_FAILED","params":{}}],"text":"The refinement was removed before it finished. The uploaded scan is shown."}',
  repair_metadata = (COALESCE(a.repair_metadata, '{}'::jsonb) - 'token' - 'leaseExpiresAt')
    || '{"state":"FAILED","enqueuePending":false,"attempt":2}'::jsonb
    || jsonb_build_object('refine', COALESCE(a.repair_metadata->'refine', '{}'::jsonb) || '{"state":"RAW","reason":"WORKER_FAILED"}'::jsonb)
WHERE a.repair_algorithm_version = 'refine-v1' AND a.repair_source_asset_id IS NOT NULL
  AND a.status IN ('PENDING', 'CONVERTING', 'VALIDATING');

-- Step 2: the tables (their indexes and foreign keys go with them).
DROP TABLE capture_refine_steps;
DROP TABLE capture_refine_runs;

-- Step 3: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261116160000_capture_refine';

COMMIT;
-- Verify: SELECT to_regclass('public.capture_refine_runs') -> NULL; SELECT to_regclass('public.capture_refine_steps') -> NULL;
--         SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261116160000_capture_refine' -> 0.
