import type { RoomMatchErrorCode, RoomMatchPass, RoomMatchStatus } from '@keyif/jobs';

/** What `pg.Pool` offers; the matcher's SQL is plain and parameterised (never string-built from room data). */
export interface MatchDb {
  query<R = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

export interface RunRow {
  id: string;
  room_id: string;
  user_id: string;
  pass: RoomMatchPass;
  status: RoomMatchStatus;
  doc_hash: string;
  crop_hash: string;
  matcher_version: string;
  attempts: number;
  created_at: Date;
}
const RUN_COLUMNS = 'id, room_id, user_id, pass, status, doc_hash, crop_hash, matcher_version, attempts, created_at';

export async function getRun(db: MatchDb, runId: string): Promise<RunRow | undefined> {
  return (await db.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM room_match_runs WHERE id = $1`, [runId])).rows[0];
}

export interface RoomRow {
  user_id: string | null;
  source: string;
  deleted_at: Date | null;
  doc_hash: string;
  document: unknown;
}
export async function getRoom(db: MatchDb, roomId: string): Promise<RoomRow | undefined> {
  return (await db.query<RoomRow>(
    `SELECT user_id, source, deleted_at, md5(document::text) AS doc_hash, document FROM rooms WHERE id = $1`, [roomId],
  )).rows[0];
}

/**
 * M9-4 P3: the capture's detection summary (`rooms.detection_summary`), the raw jsonb or null. A separate query on purpose, not a column of `getRoom`:
 * `getRoom` serves every run, and a missing column grant (infra/matcher-db-role.sql not re-applied yet) must cost the lane proposals only. The caller
 * degrades on SQLSTATE 42501/42703/42P01 and lets any other error retry the job.
 */
export async function getDetectionSummary(db: MatchDb, roomId: string): Promise<unknown> {
  const row = (await db.query<{ detection_summary: unknown }>(`SELECT detection_summary FROM rooms WHERE id = $1`, [roomId])).rows[0];
  return row?.detection_summary ?? null;
}

/**
 * M9-4 P1d-2: the owner's APPROVED threshold tables (`room_match_threshold_configs`), newest decision first, by column (the role's grant names exactly these).
 * A separate query on purpose: a missing grant or table (the deploy-order slip) must cost the AUTO tier only, never a run (the caller degrades on 42501/42P01).
 */
export interface ApprovedConfigRow { id: string; matcher_version: string; params: unknown }
export async function listApprovedConfigs(db: MatchDb): Promise<ApprovedConfigRow[]> {
  return (await db.query<ApprovedConfigRow>(
    `SELECT id, matcher_version, params FROM room_match_threshold_configs WHERE status = 'APPROVED' ORDER BY decided_at DESC NULLS LAST, id DESC LIMIT 20`,
  )).rows;
}

export interface CropRow {
  object_ref: string;
  kind: string;
  index: number;
  storage_key: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  azimuth_bin: number;
  meta: unknown;
}
/**
 * Metadata only; the bytes are read through the crop reader, one object at a time. MATCH crops only: GEN photos exist for 3D generation
 * under their own consent (OBJECT_PHOTOS_GEN), which matching does not hold (spec §6).
 */
export async function listCrops(db: MatchDb, roomId: string): Promise<CropRow[]> {
  return (await db.query<CropRow>(
    `SELECT object_ref, kind, index, storage_key, sha256, bytes, width, height, azimuth_bin, meta
     FROM room_object_crops WHERE room_id = $1 AND kind = 'MATCH' ORDER BY object_ref, kind, index`, [roomId],
  )).rows;
}

/**
 * The run for a room's current document (and crop set), created if the producer never wrote it: the delayed PHOTO fallback has no run row,
 * because the crop set was not known at Save. `ON CONFLICT DO NOTHING` plus the re-read makes it idempotent. The id is a v4 UUID here;
 * the API's rows use v7, and nothing orders by id alone.
 */
export async function ensureRun(
  db: MatchDb,
  key: { id: string; roomId: string; userId: string; pass: RoomMatchPass; docHash: string; cropHash: string; version: string },
): Promise<RunRow> {
  await db.query(
    `INSERT INTO room_match_runs (id, room_id, user_id, pass, doc_hash, crop_hash, matcher_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (room_id, pass, doc_hash, crop_hash, matcher_version) DO NOTHING`,
    [key.id, key.roomId, key.userId, key.pass, key.docHash, key.cropHash, key.version],
  );
  const row = (await db.query<RunRow>(
    `SELECT ${RUN_COLUMNS} FROM room_match_runs
     WHERE room_id = $1 AND pass = $2 AND doc_hash = $3 AND crop_hash = $4 AND matcher_version = $5`,
    [key.roomId, key.pass, key.docHash, key.cropHash, key.version],
  )).rows[0];
  if (!row) throw new Error('room_match_runs: the run row vanished after the insert');
  return row;
}

/** The run of an exact input, if it exists. */
export async function findRun(
  db: MatchDb,
  key: { roomId: string; pass: RoomMatchPass; docHash: string; cropHash: string; version: string },
): Promise<RunRow | undefined> {
  return (await db.query<RunRow>(
    `SELECT ${RUN_COLUMNS} FROM room_match_runs
     WHERE room_id = $1 AND pass = $2 AND doc_hash = $3 AND crop_hash = $4 AND matcher_version = $5`,
    [key.roomId, key.pass, key.docHash, key.cropHash, key.version],
  )).rows[0];
}

/** QUEUED (or RUNNING after a crash or a retry) becomes RUNNING. False: the run is final or gone; there is nothing to do. */
export async function claimRun(db: MatchDb, runId: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE room_match_runs SET status = 'RUNNING', updated_at = now() WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')`, [runId],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Ends a run that is still RUNNING with a proposal (READY or PARTIAL). False: it was superseded meanwhile, the result is dropped. */
export async function finishWithProposal(
  db: MatchDb,
  runId: string,
  done: { status: 'READY' | 'PARTIAL'; proposal: unknown; counts: unknown; params: unknown; catalogueVersion: string | null },
): Promise<boolean> {
  const r = await db.query(
    `UPDATE room_match_runs
     SET status = $2, proposal = $3::jsonb, counts = $4::jsonb, params = $5::jsonb, catalogue_version = $6, error_code = NULL,
         finished_at = now(), updated_at = now()
     WHERE id = $1 AND status = 'RUNNING'`,
    [runId, done.status, JSON.stringify(done.proposal), JSON.stringify(done.counts ?? null), JSON.stringify(done.params ?? null), done.catalogueVersion],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Ends a run that is QUEUED or RUNNING as FAILED with a code (never free text). */
export async function failRun(db: MatchDb, runId: string, code: RoomMatchErrorCode): Promise<boolean> {
  const r = await db.query(
    `UPDATE room_match_runs SET status = 'FAILED', error_code = $2, finished_at = now(), updated_at = now()
     WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')`, [runId, code],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * The input moved on (another document or crop set): this run is final and a newer run owns the room. Audit 2026-11-15 S1: the matcher role cannot SELECT
 * `finished_at` (infra/matcher-db-role.sql grants UPDATE only), so the statement must never READ it (`coalesce(finished_at, ...)` was a 42501 under the real
 * role). A QUEUED or RUNNING run has no finish time worth keeping.
 */
export async function supersedeRun(db: MatchDb, runId: string): Promise<void> {
  await db.query(
    `UPDATE room_match_runs SET status = 'SUPERSEDED', finished_at = now(), updated_at = now()
     WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')`, [runId],
  );
}

/**
 * A gate function that is missing or not granted (the deploy-order slip, SQLSTATE 42883 / 42501) THROWS like any database error: the job is retried and ends
 * RETRIES_EXHAUSTED (a code a later enqueue opens again), the sweeps log a failed tick, and the start-up probe (`gateFunctionsMissing`) says why. Answering "no"
 * instead would supersede runs for good because of a configuration slip. Either way nothing is computed without the gate (fail closed).
 */
async function gate(db: MatchDb, fn: 'matcher_room_allowed' | 'matcher_photo_allowed', userId: string): Promise<boolean> {
  const r = await db.query<{ ok: boolean | null }>(`SELECT ${fn}($1) AS ok`, [userId]);
  return r.rows[0]?.ok === true;
}
/**
 * S4: may the matcher work on this account's rooms? The account is an active customer with ROOM_DETECTOR (`matcher_room_allowed`, a SECURITY DEFINER function of the API
 * migration 20261114170000: the matcher role reads no `users` row, so the one yes/no is all it can ask). Re-asked before every run is opened or worked on.
 */
export const roomAllowed = (db: MatchDb, userId: string): Promise<boolean> => gate(db, 'matcher_room_allowed', userId);
/** S4: the same plus a live DETECTOR and OBJECT_PHOTOS consent (`matcher_photo_allowed`): the account's photos may be looked at. A withdrawal whose crop purge is still pending is a NO. */
export const photoAllowed = (db: MatchDb, userId: string): Promise<boolean> => gate(db, 'matcher_photo_allowed', userId);

/** A newer READY or PARTIAL run replaces the older ones of the room (§3.2); a run never supersedes one created after it. */
export async function supersedeOlder(db: MatchDb, roomId: string, runId: string): Promise<number> {
  const r = await db.query(
    `UPDATE room_match_runs o SET status = 'SUPERSEDED', updated_at = now()
     FROM room_match_runs n
     WHERE n.id = $2 AND o.room_id = $1 AND o.id <> n.id AND o.status IN ('READY', 'PARTIAL') AND o.created_at < n.created_at`,
    [roomId, runId],
  );
  return r.rowCount ?? 0;
}

export interface StuckRun extends RunRow { updated_at: Date }
export async function stuckRuns(db: MatchDb, version: string, olderThanMs: number, limit = 50): Promise<StuckRun[]> {
  return (await db.query<StuckRun>(
    `SELECT ${RUN_COLUMNS}, updated_at FROM room_match_runs
     WHERE status IN ('QUEUED', 'RUNNING') AND matcher_version = $1 AND updated_at < now() - ($2::bigint * interval '1 millisecond')
     ORDER BY updated_at LIMIT $3`,
    [version, olderThanMs, limit],
  )).rows;
}

/** Opens a stuck run again for the sweep. False: it moved on meanwhile. */
export async function reopenRun(db: MatchDb, runId: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE room_match_runs SET status = 'QUEUED', attempts = attempts + 1, updated_at = now()
     WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')`, [runId],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * (room, pass) pairs that have runs of an OLDER matcher version and none of this one: the rooms a MATCHER_VERSION bump left behind (spec 3.2).
 * Only rooms that already have runs qualify, so the API's gate (ROOM_DETECTOR, consent) that created those runs still applies; a deleted room
 * and a PHOTO pass whose crops are gone (a withdrawal purges them) are left out, so no pair can be selected forever without a run being made.
 */
export async function roomsNeedingRerun(db: MatchDb, version: string, limit: number): Promise<Array<{ room_id: string; pass: RoomMatchPass }>> {
  return (await db.query<{ room_id: string; pass: RoomMatchPass }>(
    `SELECT DISTINCT r.room_id, r.pass
     FROM room_match_runs r
     JOIN rooms rm ON rm.id = r.room_id AND rm.deleted_at IS NULL AND rm.source = 'CAPTURE' AND rm.user_id IS NOT NULL
     WHERE r.matcher_version <> $1 -- also a NEWER version's runs count as 'other': harmless (created_at order keeps the newer proposal), only wasted work during a rollback
       AND NOT EXISTS (SELECT 1 FROM room_match_runs n WHERE n.room_id = r.room_id AND n.pass = r.pass AND n.matcher_version = $1)
       AND (r.pass = 'SIZE' OR EXISTS (SELECT 1 FROM room_object_crops c WHERE c.room_id = r.room_id AND c.kind = 'MATCH'))
       -- S4: only accounts the matcher may work on now (a flag removed or a consent withdrawn since the old run) - in SQL, so such a pair can never starve the LIMIT
       AND CASE WHEN r.pass = 'PHOTO' THEN matcher_photo_allowed(rm.user_id) ELSE matcher_room_allowed(rm.user_id) END
     ORDER BY r.room_id, r.pass LIMIT $2`,
    [version, limit],
  )).rows;
}

/**
 * S5: live CAPTURE rooms of flagged accounts that have no SIZE run of this version for their current document (a room saved before the flag or the matcher was on,
 * or a document the API never enqueued). Oldest-room-first and bounded by `limit`; the caller opens the run and queues it. The cheap predicates come first, then the
 * gate function, so the md5 of a document and the function call are paid only by rooms that still qualify.
 */
export async function roomsWithoutRun(db: MatchDb, version: string, limit: number): Promise<Array<{ room_id: string }>> {
  return (await db.query<{ room_id: string }>(
    `SELECT rm.id AS room_id FROM rooms rm
     WHERE rm.deleted_at IS NULL AND rm.source = 'CAPTURE' AND rm.user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM room_match_runs n WHERE n.room_id = rm.id AND n.pass = 'SIZE' AND n.matcher_version = $1 AND n.doc_hash = md5(rm.document::text))
       AND matcher_room_allowed(rm.user_id)
     ORDER BY rm.id LIMIT $2`,
    [version, limit],
  )).rows;
}
