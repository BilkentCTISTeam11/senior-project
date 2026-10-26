-- Faz 5 (admin panel): admin members and invites (A14), end-user account status (A24), report numbers (A15),
-- message reports and restricted threads (A28).
--
-- Backfill:
--   * every existing, not deleted ADMIN user becomes an ACTIVE SUPER_ADMIN member (nobody loses access);
--   * vendor_appeals.number and review_reports.number are numbered by creation time.
-- Reversible: drop the new tables, columns and types (no existing data is rewritten).

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE "AdminRole" AS ENUM ('SUPER_ADMIN', 'MODERATOR', 'VENDOR_OPS', 'CONTENT_EDITOR', 'ANALYST');
CREATE TYPE "AdminMemberStatus" AS ENUM ('ACTIVE', 'DISABLED');
CREATE TYPE "MessageReportReason" AS ENUM ('SPAM', 'MISLEADING', 'ABUSIVE', 'OFF_PLATFORM', 'PERSONAL_DATA', 'OTHER');
CREATE TYPE "MessageReportStatus" AS ENUM ('OPEN', 'NO_VIOLATION', 'WARNED', 'RESTRICTED');
CREATE TYPE "ReportSide" AS ENUM ('USER', 'VENDOR');

-- Users: account status (A24). An end date only makes sense on a suspension.
ALTER TABLE "users" ADD COLUMN "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN "suspended_until" TIMESTAMP(3),
ADD COLUMN "status_reason" TEXT,
ADD COLUMN "status_changed_at" TIMESTAMP(3);
ALTER TABLE "users" ADD CONSTRAINT "users_suspension_consistent"
  CHECK (status = 'SUSPENDED' OR suspended_until IS NULL);

-- Threads: restriction (A28).
ALTER TABLE "inquiry_threads" ADD COLUMN "restricted_at" TIMESTAMP(3);

-- Report numbers (A15), numbered in creation order, then continued by the sequence.
ALTER TABLE "vendor_appeals" ADD COLUMN "number" INTEGER;
CREATE SEQUENCE "vendor_appeals_number_seq" OWNED BY "vendor_appeals"."number";
UPDATE "vendor_appeals" a SET "number" = n.rn
  FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn FROM "vendor_appeals") n WHERE a.id = n.id;
SELECT setval('"vendor_appeals_number_seq"', COALESCE((SELECT max("number") FROM "vendor_appeals"), 0) + 1, false);
ALTER TABLE "vendor_appeals" ALTER COLUMN "number" SET DEFAULT nextval('"vendor_appeals_number_seq"'),
  ALTER COLUMN "number" SET NOT NULL;
CREATE UNIQUE INDEX "vendor_appeals_number_key" ON "vendor_appeals"("number");

ALTER TABLE "review_reports" ADD COLUMN "number" INTEGER;
CREATE SEQUENCE "review_reports_number_seq" OWNED BY "review_reports"."number";
UPDATE "review_reports" r SET "number" = n.rn
  FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn FROM "review_reports") n WHERE r.id = n.id;
SELECT setval('"review_reports_number_seq"', COALESCE((SELECT max("number") FROM "review_reports"), 0) + 1, false);
ALTER TABLE "review_reports" ALTER COLUMN "number" SET DEFAULT nextval('"review_reports_number_seq"'),
  ALTER COLUMN "number" SET NOT NULL;
CREATE UNIQUE INDEX "review_reports_number_key" ON "review_reports"("number");

-- Admin members (A14)
CREATE TABLE "admin_members" (
    "user_id" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL,
    "status" "AdminMemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "invited_by_id" TEXT,
    "disabled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_members_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "admin_members_disabled_consistent" CHECK ((status = 'DISABLED') = (disabled_at IS NOT NULL))
);
CREATE INDEX "admin_members_role_status_idx" ON "admin_members"("role", "status");
ALTER TABLE "admin_members" ADD CONSTRAINT "admin_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "admin_members" ("user_id", "role", "status", "updated_at")
SELECT id, 'SUPER_ADMIN', 'ACTIVE', CURRENT_TIMESTAMP FROM "users" WHERE role = 'ADMIN' AND deleted_at IS NULL;

-- The last active super admin can be neither demoted, disabled nor removed. The advisory lock serialises
-- concurrent changes, so two admins demoting each other cannot both succeed.
CREATE FUNCTION admin_members_keep_super_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('admin_members_super_admin'));
  IF EXISTS (SELECT 1 FROM admin_members WHERE role = 'SUPER_ADMIN' AND status = 'ACTIVE') THEN
    RETURN NULL;
  END IF;
  -- An empty table (fresh database, test teardown of the only rows) has nobody to protect.
  IF NOT EXISTS (SELECT 1 FROM admin_members) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'at least one active super admin is required' USING ERRCODE = 'check_violation', CONSTRAINT = 'admin_members_last_super_admin';
END $$;
CREATE TRIGGER admin_members_keep_super_admin
  AFTER UPDATE OR DELETE ON "admin_members"
  FOR EACH ROW EXECUTE FUNCTION admin_members_keep_super_admin();

-- Admin invites (A14): one open invitation per e-mail.
CREATE TABLE "admin_invites" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "invited_by_id" TEXT NOT NULL,
    "accepted_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_invites_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admin_invites_closed_once" CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX "admin_invites_token_hash_key" ON "admin_invites"("token_hash");
CREATE INDEX "admin_invites_email_idx" ON "admin_invites"("email");
CREATE UNIQUE INDEX "admin_invites_one_open" ON "admin_invites" (lower(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- Message reports (A28): one open report per reporter and thread.
CREATE TABLE "message_reports" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "thread_id" TEXT NOT NULL,
    "message_id" TEXT,
    "reporter_id" TEXT NOT NULL,
    "reporter_side" "ReportSide" NOT NULL,
    "reason" "MessageReportReason" NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "status" "MessageReportStatus" NOT NULL DEFAULT 'OPEN',
    "decided_at" TIMESTAMP(3),
    "decided_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "message_reports_note_length" CHECK (char_length(note) <= 1000),
    CONSTRAINT "message_reports_decided_consistent" CHECK ((status = 'OPEN') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX "message_reports_number_key" ON "message_reports"("number");
CREATE INDEX "message_reports_status_created_at_idx" ON "message_reports"("status", "created_at");
CREATE INDEX "message_reports_thread_id_idx" ON "message_reports"("thread_id");
CREATE UNIQUE INDEX "message_reports_one_open" ON "message_reports" (thread_id, reporter_id) WHERE status = 'OPEN';
ALTER TABLE "message_reports" ADD CONSTRAINT "message_reports_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "inquiry_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_reports" ADD CONSTRAINT "message_reports_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "message_reports" ADD CONSTRAINT "message_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
