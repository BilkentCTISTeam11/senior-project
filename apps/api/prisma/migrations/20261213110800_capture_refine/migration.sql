-- OC-11 slice 2a, the AI refinement layer's server side (docs/tasks/capture/OC-11-ai-directed-repair.md, section R and
-- "As built: slice 2a"; OC-00 plan rules 32 to 34). Additive: two tables, nothing else changes.
--
-- 1. "capture_refine_runs": one row per refined child (`assets_3d.repair_algorithm_version = 'refine-v1'`). Written first by
--    the worker at the end of PREPARE (candidate c0 made from the root: v2's own strategy, tiny debris), then passed between
--    the API (status API: inspect with Claude, plan) and the worker (status WORKER: apply a plan, or finalise) until DONE.
--    A worker job is bound to the run by `worker_nonce`: the worker writes only while the run still waits for that nonce, so
--    a late or doubled delivery changes nothing. Candidates are files in the private review bucket
--    (`review/refine/<child id>/<sha256>.glb` and their renders), never rows.
-- 2. "capture_refine_steps": what each step saw and did: PREPARE (worker), INSPECT (the API's call: its closed answer, the
--    ledger operation id `refine-<step id>`, the cost), APPLY (the plan, then the worker's per-operation result and checks,
--    and the API's verdict). No free text from a model, no image, no personal data.
--
-- Deploy: API and worker of this build. With SCAN_REFINE_ENABLED=false (the default) the worker writes nothing here and the
-- API's runner finds nothing to do. Reviewed rollback: prisma/rollbacks/20261213110800_capture_refine.sql.
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "capture_refine_runs" (
    "id" TEXT NOT NULL,
    "root_asset_id" TEXT NOT NULL,
    "child_asset_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "mode" TEXT,
    "end_reason" TEXT,
    "root_sha256" TEXT NOT NULL,
    "base_sha256" TEXT NOT NULL,
    "accepted_sha256" TEXT NOT NULL,
    "final_sha256" TEXT,
    "step" INTEGER NOT NULL DEFAULT 0,
    "apply_steps" INTEGER NOT NULL DEFAULT 0,
    "steps_applied" INTEGER NOT NULL DEFAULT 0,
    "call_failures" INTEGER NOT NULL DEFAULT 0,
    "spent_micro_usd" BIGINT NOT NULL DEFAULT 0,
    "deadline_at" TIMESTAMP(3) NOT NULL,
    "next_attempt_at" TIMESTAMP(3),
    "lease_until" TIMESTAMP(3),
    "lease_token" TEXT,
    "worker_kind" TEXT,
    "worker_nonce" TEXT,
    "worker_tries" INTEGER NOT NULL DEFAULT 0,
    "worker_enqueued_at" TIMESTAMP(3),
    "worker_failure_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "capture_refine_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "capture_refine_runs_status_check" CHECK ("status" IN ('API', 'WORKER', 'DONE')),
    CONSTRAINT "capture_refine_runs_mode_check" CHECK ("mode" IS NULL OR "mode" IN ('OFF', 'WATCH', 'ENFORCED')),
    -- The closed list of why a run ended (R6.4). Set when the run is handed to FINALISE, kept when it is DONE.
    CONSTRAINT "capture_refine_runs_end_reason_check" CHECK ("end_reason" IS NULL OR "end_reason" IN (
        'NOTHING_TO_FIX', 'MAX_STEPS', 'SCAN_CAP', 'VENDOR_DAILY_CAP', 'LAYER_MONTHLY_CAP', 'BUDGET_CEILING', 'DEADLINE',
        'CALL_FAILED', 'CONSENT_MISSING', 'EVIDENCE_MISSING', 'AI_OFF', 'ADMIN_DECIDED', 'NOT_REVIEWABLE', 'WORKER_FAILED',
        'API_TIMEOUT')),
    CONSTRAINT "capture_refine_runs_sha_check" CHECK (
        "root_sha256" ~ '^[a-f0-9]{64}$' AND "base_sha256" ~ '^[a-f0-9]{64}$' AND "accepted_sha256" ~ '^[a-f0-9]{64}$'
        AND ("final_sha256" IS NULL OR "final_sha256" ~ '^[a-f0-9]{64}$')),
    CONSTRAINT "capture_refine_runs_counts_check" CHECK (
        "step" >= 0 AND "apply_steps" >= 0 AND "steps_applied" BETWEEN 0 AND "apply_steps" AND "call_failures" BETWEEN 0 AND 2
        AND "spent_micro_usd" >= 0 AND "worker_tries" BETWEEN 0 AND 2),
    -- A worker wait names its job (kind and nonce); the API's turn and the end name none.
    CONSTRAINT "capture_refine_runs_worker_check" CHECK (
        ("status" = 'WORKER') = ("worker_kind" IS NOT NULL AND "worker_nonce" IS NOT NULL)
        AND ("worker_kind" IS NULL OR "worker_kind" IN ('APPLY', 'FINALISE'))),
    -- FINALISE knows what it finalises and why; DONE has ended.
    CONSTRAINT "capture_refine_runs_end_check" CHECK (
        ("worker_kind" IS DISTINCT FROM 'FINALISE' OR ("end_reason" IS NOT NULL AND "final_sha256" IS NOT NULL))
        AND (("status" = 'DONE') = ("finished_at" IS NOT NULL))
        AND ("status" <> 'DONE' OR "end_reason" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "capture_refine_steps" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "n" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "in_sha256" TEXT,
    "out_sha256" TEXT,
    "answer" JSONB,
    "plan" JSONB,
    "result" JSONB,
    "renders" JSONB,
    "verdict" TEXT NOT NULL DEFAULT 'NONE',
    "reject_code" TEXT,
    "operation_id" TEXT,
    "model" TEXT,
    "cost_micro_usd" BIGINT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "capture_refine_steps_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "capture_refine_steps_kind_check" CHECK ("kind" IN ('PREPARE', 'INSPECT', 'APPLY')),
    CONSTRAINT "capture_refine_steps_verdict_check" CHECK ("verdict" IN ('ACCEPTED', 'REJECTED', 'NONE')),
    CONSTRAINT "capture_refine_steps_n_check" CHECK ("n" >= 0),
    CONSTRAINT "capture_refine_steps_sha_check" CHECK (
        ("in_sha256" IS NULL OR "in_sha256" ~ '^[a-f0-9]{64}$') AND ("out_sha256" IS NULL OR "out_sha256" ~ '^[a-f0-9]{64}$')),
    -- Only an INSPECT step is a call: its ledger operation id is `refine-<step id>`.
    CONSTRAINT "capture_refine_steps_operation_id_check" CHECK (
        ("kind" = 'INSPECT') = ("operation_id" IS NOT NULL) AND ("operation_id" IS NULL OR "operation_id" = 'refine-' || "id")),
    CONSTRAINT "capture_refine_steps_cost_check" CHECK ("cost_micro_usd" IS NULL OR "cost_micro_usd" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "capture_refine_runs_child_asset_id_key" ON "capture_refine_runs"("child_asset_id");

-- CreateIndex
CREATE INDEX "capture_refine_runs_root_asset_id_idx" ON "capture_refine_runs"("root_asset_id");

-- CreateIndex
CREATE INDEX "capture_refine_runs_status_idx" ON "capture_refine_runs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "capture_refine_steps_run_id_n_key" ON "capture_refine_steps"("run_id", "n");

-- AddForeignKey
ALTER TABLE "capture_refine_runs" ADD CONSTRAINT "capture_refine_runs_root_asset_id_fkey" FOREIGN KEY ("root_asset_id") REFERENCES "assets_3d"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_refine_runs" ADD CONSTRAINT "capture_refine_runs_child_asset_id_fkey" FOREIGN KEY ("child_asset_id") REFERENCES "assets_3d"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_refine_steps" ADD CONSTRAINT "capture_refine_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "capture_refine_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
