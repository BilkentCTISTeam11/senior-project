-- OC-08 08b-1 capture judgements (docs/tasks/capture/OC-08-capture-ai.md, part 1 "The judge"). Additive: three enums, one table.
-- A row is one judgement of one scan by the capture judge: enrolled PENDING by the API's CaptureJudgeRunner (AUTO) or by an
-- admin (ADMIN), claimed under a lease, and finished DONE, SKIPPED or FAILED. It holds scores, flaw and advice codes and a
-- short Turkish note about the model; no personal data. Deleted with its asset.
-- Reviewed rollback: prisma/rollbacks/20261114120000_capture_judgements.sql.
SET LOCAL lock_timeout = '10s';

-- CreateEnum
CREATE TYPE "CaptureJudgementTrigger" AS ENUM ('AUTO', 'ADMIN');

-- CreateEnum
CREATE TYPE "CaptureJudgementStatus" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "CaptureJudgementSkipReason" AS ENUM ('ASSET_DECIDED', 'NOT_REVIEWABLE', 'EVIDENCE_GONE', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "capture_judgements" (
    "id" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "root_asset_id" TEXT NOT NULL,
    "evidence_id" TEXT,
    "trigger" "CaptureJudgementTrigger" NOT NULL,
    "requested_by_id" TEXT,
    "status" "CaptureJudgementStatus" NOT NULL DEFAULT 'PENDING',
    "skip_reason" "CaptureJudgementSkipReason",
    "failure_code" TEXT,
    "prompt_version" TEXT NOT NULL,
    "inputs_hash" TEXT,
    "operation_id" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "lease_until" TIMESTAMP(3),
    "lease_token" TEXT,
    "score" INTEGER,
    "layout" INTEGER,
    "detail" INTEGER,
    "materials" INTEGER,
    "flaws" JSONB,
    "advice" JSONB,
    "note_tr" TEXT,
    "model" TEXT,
    "ai_call_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "capture_judgements_pkey" PRIMARY KEY ("id"),
    -- A row is billed at most twice (OC-08 "Failures"); a released attempt gives its count back, never below zero.
    CONSTRAINT "capture_judgements_attempts_check" CHECK ("attempts" BETWEEN 0 AND 2),
    -- The ledger's operation id of the call, `judge-<id>` (the AiClient pattern ^[a-zA-Z0-9_-]{1,128}$).
    CONSTRAINT "capture_judgements_operation_id_check" CHECK ("operation_id" = 'judge-' || "id"),
    CONSTRAINT "capture_judgements_scores_check" CHECK (
        ("score" IS NULL OR "score" BETWEEN 0 AND 100) AND ("layout" IS NULL OR "layout" BETWEEN 0 AND 100)
        AND ("detail" IS NULL OR "detail" BETWEEN 0 AND 100) AND ("materials" IS NULL OR "materials" BETWEEN 0 AND 100)),
    -- A skip reason exactly on SKIPPED rows; an answer exactly on DONE rows.
    CONSTRAINT "capture_judgements_skip_reason_check" CHECK (("status" = 'SKIPPED') = ("skip_reason" IS NOT NULL)),
    CONSTRAINT "capture_judgements_done_check" CHECK (
        ("status" = 'DONE') = ("score" IS NOT NULL)
        AND ("status" <> 'DONE' OR (jsonb_typeof("flaws") = 'array' AND jsonb_typeof("advice") = 'array' AND "note_tr" IS NOT NULL))),
    CONSTRAINT "capture_judgements_note_check" CHECK ("note_tr" IS NULL OR char_length("note_tr") <= 400),
    -- Only a PENDING row is ever leased; a finished row has its finish time.
    CONSTRAINT "capture_judgements_lease_check" CHECK ("status" = 'PENDING' OR ("lease_until" IS NULL AND "lease_token" IS NULL)),
    CONSTRAINT "capture_judgements_finished_check" CHECK (("status" = 'PENDING') = ("finished_at" IS NULL))
);

-- CreateIndex
CREATE INDEX "capture_judgements_asset_id_created_at_idx" ON "capture_judgements"("asset_id", "created_at");

-- CreateIndex
CREATE INDEX "capture_judgements_root_asset_id_idx" ON "capture_judgements"("root_asset_id");

-- CreateIndex
CREATE INDEX "capture_judgements_evidence_id_idx" ON "capture_judgements"("evidence_id");

-- CreateIndex
CREATE INDEX "capture_judgements_created_at_idx" ON "capture_judgements"("created_at");

-- Partial indexes (raw SQL, kept out of schema.prisma):
-- one PENDING row per asset (enrolment inserts with ON CONFLICT DO NOTHING; a re-judge while one waits is refused);
CREATE UNIQUE INDEX "capture_judgements_pending_asset_key" ON "capture_judgements"("asset_id") WHERE "status" = 'PENDING';
-- one AUTO row per (asset, evidence set, prompt version): a new set or a new prompt enrols again, nothing else does;
CREATE UNIQUE INDEX "capture_judgements_auto_key" ON "capture_judgements"("asset_id", "evidence_id", "prompt_version") WHERE "trigger" = 'AUTO';
-- the runner's claim (oldest due PENDING row) and the status page's count of rows waiting longer than 10 minutes.
CREATE INDEX "capture_judgements_pending_idx" ON "capture_judgements"("created_at") WHERE "status" = 'PENDING';

-- AddForeignKey
ALTER TABLE "capture_judgements" ADD CONSTRAINT "capture_judgements_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets_3d"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_judgements" ADD CONSTRAINT "capture_judgements_root_asset_id_fkey" FOREIGN KEY ("root_asset_id") REFERENCES "assets_3d"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_judgements" ADD CONSTRAINT "capture_judgements_evidence_id_fkey" FOREIGN KEY ("evidence_id") REFERENCES "capture_evidence"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_judgements" ADD CONSTRAINT "capture_judgements_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
