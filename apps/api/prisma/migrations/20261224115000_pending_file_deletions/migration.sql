-- Pending file deletions (docs/tasks/pro/PRO-PENDING-FILE-DELETIONS.md): the files of deleted projects, photos and presentations that
-- still have to go; the daily job deletes them. Expand only: one enum and one new table, so the previous API image keeps working.
-- Rollback: prisma/rollbacks/20261224115000_pending_file_deletions.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateEnum
CREATE TYPE "FileBucket" AS ENUM ('PUBLIC', 'PRIVATE');

-- CreateTable
CREATE TABLE "pending_file_deletions" (
    "bucket" "FileBucket" NOT NULL,
    "target" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_file_deletions_pkey" PRIMARY KEY ("bucket","target")
);

-- CreateIndex
CREATE INDEX "pending_file_deletions_created_at_idx" ON "pending_file_deletions"("created_at");

-- The general shape only: two or more path segments, none empty, no leading slash, no `..`, no control character, one slash at the end
-- allowed. Which files may go is the allow-list of the code.
ALTER TABLE "pending_file_deletions" ADD CONSTRAINT "pending_file_deletions_target_check" CHECK (
  char_length("target") <= 512
  AND "target" ~ '^[^/]+(/[^/]+)+/?$'
  AND "target" !~ '[\u0001-\u001f\u007f-\u009f]'
  AND strpos("target", '..') = 0
);
