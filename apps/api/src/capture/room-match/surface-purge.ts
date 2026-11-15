import type { Prisma } from '../../generated/prisma/client';

/**
 * M9-4 P3 (review S2): the lane data (item sizes, carrier ids, carrier-local offsets) is copied out of `rooms.detection_summary` into the
 * `surface` array of every SIZE run's proposal, and the editor's per-item answers live under `s-<itemId>` keys of `room_match_design_state.entries`.
 * Whoever nulls the summary column for a whole account (ROOM_DETECTOR removal, the account-deletion soft delete, the DETECTOR withdrawal) calls this in the SAME transaction (`roomId`: the operator's one-room purge);
 * the rest of the proposal (object and opening rows, detector boxes: owner decision L7) and the object-keyed answers stay. Raw SQL: the matcher
 * tables are written by the worker role and read through Prisma only as plain rows, and no `updated_at` of a row the user did not touch moves.
 * A run that is RUNNING at that moment may still write a `surface` it read before the purge; its next supersede or the hard delete clears it.
 */
export async function purgeSurfaceData(tx: Prisma.TransactionClient, userId: string, roomId?: string): Promise<void> {
  if (roomId) {
    await tx.$executeRaw`UPDATE room_match_runs SET proposal = proposal - 'surface' WHERE user_id = ${userId} AND room_id = ${roomId} AND proposal -> 'surface' IS NOT NULL`;
    await tx.$executeRaw`
      UPDATE room_match_design_state s
      SET entries = COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(s.entries) e WHERE e.key NOT LIKE 's-%'), '{}'::jsonb)
      WHERE s.user_id = ${userId} AND s.room_id = ${roomId}
        AND EXISTS (SELECT 1 FROM jsonb_object_keys(s.entries) k WHERE k LIKE 's-%')`;
    return;
  }
  await tx.$executeRaw`UPDATE room_match_runs SET proposal = proposal - 'surface' WHERE user_id = ${userId} AND proposal -> 'surface' IS NOT NULL`;
  await tx.$executeRaw`
    UPDATE room_match_design_state s
    SET entries = COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(s.entries) e WHERE e.key NOT LIKE 's-%'), '{}'::jsonb)
    WHERE s.user_id = ${userId}
      AND EXISTS (SELECT 1 FROM jsonb_object_keys(s.entries) k WHERE k LIKE 's-%')`;
}

/**
 * M9-4 P3 (review S1/N4), the retention sweep's catch-all: for every room that is deleted, or whose owner is deleted or no longer holds ROOM_DETECTOR (a flag
 * removed outside the admin route, a best-effort `dropRoomRuns` that failed), null `rooms.detection_summary`, strip `surface` from its runs' proposals and
 * the `s-` answers from its design states. One statement per table, idempotent, no `updated_at` moves. There is deliberately NO age limit (owner decision:
 * no N-day expiry for the summary, unlike the crops' CROP_RETENTION_DAYS). A consent that was withdrawn is handled by `purgeSurfaceData` in the withdrawal's own transaction.
 */
export async function sweepSurfaceData(db: Prisma.TransactionClient): Promise<{ summaries: number; runs: number; states: number }> {
  const summaries = await db.$executeRaw`
    UPDATE rooms r SET detection_summary = NULL
    WHERE r.detection_summary IS NOT NULL
      AND (r.deleted_at IS NOT NULL OR EXISTS (SELECT 1 FROM users u WHERE u.id = r.user_id AND (u.deleted_at IS NOT NULL OR NOT ('ROOM_DETECTOR' = ANY(u.features)))))`;
  const runs = await db.$executeRaw`
    UPDATE room_match_runs m SET proposal = proposal - 'surface'
    WHERE proposal -> 'surface' IS NOT NULL
      AND EXISTS (SELECT 1 FROM rooms r JOIN users u ON u.id = r.user_id
                  WHERE r.id = m.room_id AND (r.deleted_at IS NOT NULL OR u.deleted_at IS NOT NULL OR NOT ('ROOM_DETECTOR' = ANY(u.features))))`;
  const states = await db.$executeRaw`
    UPDATE room_match_design_state s
    SET entries = COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(s.entries) e WHERE e.key NOT LIKE 's-%'), '{}'::jsonb)
    WHERE EXISTS (SELECT 1 FROM jsonb_object_keys(s.entries) k WHERE k LIKE 's-%')
      AND EXISTS (SELECT 1 FROM rooms r JOIN users u ON u.id = r.user_id
                  WHERE r.id = s.room_id AND (r.deleted_at IS NOT NULL OR u.deleted_at IS NOT NULL OR NOT ('ROOM_DETECTOR' = ANY(u.features))))`;
  return { summaries, runs, states };
}

/** The summaries of an account (or one room) and then their copies (`purgeSurfaceData`): the DETECTOR withdrawal (review S4) and the operator's `purge-user`. */
export async function purgeDetectionSummaries(tx: Prisma.TransactionClient, userId: string, roomId?: string): Promise<void> {
  if (roomId) await tx.$executeRaw`UPDATE rooms SET detection_summary = NULL WHERE user_id = ${userId} AND id = ${roomId} AND detection_summary IS NOT NULL`;
  else await tx.$executeRaw`UPDATE rooms SET detection_summary = NULL WHERE user_id = ${userId} AND detection_summary IS NOT NULL`;
  await purgeSurfaceData(tx, userId, roomId);
}

/**
 * Audit 2026-11-15 (LOW): `dropRoomRuns` is best effort (it never fails a room delete), so a failure left the runs and review state of a deleted room behind. The retention
 * sweep deletes them: run rows and design-state rows of every room that is soft-deleted (the foreign-key cascade only fires on a hard delete). Idempotent; READY proposals of a
 * deleted room are never shown, so there is nothing to keep.
 */
export async function sweepDeletedRoomMatchData(db: Prisma.TransactionClient): Promise<{ runs: number; states: number }> {
  const states = await db.$executeRaw`DELETE FROM room_match_design_state s WHERE EXISTS (SELECT 1 FROM rooms r WHERE r.id = s.room_id AND r.deleted_at IS NOT NULL)`;
  const runs = await db.$executeRaw`DELETE FROM room_match_runs m WHERE EXISTS (SELECT 1 FROM rooms r WHERE r.id = m.room_id AND r.deleted_at IS NOT NULL)`;
  return { runs, states };
}
