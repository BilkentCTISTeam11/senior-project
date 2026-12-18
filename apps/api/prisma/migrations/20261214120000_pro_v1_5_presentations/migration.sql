-- PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): published client presentations of a project and the client's
-- per-item answers. Expand only: one enum and two new tables; no existing table or column changes, so the previous API image
-- keeps working. Rollback: prisma/rollbacks/20261214120000_pro_v1_5_presentations.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateEnum
CREATE TYPE "PresentationResponseKind" AS ENUM ('APPROVED', 'CHANGES_REQUESTED', 'COMMENT');

-- CreateTable
CREATE TABLE "project_presentations" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "home_design_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "note" TEXT,
    "snapshot" JSONB NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_response_at" TIMESTAMP(3),
    "designer_seen_at" TIMESTAMP(3),
    "notified_at" TIMESTAMP(3),

    CONSTRAINT "project_presentations_pkey" PRIMARY KEY ("id"),
    -- The DTO limits, held by the database too.
    CONSTRAINT "project_presentations_version_check" CHECK ("version" >= 1),
    CONSTRAINT "project_presentations_title_check" CHECK (char_length("title") BETWEEN 1 AND 120),
    CONSTRAINT "project_presentations_note_check" CHECK (char_length("note") <= 2000)
);

-- CreateTable
CREATE TABLE "presentation_responses" (
    "id" TEXT NOT NULL,
    "presentation_id" TEXT NOT NULL,
    "share_id" TEXT,
    "item_key" TEXT NOT NULL,
    "kind" "PresentationResponseKind" NOT NULL,
    "body" TEXT,
    "author_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "presentation_responses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "presentation_responses_item_key_check" CHECK (char_length("item_key") BETWEEN 1 AND 64),
    CONSTRAINT "presentation_responses_body_check" CHECK (char_length("body") <= 1000),
    CONSTRAINT "presentation_responses_author_name_check" CHECK (char_length("author_name") <= 80),
    -- A comment always has text.
    CONSTRAINT "presentation_responses_comment_body_check" CHECK ("kind" <> 'COMMENT' OR char_length("body") >= 1)
);

-- CreateIndex
CREATE UNIQUE INDEX "project_presentations_project_id_version_key" ON "project_presentations"("project_id", "version");

-- CreateIndex
CREATE INDEX "project_presentations_created_by_id_idx" ON "project_presentations"("created_by_id");

-- CreateIndex
CREATE INDEX "presentation_responses_presentation_id_item_key_created_at_idx" ON "presentation_responses"("presentation_id", "item_key", "created_at");

-- CreateIndex
CREATE INDEX "presentation_responses_share_id_idx" ON "presentation_responses"("share_id");

-- AddForeignKey
ALTER TABLE "project_presentations" ADD CONSTRAINT "project_presentations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_presentations" ADD CONSTRAINT "project_presentations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "presentation_responses" ADD CONSTRAINT "presentation_responses_presentation_id_fkey" FOREIGN KEY ("presentation_id") REFERENCES "project_presentations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "presentation_responses" ADD CONSTRAINT "presentation_responses_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "project_shares"("id") ON DELETE SET NULL ON UPDATE CASCADE;
