-- S7-03 (Işık-3): Client WebGPU lightmap bakes (`design_bakes`) and plan storage limits on `plan_definitions`.
-- Spec: docs/tasks/S7-03-client-bake.md
--
-- INVERSE (run in one transaction if rolling back):
--| DROP TABLE "design_bakes";
--| ALTER TABLE "plan_definitions" DROP COLUMN "bake_max_per_design", DROP COLUMN "bake_max_resolution";
--| DELETE FROM _prisma_migrations WHERE migration_name = '20261208160000_design_bakes';

SET LOCAL lock_timeout = '10s';

-- AlterTable: plan storage limits (defaults match user_free: 1024px, 2 bakes/design)
ALTER TABLE "plan_definitions"
  ADD COLUMN "bake_max_resolution" INTEGER NOT NULL DEFAULT 1024,
  ADD COLUMN "bake_max_per_design" INTEGER NOT NULL DEFAULT 2;

-- Backfill existing production premium plans (plans.ts runs create-only in production)
UPDATE "plan_definitions"
   SET "bake_max_resolution" = 2048,
       "bake_max_per_design" = 5
 WHERE "code" IN ('user_premium_monthly', 'user_premium_annual');

-- CreateTable
CREATE TABLE "design_bakes" (
    "id" TEXT NOT NULL,
    "design_id" TEXT NOT NULL,
    "design_version" INTEGER NOT NULL,
    "scene_signature" TEXT NOT NULL,
    "resolution" INTEGER NOT NULL,
    "item_resolution" INTEGER NOT NULL,
    "manifest" JSONB NOT NULL,
    "day_shell_key" TEXT NOT NULL,
    "day_shell_url" TEXT NOT NULL,
    "day_items_key" TEXT,
    "day_items_url" TEXT,
    "night_shell_key" TEXT NOT NULL,
    "night_shell_url" TEXT NOT NULL,
    "night_items_key" TEXT,
    "night_items_url" TEXT,
    "total_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "design_bakes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "design_bakes_resolution_check" CHECK ("resolution" IN (256, 512, 1024, 2048)),
    CONSTRAINT "design_bakes_item_resolution_check" CHECK ("item_resolution" IN (0, 256, 512, 1024))
);

-- CreateIndex
CREATE UNIQUE INDEX "design_bakes_design_id_scene_signature_key" ON "design_bakes"("design_id", "scene_signature");
CREATE INDEX "design_bakes_design_id_created_at_idx" ON "design_bakes"("design_id", "created_at");

-- AddForeignKey
ALTER TABLE "design_bakes" ADD CONSTRAINT "design_bakes_design_id_fkey" FOREIGN KEY ("design_id") REFERENCES "designs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
