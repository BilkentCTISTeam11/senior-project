-- A08 / FR-ADM-07: append-only trail of admin decisions. No backfill: earlier decisions keep their
-- decided_at/decided_by columns on the records themselves.
CREATE TABLE "admin_audit_logs" (
    "id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "target_label" TEXT,
    "reason_code" TEXT,
    "note" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "admin_audit_logs_target_type_target_id_created_at_idx" ON "admin_audit_logs"("target_type", "target_id", "created_at");
CREATE INDEX "admin_audit_logs_actor_id_created_at_idx" ON "admin_audit_logs"("actor_id", "created_at");
CREATE INDEX "admin_audit_logs_action_created_at_idx" ON "admin_audit_logs"("action", "created_at");
CREATE INDEX "admin_audit_logs_created_at_idx" ON "admin_audit_logs"("created_at");

-- Records cannot be changed or removed ("Kayıtlar değiştirilemez"). The only escape hatch is a session that
-- sets keyif.audit_maintenance = 'on' (SET LOCAL inside a transaction), used by the e2e suite to remove the
-- rows it created for its own throw-away vendors. Rollback: DROP TRIGGER, DROP FUNCTION, DROP TABLE.
CREATE FUNCTION "admin_audit_logs_immutable"() RETURNS trigger AS $$
BEGIN
  IF current_setting('keyif.audit_maintenance', true) = 'on' THEN
    RETURN OLD; -- NULL for the statement-level TRUNCATE trigger, ignored there
  END IF;
  RAISE EXCEPTION 'admin_audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "admin_audit_logs_no_update_delete"
  BEFORE UPDATE OR DELETE ON "admin_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "admin_audit_logs_immutable"();

CREATE TRIGGER "admin_audit_logs_no_truncate"
  BEFORE TRUNCATE ON "admin_audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "admin_audit_logs_immutable"();
