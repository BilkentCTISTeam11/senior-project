-- M9-3D: account deletion (spec M9-3 §8). Additive: two new tables and indexes on user foreign keys; nothing existing changes.
--  * account_deletions: one row per deletion request, step markers so the flow can be repeated; cascades with the user.
--  * consent_evidence: append-only, NO foreign key to users and no personal data (user_hash = HMAC-SHA256 of the user id with a
--    server secret; key_id names the key, so a rotated key can still find old rows). It must survive the user's hard delete.
--  * indexes on the user_id-style foreign keys the hard delete cascades through (the Postgres cascade scans a table without one).
CREATE TABLE "account_deletions" (
    "user_id" TEXT NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hard_delete_at" TIMESTAMP(3) NOT NULL,
    "sessions_revoked_at" TIMESTAMP(3),
    "data_purged_at" TIMESTAMP(3),
    "content_removed_at" TIMESTAMP(3),
    "notified_at" TIMESTAMP(3),
    "anonymised_at" TIMESTAMP(3),

    CONSTRAINT "account_deletions_pkey" PRIMARY KEY ("user_id")
);

CREATE INDEX "account_deletions_hard_delete_at_idx" ON "account_deletions"("hard_delete_at");
CREATE INDEX "account_deletions_anonymised_at_requested_at_idx" ON "account_deletions"("anonymised_at", "requested_at");

ALTER TABLE "account_deletions" ADD CONSTRAINT "account_deletions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "consent_evidence" (
    "id" TEXT NOT NULL,
    "user_hash" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "type" TEXT,
    "version" INTEGER,
    "text_sha256" TEXT,
    "locale" TEXT,
    "event" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_evidence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "consent_evidence_event_values" CHECK ("event" IN (
      'grant', 'withdraw', 'purge_request', 'purge_done', 'purge_pending',
      'training_purge_request', 'training_purge_done', 'training_purge_pending', 'account_deleted')),
    CONSTRAINT "consent_evidence_user_hash_shape" CHECK ("user_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "consent_evidence_key_id_shape" CHECK ("key_id" ~ '^[0-9a-f]{8}$'),
    CONSTRAINT "consent_evidence_text_sha256_shape" CHECK ("text_sha256" IS NULL OR "text_sha256" ~ '^[0-9a-f]{64}$')
);

CREATE INDEX "consent_evidence_user_hash_at_idx" ON "consent_evidence"("user_hash", "at");

-- Append-only: a row is never changed, the table is never truncated, and a row may be deleted only once it is older than the
-- retention period (10 years: spec L9, open decision). A retention job, when it exists, deletes only such rows.
CREATE FUNCTION "consent_evidence_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."at" < now() - interval '10 years' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'consent_evidence is append-only: rows are kept for 10 years';
  END IF;
  RAISE EXCEPTION 'consent_evidence is append-only';
END;
$$;

CREATE TRIGGER "consent_evidence_no_update" BEFORE UPDATE ON "consent_evidence"
  FOR EACH ROW EXECUTE FUNCTION "consent_evidence_guard"();
CREATE TRIGGER "consent_evidence_no_delete" BEFORE DELETE ON "consent_evidence"
  FOR EACH ROW EXECUTE FUNCTION "consent_evidence_guard"();
CREATE TRIGGER "consent_evidence_no_truncate" BEFORE TRUNCATE ON "consent_evidence"
  FOR EACH STATEMENT EXECUTE FUNCTION "consent_evidence_guard"();

CREATE INDEX "product_reviews_user_id_idx" ON "product_reviews"("user_id");
CREATE INDEX "store_reviews_user_id_idx" ON "store_reviews"("user_id");
CREATE INDEX "product_questions_user_id_idx" ON "product_questions"("user_id");
CREATE INDEX "messages_sender_id_idx" ON "messages"("sender_id");
CREATE INDEX "messages_attached_design_id_idx" ON "messages"("attached_design_id");
CREATE INDEX "message_reports_reporter_id_idx" ON "message_reports"("reporter_id");
CREATE INDEX "design_shares_created_by_id_idx" ON "design_shares"("created_by_id");
CREATE INDEX "design_copy_invites_created_by_id_idx" ON "design_copy_invites"("created_by_id");
CREATE INDEX "design_copy_invites_used_by_id_idx" ON "design_copy_invites"("used_by_id");
