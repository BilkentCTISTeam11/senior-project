-- OC-10a part 2b: the photo model job's tables (docs/tasks/capture/OC-10a-photo-model-job.md D6, D7, D8, D10, D11; review
-- findings B3, B4, B5, M7, M8). Additive: four tables, two trigger functions, no enum, no change to an existing table.
-- Locks: adding the foreign keys takes a brief SHARE ROW EXCLUSIVE lock on products, vendor_profiles, capture_evidence,
-- users and assets_3d (writes to them wait for that moment; lock_timeout below bounds it). Deploy off-peak.
--   photo_model_runs         one run per product at a time: the first model and every round after it; the runner's claim
--                            columns, the worker deadline, the round under way, the caps' counters, the purge columns.
--   photo_model_versions     the models of a run, ordered by n. Written once (trigger below). Nothing ranks them.
--   photo_model_corrections  the points of a correction round (one sentence, a layer, optional marks and counts).
--   photo_model_questions    questions from checks and from the model, and the vendor's answers.
-- Statuses, steps and codes are text with CHECKs (the lists are in apps/api/src/photo-model/run-state.ts and correction.ts).
-- No column is a score (plan rule 21). Vendor-written text: corrections.text and questions.answer.
--
-- Delete rules. A run's files (review/photo-model/<run id>/) hold photo pixels and must be deleted by the purge, so a run
-- outlives what it belongs to: product, vendor, evidence set, scan and user are ON DELETE SET NULL, and a run without a
-- product, vendor or set is due for the purge, which deletes the row once the files are gone. Versions, corrections and
-- questions go with their run (CASCADE). An accepted version's asset is SET NULL (the asset is a copy and stands alone).
-- Reviewed rollback: prisma/rollbacks/20261115120000_photo_model_runs.sql.
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "photo_model_runs" (
    "id" TEXT NOT NULL,
    "product_id" TEXT,
    "vendor_id" TEXT,
    "evidence_id" TEXT,
    "started_by_id" TEXT,
    "scan_asset_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "step" TEXT NOT NULL DEFAULT 'PREPARE',
    "failure_code" TEXT,
    "prompt_version" TEXT NOT NULL,
    "operation_id" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "lease_until" TIMESTAMP(3),
    "lease_token" TEXT,
    "worker_deadline_at" TIMESTAMP(3),
    "worker_tries" INTEGER NOT NULL DEFAULT 0,
    "worker_result_at" TIMESTAMP(3),
    "worker_failure_code" TEXT,
    "scan_measure" JSONB,
    "round_id" TEXT,
    "round_origin" TEXT,
    "round_layer" TEXT,
    "round_base_version_id" TEXT,
    "round_tasks" JSONB NOT NULL DEFAULT '[]',
    "work" JSONB,
    "rounds_used" INTEGER NOT NULL DEFAULT 0,
    "rounds_forgiven" INTEGER NOT NULL DEFAULT 0,
    "spend_forgiven_micro_usd" BIGINT NOT NULL DEFAULT 0,
    "resume_at" TIMESTAMP(3),
    "purge_due_at" TIMESTAMP(3) NOT NULL,
    "purge_lease_until" TIMESTAMP(3),
    "purge_attempt_at" TIMESTAMP(3),
    "purged_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "photo_model_runs_pkey" PRIMARY KEY ("id"),
    -- A UUID: safe in a storage prefix (review/photo-model/<id>/) and in the ledger's operation id.
    CONSTRAINT "photo_model_runs_id_check" CHECK ("id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    -- Every call of the run carries this id (the AiClient pattern ^[a-zA-Z0-9_-]{1,128}$); a product's spend is summed by it.
    CONSTRAINT "photo_model_runs_operation_id_check" CHECK ("operation_id" = 'pm-' || "id"),
    CONSTRAINT "photo_model_runs_status_check" CHECK ("status" IN ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED')),
    CONSTRAINT "photo_model_runs_step_check" CHECK ("step" IN ('PREPARE', 'SCAN_MEASURE', 'SIZE_QUESTION', 'DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME', 'RENDER', 'READY')),
    -- The step READY exactly while no round is under way; an ended run keeps the step it ended at.
    CONSTRAINT "photo_model_runs_step_ready_check" CHECK (
        "status" IN ('FAILED', 'CANCELLED', 'EXPIRED') OR (("step" = 'READY') = ("status" IN ('READY', 'ACCEPTED')))),
    -- The one waiting rule (D4, D7): a run waits for the vendor only at the size question.
    CONSTRAINT "photo_model_runs_waiting_vendor_check" CHECK ("status" <> 'WAITING_VENDOR' OR "step" = 'SIZE_QUESTION'),
    -- Review B4: a run that waits for the worker has a deadline and a try count, and is at one of the two worker steps.
    CONSTRAINT "photo_model_runs_waiting_worker_check" CHECK (
        "worker_tries" BETWEEN 0 AND 2
        AND ("status" <> 'WAITING_WORKER' OR ("step" IN ('SCAN_MEASURE', 'RENDER') AND "worker_deadline_at" IS NOT NULL AND "worker_tries" >= 1))),
    -- A run waits for a budget with a date (what the vendor is shown), and only then.
    CONSTRAINT "photo_model_runs_waiting_budget_check" CHECK (("status" = 'WAITING_BUDGET') = ("resume_at" IS NOT NULL)),
    -- The row lease exactly while RUNNING (a lapsed lease is a RUNNING row whose lease_until has passed).
    CONSTRAINT "photo_model_runs_lease_check" CHECK (
        ("status" = 'RUNNING') = ("lease_token" IS NOT NULL) AND ("status" = 'RUNNING') = ("lease_until" IS NOT NULL)),
    -- Claims of the current step without an advance; the third lapsed claim ends the round as INTERRUPTED.
    CONSTRAINT "photo_model_runs_attempts_check" CHECK ("attempts" BETWEEN 0 AND 3),
    -- A round exactly in the working statuses, in one slot: a run cannot hold two queued rounds (review M8). A layer exactly
    -- for a correction; a base version exactly for every round but the first.
    CONSTRAINT "photo_model_runs_round_check" CHECK (
        ("status" IN ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET')) = ("round_id" IS NOT NULL)
        AND ("round_id" IS NULL) = ("round_origin" IS NULL)
        AND ("round_origin" IS NULL OR "round_origin" IN ('FIRST', 'CORRECTION', 'ANSWER', 'PHOTOS_ADDED'))
        AND ("round_layer" IS NULL OR "round_layer" IN ('FRAME', 'PARTS', 'SURFACE'))
        AND ("round_layer" IS NOT NULL) = (COALESCE("round_origin", '') = 'CORRECTION')
        AND ("round_base_version_id" IS NULL) = (COALESCE("round_origin", 'FIRST') = 'FIRST')),
    -- The calls a round has started: at most five tasks, each started at most twice (review B5.3).
    CONSTRAINT "photo_model_runs_round_tasks_check" CHECK (
        CASE WHEN jsonb_typeof("round_tasks") <> 'array' THEN false ELSE jsonb_array_length("round_tasks") <= 10 END),
    CONSTRAINT "photo_model_runs_json_check" CHECK (
        ("work" IS NULL OR jsonb_typeof("work") = 'object') AND ("scan_measure" IS NULL OR jsonb_typeof("scan_measure") = 'object')),
    CONSTRAINT "photo_model_runs_rounds_check" CHECK (
        "rounds_used" >= 0 AND "rounds_forgiven" BETWEEN 0 AND "rounds_used" AND "spend_forgiven_micro_usd" >= 0),
    -- An ended run has its end time and says why; codes are upper-case words.
    CONSTRAINT "photo_model_runs_finished_check" CHECK (("status" IN ('FAILED', 'CANCELLED', 'EXPIRED')) = ("finished_at" IS NOT NULL)),
    CONSTRAINT "photo_model_runs_failure_code_check" CHECK (
        ("status" NOT IN ('FAILED', 'CANCELLED', 'EXPIRED') OR "failure_code" IS NOT NULL)
        AND ("failure_code" IS NULL OR "failure_code" ~ '^[A-Z][A-Z0-9_]{1,63}$')
        AND ("worker_failure_code" IS NULL OR "worker_failure_code" ~ '^[A-Z][A-Z0-9_]{1,63}$')),
    -- Only an ended run is purged (the purge's claim ends a live run as EXPIRED before any file is deleted).
    CONSTRAINT "photo_model_runs_purged_check" CHECK ("purged_at" IS NULL OR "status" IN ('FAILED', 'CANCELLED', 'EXPIRED'))
);

-- CreateTable
CREATE TABLE "photo_model_versions" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "n" INTEGER NOT NULL,
    "round_id" TEXT NOT NULL,
    "parent_version_id" TEXT,
    "origin" TEXT NOT NULL,
    "layer" TEXT,
    "draft" JSONB NOT NULL,
    "frame" JSONB,
    "build_report" JSONB NOT NULL,
    "checks" JSONB NOT NULL,
    "frame_shas" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RENDERING',
    "failure_code" TEXT,
    "glb_key" TEXT,
    "renders" JSONB,
    "validation" JSONB,
    "rendered_at" TIMESTAMP(3),
    "asset_id" TEXT,
    "accepted_at" TIMESTAMP(3),
    "accepted_by_id" TEXT,
    "acceptance" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_model_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "photo_model_versions_n_check" CHECK ("n" BETWEEN 1 AND 9999),
    CONSTRAINT "photo_model_versions_origin_check" CHECK (
        "origin" IN ('FIRST', 'CORRECTION', 'ANSWER', 'PHOTOS_ADDED')
        AND ("layer" IS NULL OR "layer" IN ('FRAME', 'PARTS', 'SURFACE'))
        AND ("layer" IS NOT NULL) = ("origin" = 'CORRECTION')
        AND ("parent_version_id" IS NULL) = ("origin" = 'FIRST')),
    CONSTRAINT "photo_model_versions_status_check" CHECK ("status" IN ('RENDERING', 'READY', 'FAILED')),
    -- What the API writes at creation. Review M7: the sha256 of each of the 3 to 12 frames the version was built from.
    CONSTRAINT "photo_model_versions_json_check" CHECK (
        jsonb_typeof("draft") = 'object' AND ("frame" IS NULL OR jsonb_typeof("frame") = 'object')
        AND jsonb_typeof("build_report") = 'object' AND jsonb_typeof("checks") = 'array'
        AND ("validation" IS NULL OR jsonb_typeof("validation") = 'object')
        AND ("acceptance" IS NULL OR jsonb_typeof("acceptance") = 'object')),
    CONSTRAINT "photo_model_versions_frame_shas_check" CHECK (
        CASE WHEN jsonb_typeof("frame_shas") <> 'array' THEN false ELSE jsonb_array_length("frame_shas") BETWEEN 3 AND 12 END),
    -- The worker's result: a rendered version has its file and its six views; a failed one says why; both have their time.
    CONSTRAINT "photo_model_versions_result_check" CHECK (
        ("status" = 'READY') = ("glb_key" IS NOT NULL) AND ("status" = 'READY') = ("renders" IS NOT NULL)
        AND ("status" = 'FAILED') = ("failure_code" IS NOT NULL) AND ("status" = 'RENDERING') = ("rendered_at" IS NULL)
        AND ("failure_code" IS NULL OR "failure_code" ~ '^[A-Z][A-Z0-9_]{1,63}$')),
    -- The file lies under its own run and version (spec D8), so the purge by prefix takes it.
    CONSTRAINT "photo_model_versions_glb_key_check" CHECK (
        "glb_key" IS NULL OR "glb_key" ~ ('^review/photo-model/' || "run_id" || '/' || "n"::text || '/model-[0-9a-f]{64}[.]glb$')),
    CONSTRAINT "photo_model_versions_renders_check" CHECK (
        CASE WHEN "renders" IS NULL THEN true WHEN jsonb_typeof("renders") <> 'array' THEN false ELSE jsonb_array_length("renders") = 6 END),
    -- Only a rendered version is accepted. (asset_id is ON DELETE SET NULL: an accepted version may lose its asset.)
    CONSTRAINT "photo_model_versions_accept_check" CHECK (
        ("accepted_at" IS NULL) = ("acceptance" IS NULL)
        AND ("accepted_at" IS NULL OR "status" = 'READY')
        AND ("asset_id" IS NULL OR "accepted_at" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "photo_model_corrections" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "round_id" TEXT NOT NULL,
    "base_version_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "layer" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "photo" JSONB,
    "render" JSONB,
    "counts" JSONB,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_model_corrections_pkey" PRIMARY KEY ("id"),
    -- One round is 1 to 5 points (unique round_id + position).
    CONSTRAINT "photo_model_corrections_position_check" CHECK ("position" BETWEEN 0 AND 4),
    CONSTRAINT "photo_model_corrections_layer_check" CHECK ("layer" IN ('FRAME', 'PARTS', 'SURFACE')),
    -- One sentence of at most 300 characters; the parser strips control characters (C0, DEL, C1) and the database refuses them.
    CONSTRAINT "photo_model_corrections_text_check" CHECK (
        char_length("text") BETWEEN 1 AND 300
        AND "text" !~ ('[' || chr(1) || '-' || chr(31) || chr(127) || '-' || chr(159) || ']')),
    CONSTRAINT "photo_model_corrections_json_check" CHECK (
        ("photo" IS NULL OR jsonb_typeof("photo") = 'object') AND ("render" IS NULL OR jsonb_typeof("render") = 'object')
        AND ("counts" IS NULL OR jsonb_typeof("counts") = 'object'))
);

-- CreateTable
CREATE TABLE "photo_model_questions" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "version_id" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "kind" TEXT NOT NULL,
    "options" JSONB NOT NULL DEFAULT '[]',
    "photo_index" INTEGER,
    "text" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "answer" JSONB,
    "answered_at" TIMESTAMP(3),
    "answered_by_id" TEXT,
    "answer_round_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_model_questions_pkey" PRIMARY KEY ("id"),
    -- At most five questions per version (unique version_id + position).
    CONSTRAINT "photo_model_questions_position_check" CHECK ("position" BETWEEN 0 AND 4),
    CONSTRAINT "photo_model_questions_source_check" CHECK ("source" IN ('CHECK', 'MODEL')),
    CONSTRAINT "photo_model_questions_kind_check" CHECK ("kind" IN ('COUNT', 'CHOICE', 'YES_NO', 'TEXT')),
    CONSTRAINT "photo_model_questions_status_check" CHECK ("status" IN ('OPEN', 'ANSWERED', 'CLOSED')),
    CONSTRAINT "photo_model_questions_code_check" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$'),
    -- Only the size mismatch is asked before a version exists (it is the one question a run waits for).
    CONSTRAINT "photo_model_questions_version_check" CHECK (("version_id" IS NULL) = ("code" = 'SIZE_MISMATCH')),
    CONSTRAINT "photo_model_questions_json_check" CHECK (
        jsonb_typeof("params") = 'object' AND ("answer" IS NULL OR jsonb_typeof("answer") = 'object')
        AND CASE WHEN jsonb_typeof("options") <> 'array' THEN false ELSE jsonb_array_length("options") <= 6 END),
    CONSTRAINT "photo_model_questions_photo_index_check" CHECK ("photo_index" IS NULL OR "photo_index" BETWEEN 0 AND 11),
    -- A sentence exactly on a model's question, at most 160 characters; a check's text comes from its code.
    CONSTRAINT "photo_model_questions_text_check" CHECK (
        ("source" = 'MODEL') = ("text" IS NOT NULL) AND ("text" IS NULL OR char_length("text") BETWEEN 1 AND 160)),
    -- No control character (C0, DEL, C1) in what a vendor is shown: the sentence, and the options. jsonb prints a C0 character
    -- as a backslash escape, so after the escaped backslashes and quotes are taken out no backslash may be left.
    CONSTRAINT "photo_model_questions_control_check" CHECK (
        ("text" IS NULL OR "text" !~ ('[' || chr(1) || '-' || chr(31) || chr(127) || '-' || chr(159) || ']'))
        AND "options"::text !~ ('[' || chr(127) || '-' || chr(159) || ']')
        AND strpos(replace(replace("options"::text, chr(92) || chr(92), ''), chr(92) || '"', ''), chr(92)) = 0),
    CONSTRAINT "photo_model_questions_answer_check" CHECK (
        ("status" = 'ANSWERED') = ("answer" IS NOT NULL) AND ("answer" IS NULL) = ("answered_at" IS NULL)
        AND ("answer_round_id" IS NULL OR "answer" IS NOT NULL))
);

-- CreateIndex
CREATE INDEX "photo_model_runs_product_id_created_at_idx" ON "photo_model_runs"("product_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "photo_model_runs_vendor_id_created_at_idx" ON "photo_model_runs"("vendor_id", "created_at");

-- CreateIndex
CREATE INDEX "photo_model_runs_evidence_id_idx" ON "photo_model_runs"("evidence_id");

-- CreateIndex
CREATE INDEX "photo_model_runs_scan_asset_id_idx" ON "photo_model_runs"("scan_asset_id");

-- CreateIndex
CREATE INDEX "photo_model_runs_started_by_id_idx" ON "photo_model_runs"("started_by_id");

-- CreateIndex
CREATE INDEX "photo_model_runs_round_base_version_id_idx" ON "photo_model_runs"("round_base_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "photo_model_versions_round_id_key" ON "photo_model_versions"("round_id");

-- CreateIndex
CREATE UNIQUE INDEX "photo_model_versions_asset_id_key" ON "photo_model_versions"("asset_id");

-- CreateIndex
CREATE INDEX "photo_model_versions_parent_version_id_idx" ON "photo_model_versions"("parent_version_id");

-- CreateIndex
CREATE INDEX "photo_model_versions_accepted_by_id_idx" ON "photo_model_versions"("accepted_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "photo_model_versions_run_id_n_key" ON "photo_model_versions"("run_id", "n");

-- CreateIndex
CREATE INDEX "photo_model_corrections_run_id_created_at_idx" ON "photo_model_corrections"("run_id", "created_at");

-- CreateIndex
CREATE INDEX "photo_model_corrections_base_version_id_idx" ON "photo_model_corrections"("base_version_id");

-- CreateIndex
CREATE INDEX "photo_model_corrections_created_by_id_idx" ON "photo_model_corrections"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "photo_model_corrections_round_id_position_key" ON "photo_model_corrections"("round_id", "position");

-- CreateIndex
CREATE INDEX "photo_model_questions_run_id_status_idx" ON "photo_model_questions"("run_id", "status");

-- CreateIndex
CREATE INDEX "photo_model_questions_answered_by_id_idx" ON "photo_model_questions"("answered_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "photo_model_questions_version_id_position_key" ON "photo_model_questions"("version_id", "position");

-- Partial indexes (raw SQL, kept out of schema.prisma):
-- one live run per product (D10); FAILED, CANCELLED and EXPIRED runs do not count, and a deleted product's runs (NULL) never collide;
CREATE UNIQUE INDEX "photo_model_runs_live_product_key" ON "photo_model_runs"("product_id")
    WHERE "status" IN ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED');
-- the runner's claim: the oldest row that is queued, under a lapsed lease, back from the worker or past a budget wait;
CREATE INDEX "photo_model_runs_claim_idx" ON "photo_model_runs"("created_at")
    WHERE "status" IN ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_BUDGET');
-- the purge's claim: runs whose files still exist;
CREATE INDEX "photo_model_runs_unpurged_idx" ON "photo_model_runs"("purge_due_at") WHERE "purged_at" IS NULL;
-- a run has one first model;
CREATE UNIQUE INDEX "photo_model_versions_first_key" ON "photo_model_versions"("run_id") WHERE "origin" = 'FIRST';
-- a run holds one open size question.
CREATE UNIQUE INDEX "photo_model_questions_size_key" ON "photo_model_questions"("run_id") WHERE "code" = 'SIZE_MISMATCH' AND "status" = 'OPEN';

-- Review M8: a version is immutable. What the API wrote at creation never changes; the worker's result is written once,
-- while the version is RENDERING. The accept fields (asset_id, accepted_at, accepted_by_id, acceptance) are written once per
-- accept: after accepted_at is set they change only by being cleared all together; the asset and the user may also go to
-- NULL alone (their ON DELETE SET NULL).
CREATE FUNCTION "photo_model_versions_write_once"() RETURNS trigger AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.n IS DISTINCT FROM OLD.n
     OR NEW.round_id IS DISTINCT FROM OLD.round_id OR NEW.parent_version_id IS DISTINCT FROM OLD.parent_version_id
     OR NEW.origin IS DISTINCT FROM OLD.origin OR NEW.layer IS DISTINCT FROM OLD.layer
     OR NEW.draft IS DISTINCT FROM OLD.draft OR NEW.frame IS DISTINCT FROM OLD.frame
     OR NEW.build_report IS DISTINCT FROM OLD.build_report OR NEW.checks IS DISTINCT FROM OLD.checks
     OR NEW.frame_shas IS DISTINCT FROM OLD.frame_shas OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A photo model version is written once at its creation'
      USING ERRCODE = '23514', CONSTRAINT = 'photo_model_versions_write_once', TABLE = 'photo_model_versions';
  END IF;
  IF OLD.status <> 'RENDERING' AND (
     NEW.status IS DISTINCT FROM OLD.status OR NEW.failure_code IS DISTINCT FROM OLD.failure_code
     OR NEW.glb_key IS DISTINCT FROM OLD.glb_key OR NEW.renders IS DISTINCT FROM OLD.renders
     OR NEW.validation IS DISTINCT FROM OLD.validation OR NEW.rendered_at IS DISTINCT FROM OLD.rendered_at) THEN
    RAISE EXCEPTION 'The result of a photo model version is written once, while it is RENDERING'
      USING ERRCODE = '23514', CONSTRAINT = 'photo_model_versions_result_once', TABLE = 'photo_model_versions';
  END IF;
  IF OLD.accepted_at IS NOT NULL
     AND NOT (NEW.accepted_at IS NULL AND NEW.accepted_by_id IS NULL AND NEW.acceptance IS NULL AND NEW.asset_id IS NULL)
     AND (NEW.accepted_at IS DISTINCT FROM OLD.accepted_at OR NEW.acceptance IS DISTINCT FROM OLD.acceptance
          OR (NEW.accepted_by_id IS NOT NULL AND NEW.accepted_by_id IS DISTINCT FROM OLD.accepted_by_id)
          OR (NEW.asset_id IS NOT NULL AND NEW.asset_id IS DISTINCT FROM OLD.asset_id)) THEN
    RAISE EXCEPTION 'An accepted photo model version is accepted again only after its accept fields were cleared together'
      USING ERRCODE = '23514', CONSTRAINT = 'photo_model_versions_accept_once', TABLE = 'photo_model_versions';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "photo_model_versions_write_once_trg"
  BEFORE UPDATE ON "photo_model_versions"
  FOR EACH ROW EXECUTE FUNCTION "photo_model_versions_write_once"();

-- A version's parent is a version of the same run (the parent never changes afterwards: the trigger above).
CREATE FUNCTION "photo_model_versions_parent_same_run"() RETURNS trigger AS $$
BEGIN
  IF NEW.parent_version_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM photo_model_versions p WHERE p.id = NEW.parent_version_id AND p.run_id = NEW.run_id) THEN
    RAISE EXCEPTION 'The parent of a photo model version must be a version of the same run'
      USING ERRCODE = '23514', CONSTRAINT = 'photo_model_versions_parent_same_run', TABLE = 'photo_model_versions';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "photo_model_versions_parent_same_run_trg"
  BEFORE INSERT ON "photo_model_versions"
  FOR EACH ROW EXECUTE FUNCTION "photo_model_versions_parent_same_run"();

-- AddForeignKey
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_evidence_id_fkey" FOREIGN KEY ("evidence_id") REFERENCES "capture_evidence"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_scan_asset_id_fkey" FOREIGN KEY ("scan_asset_id") REFERENCES "assets_3d"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_round_base_version_id_fkey" FOREIGN KEY ("round_base_version_id") REFERENCES "photo_model_versions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "photo_model_versions" ADD CONSTRAINT "photo_model_versions_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "photo_model_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_versions" ADD CONSTRAINT "photo_model_versions_parent_version_id_fkey" FOREIGN KEY ("parent_version_id") REFERENCES "photo_model_versions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "photo_model_versions" ADD CONSTRAINT "photo_model_versions_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets_3d"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_versions" ADD CONSTRAINT "photo_model_versions_accepted_by_id_fkey" FOREIGN KEY ("accepted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_corrections" ADD CONSTRAINT "photo_model_corrections_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "photo_model_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_corrections" ADD CONSTRAINT "photo_model_corrections_base_version_id_fkey" FOREIGN KEY ("base_version_id") REFERENCES "photo_model_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_corrections" ADD CONSTRAINT "photo_model_corrections_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_questions" ADD CONSTRAINT "photo_model_questions_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "photo_model_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_questions" ADD CONSTRAINT "photo_model_questions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "photo_model_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_model_questions" ADD CONSTRAINT "photo_model_questions_answered_by_id_fkey" FOREIGN KEY ("answered_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
