-- OC-11 slice 2a, review fixes (docs/tasks/capture/OC-11-ai-directed-repair.md, "As built: slice 2a", "Review fixes").
-- Additive on "capture_refine_runs" (20261213110800_capture_refine): three nullable columns and a wider try count.
--
-- 1. "worker_started_at" / "worker_lease_until": written by the worker when it actually starts a refine job (after its wait
--    in the BullMQ queue and at the photo-model queue's gate), under the job's nonce. The lease is the worker's own
--    REPAIR_TASK_TIMEOUT_MS (up to 60 minutes) plus a margin, so a job is counted lost only when it started and its lease
--    ran out; queue time never counts. A job that never started is counted lost only after a long separate bound
--    (the API's and the worker's REFINE_NEVER_STARTED_MINUTES). Both are cleared whenever a new job (new nonce) is enqueued.
--    "worker_enqueued_at" is NULL between handing the run to the worker and a successful enqueue: a failed enqueue is retried
--    with the same nonce and costs no try.
-- 2. "first_call_at": set right before a run's first INSPECT call, whatever its outcome, so a failed first call counts toward
--    the vendor's daily number of refined scans (rule 33 a).
-- 3. "worker_tries" up to 4: a lost FINALISE is enqueued again up to three times before the child is failed, so a valid
--    refined candidate is not discarded because a worker restarted (an APPLY keeps its two tries).
--
-- Deploy: the `migrate` service runs it before `api` and `worker` start. Even so, the API and worker of this build read the
-- refine tables only once this migration's column exists (a catalog probe), so the order of build and migration does not
-- matter. Reviewed rollback: prisma/rollbacks/20261213110900_capture_refine_worker_lease.sql (run it before the rollback of
-- 20261213110800_capture_refine).
SET LOCAL lock_timeout = '10s';

ALTER TABLE "capture_refine_runs"
    ADD COLUMN "worker_started_at" TIMESTAMP(3),
    ADD COLUMN "worker_lease_until" TIMESTAMP(3),
    ADD COLUMN "first_call_at" TIMESTAMP(3);

ALTER TABLE "capture_refine_runs" DROP CONSTRAINT "capture_refine_runs_counts_check";
ALTER TABLE "capture_refine_runs" ADD CONSTRAINT "capture_refine_runs_counts_check" CHECK (
    "step" >= 0 AND "apply_steps" >= 0 AND "steps_applied" BETWEEN 0 AND "apply_steps" AND "call_failures" BETWEEN 0 AND 2
    AND "spent_micro_usd" >= 0 AND "worker_tries" BETWEEN 0 AND 4);

-- A started job has a lease; a lease belongs to a started job of a worker wait.
ALTER TABLE "capture_refine_runs" ADD CONSTRAINT "capture_refine_runs_worker_lease_check" CHECK (
    ("worker_started_at" IS NULL) = ("worker_lease_until" IS NULL)
    AND ("worker_started_at" IS NULL OR "status" = 'WORKER'));
