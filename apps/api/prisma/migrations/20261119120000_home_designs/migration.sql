-- P3-7 S1/S2 (docs/tasks/mobile/P3-7-home-wide-design.md Rev 4). Additive: one table and one nullable column, no backfill (existing designs stay
-- standalone), no data rewrite.
-- home_designs: a named set of per-room designs of one home. A set is ONE quota unit with or without members (EntitlementsService counts live standalone
-- designs plus live sets of live homes). It holds only its name; scenes and versions stay on the member designs.
-- designs.home_design_id: the set a design is a member of. The composite foreign key (home_design_id, home_id) -> home_designs(id, home_id) makes a member
-- belong to a room of the set's own home (MATCH SIMPLE: a standalone design, or one without a home, is not checked). ON DELETE NO ACTION on purpose: a
-- composite SET NULL would also null designs.home_id; sets are only soft-deleted, and a hard delete (home or account cascade) removes the designs in the same statement.
-- Hand-written backstops, like the home_connections ones: one LIVE member per (set, room), and a partial index for the per-home live-set reads.
-- Reviewed rollback: prisma/rollbacks/20261119120000_home_designs.sql.
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "home_designs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "home_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "home_designs_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "designs" ADD COLUMN     "home_design_id" TEXT;

-- CreateIndex
CREATE INDEX "home_designs_user_id_idx" ON "home_designs"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "home_designs_id_home_id_key" ON "home_designs"("id", "home_id");

-- Hand-written: live sets of a home.
CREATE INDEX "home_designs_home_id_live_idx" ON "home_designs"("home_id") WHERE "deleted_at" IS NULL;

-- Hand-written: at most one live member per (set, room).
CREATE UNIQUE INDEX "designs_home_design_id_room_id_live_key" ON "designs"("home_design_id", "room_id") WHERE "deleted_at" IS NULL AND "home_design_id" IS NOT NULL;

-- AddForeignKey
ALTER TABLE "designs" ADD CONSTRAINT "designs_home_design_id_home_id_fkey" FOREIGN KEY ("home_design_id", "home_id") REFERENCES "home_designs"("id", "home_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_designs" ADD CONSTRAINT "home_designs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_designs" ADD CONSTRAINT "home_designs_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "homes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
