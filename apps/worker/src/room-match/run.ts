import {
  type ApprovedThresholds,
  embedderKey,
  MATCHER_EMBEDDING,
  MATCHER_VERSION,
  resolveThresholds,
  ROOM_MATCH_ERROR_CODES,
  roomMatchCropSetHash,
  ROOM_MATCH_NO_CROPS,
  type RoomMatchJob,
  type RoomMatchPass,
} from '@keyif/jobs';
import { DetectionSummarySchema, RoomDocumentSchema } from '@keyif/scene-schema';
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { claimRun, ensureRun, failRun, findRun, finishWithProposal, getDetectionSummary, getRoom, getRun, listApprovedConfigs, listCrops, photoAllowed, roomAllowed, supersedeOlder, supersedeRun, type CropRow, type MatchDb, type RunRow } from './db.js';
import { queueRunJob, type RunQueue } from './queue.js';
import { MATCH_LIMITS, type DetectionInput, type MatchContext, type RunMatch } from './engine.js';

/** The run record holds at most this many bytes of proposal (CHECK in migration 20261114120000, spec §3.3). */
export const PROPOSAL_MAX_BYTES = 262_144;
/**
 * The CHECK measures `octet_length(proposal::text)`, and jsonb's text form adds a space after every `:` and `,`, so it is longer than the compact JSON
 * measured here. A proposal over this conservative limit fails with PROPOSAL_TOO_LARGE instead of reaching the CHECK and being retried.
 */
export const PROPOSAL_JS_MAX_BYTES = 235_000;

export type JobOutcome =
  /** The run ended READY or PARTIAL. */
  | 'READY' | 'PARTIAL'
  /** Ended FAILED with a code (deterministic: not retried). */
  | 'FAILED'
  /** Nothing to do: unknown run, or it is already final (READY, PARTIAL, FAILED, SUPERSEDED): a duplicate or late job. */
  | 'SKIPPED'
  /** The room moved on (another document or crop set): this run is SUPERSEDED. */
  | 'SUPERSEDED'
  /** The run was superseded while the engine worked: its result was dropped. */
  | 'DROPPED';

export interface MatchDeps {
  db: MatchDb;
  runMatch: RunMatch;
  ctx: MatchContext;
  log: Pick<Logger, 'info' | 'warn'>;
  version?: string;
  /**
   * The room-match queue. With it, the follow-up run of a superseded one gets its job at once (audit 2026-11-15, LOW: a QUEUED row without a job waited 15 to 25
   * minutes for the stuck sweep). Absent (tests): the row is left for the sweep as before.
   */
  queue?: RunQueue;
  /** ROOM_MATCH_SIZE_AUTO (owner decision 2026-11-15): entries that pass the size rule get tier AUTO. Off by default. */
  sizeAuto?: boolean;
  /** ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: with `sizeAuto`, the rank-2 margin is not required (see `MatchInput.sizeAutoAmbiguous`). */
  sizeAutoAmbiguous?: boolean;
  /** ROOM_MATCH_SIZE_AUTO_MODE=fits (with `sizeAuto`): every non-approximate suggestion that fits is AUTO; the far ones are marked `autoLoose` (see `MatchInput.sizeAutoFits`). */
  sizeAutoFits?: boolean;
}

/** `/matcher/` gate refusal: the account is no longer one the matcher may work on (flag removed, consent withdrawn, account gone): the run ends SUPERSEDED, nothing is computed. */
async function refused(db: MatchDb, run: RunRow): Promise<boolean> {
  return !(run.pass === 'PHOTO' ? await photoAllowed(db, run.user_id) : await roomAllowed(db, run.user_id));
}

/**
 * One job of the `room-match` queue (M9-4 §3.2, §3.3). Status: QUEUED -> RUNNING -> READY | PARTIAL | FAILED, or SUPERSEDED when the room's
 * document or crop set changed under it. Returning means the job is done (no retry): deterministic failures end the run FAILED with a code.
 * Throwing means infrastructure trouble (database, bucket): BullMQ retries it (3 attempts, backoff) and `markExhausted` ends the run.
 * The job id and payload are never trusted for identity: the run row and the room are re-read, and a hash mismatch supersedes the run.
 */
export async function processMatchJob(job: RoomMatchJob, deps: MatchDeps): Promise<JobOutcome> {
  const { db, log } = deps;
  const version = deps.version ?? MATCHER_VERSION;

  const run = job.runId ? await getRun(db, job.runId) : await openRunForCurrentRoom(db, job, version);
  if (!run || run.room_id !== job.roomId || run.pass !== job.pass) return 'SKIPPED';
  if (run.status !== 'QUEUED' && run.status !== 'RUNNING') return 'SKIPPED';
  if (run.matcher_version !== version) {
    // Written by another matcher version (a rolling deploy): the new version has its own run for this room.
    await supersedeRun(db, run.id);
    return 'SUPERSEDED';
  }
  if (!(await claimRun(db, run.id))) return 'SKIPPED';

  const room = await getRoom(db, run.room_id);
  if (!room || room.deleted_at || room.source !== 'CAPTURE' || room.user_id !== run.user_id) {
    await failRun(db, run.id, ROOM_MATCH_ERROR_CODES.ROOM_GONE);
    return 'FAILED';
  }
  // S4 (audit 2026-11-15): the API's consent and flag gate ran when the run was made; the worker asks again before it reads a crop. A withdrawal whose purge is still
  // pending (crops still stored) or a removed flag ends the run here, before any photo is listed or read.
  if (await refused(db, run)) {
    await supersedeRun(db, run.id);
    log.info({ runId: run.id, pass: run.pass }, 'match run dropped: the account is no longer allowed (flag or consent)');
    return 'SUPERSEDED';
  }
  const crops = run.pass === 'PHOTO' ? await listCrops(db, run.room_id) : [];
  if (room.doc_hash !== run.doc_hash || cropHashOf(run.pass, crops) !== run.crop_hash) {
    await supersedeRun(db, run.id);
    // The room has no run for what it holds now (a writer that queues nothing changed it: ensureWallIds, the generated-model purge): open the run for it
    // and queue its job at once (without a queue, a QUEUED row is left for the stuck sweep).
    const next = await openRunForCurrentRoom(db, { roomId: run.room_id, pass: run.pass }, version).catch(() => undefined);
    if (next && next.status === 'QUEUED' && deps.queue) await queueRunJob(deps.queue, next).catch(() => undefined);
    log.info({ runId: run.id, pass: run.pass }, 'match run superseded: the room changed');
    return 'SUPERSEDED';
  }
  const parsed = RoomDocumentSchema.safeParse(room.document);
  if (!parsed.success) {
    await failRun(db, run.id, ROOM_MATCH_ERROR_CODES.INVALID_INPUT);
    return 'FAILED';
  }

  const detection = await readDetection(db, run.room_id, log);
  // AUTO needs photo-basis entries, which only a PHOTO run has: a SIZE run neither reads the table nor records one
  const auto = run.pass === 'PHOTO' ? await readAutoThresholds(db, version, log) : undefined;
  const result = await deps.runMatch(
    {
      run: { id: run.id, roomId: run.room_id, userId: run.user_id, pass: run.pass, docHash: run.doc_hash, cropHash: run.crop_hash, matcherVersion: run.matcher_version },
      room: parsed.data,
      crops,
      limits: MATCH_LIMITS,
      ...(detection ? { detection } : {}),
      ...(auto ? { auto } : {}),
      ...(deps.sizeAuto ? { sizeAuto: true, ...(deps.sizeAutoAmbiguous ? { sizeAutoAmbiguous: true } : {}), ...(deps.sizeAutoFits ? { sizeAutoFits: true } : {}) } : {}),
    },
    deps.ctx,
  ).catch(async (e: unknown) => {
    // The per-job deadline (main.ts) aborted the run: a deterministic code, not three more attempts that end RETRIES_EXHAUSTED (a code a new Save would open again).
    if (deps.ctx.signal?.aborted) return { kind: 'failed' as const, errorCode: ROOM_MATCH_ERROR_CODES.DEADLINE };
    throw e;
  });

  if (result.kind === 'failed') {
    await failRun(db, run.id, result.errorCode);
    log.info({ runId: run.id, pass: run.pass, errorCode: result.errorCode }, 'match run failed');
    return 'FAILED';
  }
  if (result.proposal === undefined || result.proposal === null) {
    await failRun(db, run.id, ROOM_MATCH_ERROR_CODES.INVALID_INPUT); // the engine contract: a proposal object, always
    return 'FAILED';
  }
  // The crops are read once at the start; a purge or a new upload meanwhile must not leave a proposal made from photos that are gone.
  const after = await getRoom(db, run.room_id);
  const cropsAfter = run.pass === 'PHOTO' ? await listCrops(db, run.room_id) : [];
  if (!after || after.deleted_at || after.doc_hash !== run.doc_hash || cropHashOf(run.pass, cropsAfter) !== run.crop_hash || (run.pass === 'PHOTO' && (await refused(db, run)))) {
    await supersedeRun(db, run.id);
    return 'SUPERSEDED';
  }
  if (Buffer.byteLength(JSON.stringify(result.proposal)) > PROPOSAL_JS_MAX_BYTES) {
    await failRun(db, run.id, ROOM_MATCH_ERROR_CODES.PROPOSAL_TOO_LARGE);
    return 'FAILED';
  }
  const status = result.partial ? 'PARTIAL' : 'READY';
  const written = await finishWithProposal(db, run.id, {
    status,
    proposal: result.proposal,
    counts: result.counts,
    params: result.params,
    catalogueVersion: result.catalogueVersion ?? null,
  });
  if (!written) return 'DROPPED';
  await supersedeOlder(db, run.room_id, run.id);
  log.info({ runId: run.id, pass: run.pass, status, counts: result.counts }, 'match run finished');
  return status;
}

/**
 * M9-4 P3: the room's stored detection summary for the lane proposals, validated with the shared schema. No summary: `undefined` (the run is exactly what it
 * was before P3). An invalid one: no summary, counted by the engine (the run is not PARTIAL: nothing is missing that could be read). A missing privilege, table
 * or column (the deploy-order slip) degrades to `unreadable` (the engine adds a `partialReasons` entry and the run ends PARTIAL, objects intact); any other
 * error is infrastructure: it throws and the job retries.
 */
/** SQLSTATEs already warned about by this process: a missing grant repeats for every job, one line per code is enough (the start-up probe says it too). */
const warnedDetectionCodes = new Set<string>();
/** Test hook: forget what was warned. */
export const resetDetectionWarnings = (): void => warnedDetectionCodes.clear();

async function readDetection(db: MatchDb, roomId: string, log: Pick<Logger, 'warn'>): Promise<DetectionInput | undefined> {
  let raw: unknown;
  try {
    raw = await getDetectionSummary(db, roomId);
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    if (code !== '42501' && code !== '42703' && code !== '42P01') throw e;
    if (!warnedDetectionCodes.has(String(code))) {
      warnedDetectionCodes.add(String(code));
      log.warn({ sqlState: code }, 'match run: the detection summary could not be read (matcher role grant missing?); every run ends PARTIAL until infra/matcher-db-role.sql is re-applied (logged once per process)');
    }
    return { kind: 'unreadable', code: String(code) };
  }
  if (raw === null || raw === undefined) return undefined;
  const parsed = DetectionSummarySchema.safeParse(raw);
  return parsed.success ? { kind: 'ok', summary: parsed.data } : { kind: 'invalid' };
}

/** (code, reason) pairs already logged by this process: a table that does not apply repeats for every job, one line is enough. */
const loggedAuto = new Set<string>();
/** Test hook: forget what was logged. */
export const resetAutoLog = (): void => loggedAuto.clear();

/**
 * M9-4 P1d-2: the owner's approved per-family thresholds for this matcher version AND embedder (spec 8.4), or undefined (no AUTO tier). A row of another
 * version or embedder, a record-only approval, an invalid row, or a read the role refuses (grant not applied yet: 42501/42P01) is ignored with one log line
 * per reason; any other error is infrastructure and throws (the job retries). Only the owner's source accounts listed in the row get AUTO (the engine checks).
 */
export async function readAutoThresholds(db: MatchDb, version: string, log: Pick<Logger, 'info' | 'warn'>): Promise<{ configId: string; thresholds: ApprovedThresholds } | undefined> {
  let rows;
  try {
    rows = await listApprovedConfigs(db);
  } catch (e) {
    const code = String((e as { code?: unknown } | null)?.code ?? '');
    if (code !== '42501' && code !== '42P01') throw e;
    if (!loggedAuto.has(`read:${code}`)) {
      loggedAuto.add(`read:${code}`);
      log.warn({ sqlState: code }, 'match run: the approved thresholds could not be read (matcher role grant missing?); no AUTO tier until infra/matcher-db-role.sql is re-applied (logged once per process)');
    }
    return undefined;
  }
  const res = resolveThresholds(rows, version, embedderKey(MATCHER_EMBEDDING));
  if (res.kind === 'use') return { configId: res.configId, thresholds: res.thresholds };
  if (res.reason !== 'no-approved-row' && !loggedAuto.has(`skip:${res.reason}`)) {
    loggedAuto.add(`skip:${res.reason}`);
    log.info({ reason: res.reason, matcherVersion: version, embedder: embedderKey(MATCHER_EMBEDDING) }, 'match run: an approved threshold table does not apply to this matcher version or embedder; ignored (logged once per reason)');
  }
  return undefined;
}

const cropHashOf = (pass: RoomMatchPass, crops: Pick<CropRow, 'storage_key' | 'sha256' | 'azimuth_bin' | 'meta'>[]): string =>
  pass === 'SIZE' || crops.length === 0
    ? ROOM_MATCH_NO_CROPS
    : roomMatchCropSetHash(crops.map((c) => ({ storageKey: c.storage_key, sha256: c.sha256, azimuthBin: c.azimuth_bin, meta: c.meta })));

/** The delayed PHOTO fallback has no run row: open the one for the room's current document and crops (idempotent). */
export async function openRunForCurrentRoom(db: MatchDb, job: Pick<RoomMatchJob, 'roomId' | 'pass'>, version: string): Promise<RunRow | undefined> {
  const room = await getRoom(db, job.roomId);
  if (!room || room.deleted_at || room.source !== 'CAPTURE' || !room.user_id) return undefined;
  // S4: the worker-side openers (the delayed PHOTO fallback, the follow-up of a superseded run, the version-bump re-run, the backfill) ask the same flag and consent
  // question the API asked at Save; a PHOTO run additionally needs the live photo consent.
  if (!(job.pass === 'PHOTO' ? await photoAllowed(db, room.user_id) : await roomAllowed(db, room.user_id))) return undefined;
  const crops = job.pass === 'PHOTO' ? await listCrops(db, job.roomId) : [];
  // A PHOTO pass without crops has nothing to look at (the SIZE run covers the room).
  if (job.pass === 'PHOTO' && crops.length === 0) return undefined;
  return ensureRun(db, {
    id: randomUUID(), roomId: job.roomId, userId: room.user_id, pass: job.pass, docHash: room.doc_hash, cropHash: cropHashOf(job.pass, crops), version,
  });
}

/** After BullMQ's last attempt: the run ends FAILED / RETRIES_EXHAUSTED (a code, never the error text). */
export async function markExhausted(db: MatchDb, job: { data: RoomMatchJob; attemptsMade: number; opts: { attempts?: number } }, version = MATCHER_VERSION): Promise<boolean> {
  if (job.attemptsMade < (job.opts.attempts ?? 1)) return false;
  if (job.data.runId) return failRun(db, job.data.runId, ROOM_MATCH_ERROR_CODES.RETRIES_EXHAUSTED);
  // The delayed PHOTO fallback has no run id: its run is the one for what the room holds now.
  const room = await getRoom(db, job.data.roomId);
  if (!room) return false;
  const crops = await listCrops(db, job.data.roomId);
  const run = await findRun(db, { roomId: job.data.roomId, pass: job.data.pass, docHash: room.doc_hash, cropHash: cropHashOf(job.data.pass, crops), version });
  return run ? failRun(db, run.id, ROOM_MATCH_ERROR_CODES.RETRIES_EXHAUSTED) : false;
}
