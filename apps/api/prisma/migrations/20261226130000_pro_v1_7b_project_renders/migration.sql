-- PRO-V1-7b (docs/tasks/pro/PRO-V1-7b-batch-render.md): renders of saved cameras, kept in a client project. Expand only: one new table;
-- no existing table or column changes, so the previous API image keeps working.
-- Rollback: prisma/rollbacks/20261226130000_pro_v1_7b_project_renders.sql.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
-- CreateTable
CREATE TABLE "project_renders" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "design_id" TEXT NOT NULL,
    "design_name" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "image_key" TEXT NOT NULL,
    "thumb_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_renders_pkey" PRIMARY KEY ("id"),
    -- The limits of the upload form, held by the database too. A design has at most 20 saved cameras.
    CONSTRAINT "project_renders_name_check" CHECK (char_length("name") BETWEEN 1 AND 60),
    CONSTRAINT "project_renders_position_check" CHECK ("position" BETWEEN 0 AND 19),
    CONSTRAINT "project_renders_size_check" CHECK ("width" > 0 AND "height" > 0 AND "bytes" > 0)
);

-- CreateIndex
CREATE INDEX "project_renders_project_id_created_at_idx" ON "project_renders"("project_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "project_renders_project_id_batch_id_position_key" ON "project_renders"("project_id", "batch_id", "position");

-- AddForeignKey
ALTER TABLE "project_renders" ADD CONSTRAINT "project_renders_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
