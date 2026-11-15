-- M9-4 P1c (docs/tasks/mobile/M9-4-P1c-editor-spec.md 2.2). Additive: one new table, nothing else is touched. It stays empty until
-- ROOM_MATCH_ENABLED is on and an editor reviews or claims a proposal. Reviewed rollback: prisma/rollbacks/20261114140000_room_match_design_state.sql.
-- No grant is made: the matcher's database role has no access to this table (infra/matcher-db-role.sql names its tables explicitly).
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "room_match_design_state" (
    "design_id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "applied" JSONB,
    "entries" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_match_design_state_pkey" PRIMARY KEY ("design_id"),
    CONSTRAINT "room_match_design_state_entries_check" CHECK (jsonb_typeof("entries") = 'object' AND octet_length("entries"::text) <= 65536),
    CONSTRAINT "room_match_design_state_applied_check" CHECK ("applied" IS NULL OR jsonb_typeof("applied") = 'object')
);

-- CreateIndex
CREATE INDEX "room_match_design_state_room_id_idx" ON "room_match_design_state"("room_id");

-- AddForeignKey
ALTER TABLE "room_match_design_state" ADD CONSTRAINT "room_match_design_state_design_id_fkey" FOREIGN KEY ("design_id") REFERENCES "designs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_match_design_state" ADD CONSTRAINT "room_match_design_state_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_match_design_state" ADD CONSTRAINT "room_match_design_state_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "room_match_design_state_user_id_idx" ON "room_match_design_state"("user_id");
