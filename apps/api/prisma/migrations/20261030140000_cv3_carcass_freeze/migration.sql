-- CV3-02a §8: a configurable line's carcass defaults are frozen once it leaves DRAFT. After 02 they shape every part, the
-- module envelope and later the cut list and the quote, and placed configs pin template revisions of the line, so a
-- change would silently re-shape stored kitchens; a later change needs a new line. Forward-only: one function and one
-- trigger on config_lines; no row is rewritten and nothing is retroactive (a line that already left DRAFT keeps what it
-- has, and only its next change is judged). Refused with 23514:
--  * config_lines_carcass_frozen: `carcass_defaults` changed on a line that is not DRAFT, or a line that left DRAFT is
--    set back to DRAFT (that would reopen the freeze);
--  * config_lines_carcass_complete: a line leaves DRAFT (or is inserted outside DRAFT) without all six numeric keys
--    panelT, backT, plinthH, worktopT, toeRecess, wallUnitBottom.
-- The service checks the same rules first (409 CONFIG_CARCASS_FROZEN / CONFIG_LINE_PUBLISHED, 422 CONFIG_CARCASS_INVALID).
-- Reviewed rollback: prisma/rollbacks/20261030140000_cv3_carcass_freeze.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE FUNCTION "config_lines_carcass_guard"() RETURNS trigger AS $$
DECLARE
  complete boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status <> 'DRAFT' THEN
    IF NEW.status = 'DRAFT' THEN
      RAISE EXCEPTION 'A configurable line that has left DRAFT cannot return to it'
        USING ERRCODE = '23514', CONSTRAINT = 'config_lines_carcass_frozen', TABLE = 'config_lines';
    END IF;
    IF NEW.carcass_defaults IS DISTINCT FROM OLD.carcass_defaults THEN
      RAISE EXCEPTION 'The carcass defaults of a configurable line are frozen once it leaves DRAFT'
        USING ERRCODE = '23514', CONSTRAINT = 'config_lines_carcass_frozen', TABLE = 'config_lines';
    END IF;
  END IF;
  IF NEW.status <> 'DRAFT' AND (TG_OP = 'INSERT' OR OLD.status = 'DRAFT') THEN
    SELECT count(*) = 6 INTO complete
      FROM jsonb_each(NEW.carcass_defaults) AS e(key, value)
     WHERE e.key IN ('panelT', 'backT', 'plinthH', 'worktopT', 'toeRecess', 'wallUnitBottom') AND jsonb_typeof(e.value) = 'number';
    IF NOT complete THEN
      RAISE EXCEPTION 'A configurable line leaves DRAFT only with all six carcass defaults'
        USING ERRCODE = '23514', CONSTRAINT = 'config_lines_carcass_complete', TABLE = 'config_lines';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "config_lines_carcass_guard_trg" BEFORE INSERT OR UPDATE OF "status", "carcass_defaults" ON "config_lines"
  FOR EACH ROW EXECUTE FUNCTION "config_lines_carcass_guard"();
