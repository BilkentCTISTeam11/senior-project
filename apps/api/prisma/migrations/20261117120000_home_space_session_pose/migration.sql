-- P3-5 5b S2 (docs/tasks/mobile/P3-5-resume-later.md Rev 2 D1, owner approved 2026-11-15). Additive: one nullable jsonb column on
-- home_spaces, no default, no backfill, no index (at most 200 spaces per home are filtered in memory).
-- session_pose: {key, x, z, rotationY}: the scan session's UUID and the pose of the space origin in that session's own frame
-- (metres, radians), written by the capture layout for unplaced capture-managed spaces of a resumed session, null once placed.
-- Reviewed rollback: prisma/rollbacks/20261117120000_home_space_session_pose.sql.
SET LOCAL lock_timeout = '10s';

-- AlterTable
ALTER TABLE "home_spaces" ADD COLUMN "session_pose" JSONB;
