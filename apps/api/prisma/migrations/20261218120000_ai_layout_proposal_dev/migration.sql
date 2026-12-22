-- S4.5 Phase B (dev only, flag AI_DESIGN_ALTERNATIVES_DEV): the materialized layout proposal. Additive only: one new table, no change to an existing one.
SET LOCAL lock_timeout = '10s';
-- CreateTable
CREATE TABLE "ai_layout_proposals" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "design_id" TEXT NOT NULL,
    "base_version" INTEGER NOT NULL,
    "baseline_scene_digest" TEXT NOT NULL,
    "baseline_scene" JSONB NOT NULL,
    "preset" TEXT NOT NULL,
    "constraints_json" JSONB NOT NULL,
    "constraints_digest" TEXT NOT NULL,
    "profile_ref" JSONB,
    "knowledge_json" JSONB NOT NULL,
    "candidates_json" JSONB NOT NULL,
    "reference_json" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "accepted_candidate_id" TEXT,
    "accepted_version" INTEGER,
    "accepted_scene_digest" TEXT,
    "undone_version" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMP(3),

    CONSTRAINT "ai_layout_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_layout_proposals_user_id_design_id_created_at_idx" ON "ai_layout_proposals"("user_id", "design_id", "created_at");

-- AddForeignKey
ALTER TABLE "ai_layout_proposals" ADD CONSTRAINT "ai_layout_proposals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

