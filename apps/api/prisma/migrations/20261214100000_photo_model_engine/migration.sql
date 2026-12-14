-- OC-17 part A1 (spec §3): the engine of a photo model run, the DETAILED engine's steps and its call counter.
--
-- Back-compatible: every row stored before reads FAST (the default), keeps the step it has and counts no agent call.
-- Code from before this migration still works on the new schema (it never names the new columns, and an INSERT without
-- them gets FAST and 0), so the migration is applied BEFORE the code that reads them.
--
-- `round_tasks` keeps its bound of 10: a DETAILED round never writes it; its calls are counted in `round_calls`.

-- The engine of the run: FAST is the parts list (OC-10a), DETAILED the script agent. Chosen at enrolment, never changed.
ALTER TABLE "photo_model_runs" ADD COLUMN "engine" TEXT NOT NULL DEFAULT 'FAST'
    CONSTRAINT "photo_model_runs_engine_check" CHECK ("engine" IN ('FAST', 'DETAILED'));

-- DETAILED steps: CLASSIFY (API, one call), AGENT (API, one paid call and its inline zooms), AGENT_BUILD (worker),
-- AGENT_CHECK (API, the reviewer's calls), FINISH (API, materials, checks and the version). RENDER and READY are shared.
ALTER TABLE "photo_model_runs" DROP CONSTRAINT "photo_model_runs_step_check";
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_step_check" CHECK ("step" IN ('PREPARE', 'SCAN_MEASURE', 'SIZE_QUESTION', 'DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME', 'RENDER', 'READY', 'CLASSIFY', 'AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH'));

-- A run that waits for the worker is at one of the three worker steps (AGENT_BUILD is the sculpt job's).
ALTER TABLE "photo_model_runs" DROP CONSTRAINT "photo_model_runs_waiting_worker_check";
ALTER TABLE "photo_model_runs" ADD CONSTRAINT "photo_model_runs_waiting_worker_check" CHECK (
    "worker_tries" BETWEEN 0 AND 2
    AND ("status" <> 'WAITING_WORKER' OR ("step" IN ('SCAN_MEASURE', 'RENDER', 'AGENT_BUILD') AND "worker_deadline_at" IS NOT NULL AND "worker_tries" >= 1)));

-- The paid calls a DETAILED round has started (classifier, agent, reviewer), counted before each is sent. 64 is the
-- backstop; the tier's own cap is the working bound. A FAST row never counts here.
ALTER TABLE "photo_model_runs" ADD COLUMN "round_calls" INTEGER NOT NULL DEFAULT 0
    CONSTRAINT "photo_model_runs_round_calls_check" CHECK ("round_calls" BETWEEN 0 AND 64 AND ("engine" = 'DETAILED' OR "round_calls" = 0));

-- A version keeps the engine that made it, and a DETAILED version its forma script (at most 256 KiB), written once.
ALTER TABLE "photo_model_versions" ADD COLUMN "engine" TEXT NOT NULL DEFAULT 'FAST'
    CONSTRAINT "photo_model_versions_engine_check" CHECK ("engine" IN ('FAST', 'DETAILED'));
ALTER TABLE "photo_model_versions" ADD COLUMN "script" TEXT
    CONSTRAINT "photo_model_versions_script_check" CHECK (("script" IS NULL) = ("engine" = 'FAST') AND octet_length("script") <= 262144);

-- The write-once trigger of 20261115120000, with `engine` and `script` among the fields written at creation only.
CREATE OR REPLACE FUNCTION "photo_model_versions_write_once"() RETURNS trigger AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.n IS DISTINCT FROM OLD.n
     OR NEW.round_id IS DISTINCT FROM OLD.round_id OR NEW.parent_version_id IS DISTINCT FROM OLD.parent_version_id
     OR NEW.origin IS DISTINCT FROM OLD.origin OR NEW.layer IS DISTINCT FROM OLD.layer
     OR NEW.draft IS DISTINCT FROM OLD.draft OR NEW.frame IS DISTINCT FROM OLD.frame
     OR NEW.build_report IS DISTINCT FROM OLD.build_report OR NEW.checks IS DISTINCT FROM OLD.checks
     OR NEW.frame_shas IS DISTINCT FROM OLD.frame_shas OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.engine IS DISTINCT FROM OLD.engine OR NEW.script IS DISTINCT FROM OLD.script THEN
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
