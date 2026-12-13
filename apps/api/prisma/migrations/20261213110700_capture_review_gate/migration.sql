-- OC-11 part A, the score gate (docs/tasks/capture/OC-11-ai-directed-repair.md "Part A"; OC-00 plan rule 30 a). Additive:
-- one enum value and one table.
--
-- 1. "CaptureJudgementTrigger" gets CONFIRM: the one confirming judgement of a lineage whose first AUTO judgement scored near
--    the line with a major structural flaw. Nothing in this file uses the value (PostgreSQL cannot use an enum value in the
--    transaction that adds it); "one CONFIRM row per lineage, ever" is enforced by the API under the enrolment lock.
-- 2. "capture_review_holds": at most one row per lineage (its root scan). A row is the gate's answer HOLD, written by the
--    API's judge runner after a judgement is stored: mode WATCH (the gate's watch mode: recorded, nothing hidden, the vendor
--    sees nothing new) or ENFORCED (the lineage leaves the admin's default list and the vendor is told to shoot again). It is
--    ended by an admin (pulled into review, or approved or rejected from its page); a hold is neither an approval nor a
--    rejection, and the asset stays ADMIN_REVIEW. Scores are copied from the judgements so the measurement of rule 30 survives
--    a deleted judgement. No personal data; deleted with its root scan.
--
-- Deploy: the API of this build; the worker does not read either. An older API never writes CONFIRM and never reads the
-- table. Reviewed rollback: prisma/rollbacks/20261213110700_capture_review_gate.sql.
SET LOCAL lock_timeout = '10s';

-- AlterEnum (the new value is not used in this transaction)
ALTER TYPE "CaptureJudgementTrigger" ADD VALUE IF NOT EXISTS 'CONFIRM';

-- CreateTable
CREATE TABLE "capture_review_holds" (
    "id" TEXT NOT NULL,
    "root_asset_id" TEXT NOT NULL,
    "judgement_id" TEXT,
    "confirm_judgement_id" TEXT,
    "rule_version" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "confirm_score" INTEGER,
    "flaws" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_at" TIMESTAMP(3),
    "released_by_id" TEXT,
    "release_reason" TEXT,

    CONSTRAINT "capture_review_holds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "capture_review_holds_mode_check" CHECK ("mode" IN ('WATCH', 'ENFORCED')),
    CONSTRAINT "capture_review_holds_scores_check" CHECK (
        "score" BETWEEN 0 AND 100 AND ("confirm_score" IS NULL OR "confirm_score" BETWEEN 0 AND 100)),
    -- The structural flaw codes that counted (a JSON array of strings, rebuilt from the closed list when read).
    CONSTRAINT "capture_review_holds_flaws_check" CHECK (jsonb_typeof("flaws") = 'array'),
    -- Ended exactly when a reason is given: pulled in by an admin, or decided by an admin from its page.
    CONSTRAINT "capture_review_holds_release_check" CHECK (
        ("released_at" IS NULL) = ("release_reason" IS NULL)
        AND ("release_reason" IS NULL OR "release_reason" IN ('ADMIN_PULLED_IN', 'ADMIN_DECIDED')))
);

-- CreateIndex
CREATE UNIQUE INDEX "capture_review_holds_root_asset_id_key" ON "capture_review_holds"("root_asset_id");

-- AddForeignKey
ALTER TABLE "capture_review_holds" ADD CONSTRAINT "capture_review_holds_root_asset_id_fkey" FOREIGN KEY ("root_asset_id") REFERENCES "assets_3d"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_review_holds" ADD CONSTRAINT "capture_review_holds_judgement_id_fkey" FOREIGN KEY ("judgement_id") REFERENCES "capture_judgements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_review_holds" ADD CONSTRAINT "capture_review_holds_confirm_judgement_id_fkey" FOREIGN KEY ("confirm_judgement_id") REFERENCES "capture_judgements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capture_review_holds" ADD CONSTRAINT "capture_review_holds_released_by_id_fkey" FOREIGN KEY ("released_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
