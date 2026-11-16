/**
 * @keyif/jobs — BullMQ contracts between the API (producer) and the worker (consumer).
 * Keep payloads small and serialisable; the worker re-reads rows from the database.
 */

import { createHash } from 'node:crypto';

export const ASSET_QUEUE = 'asset-pipeline';

export type AssetSourceFormat = 'GLB' | 'GLTF' | 'OBJ' | 'FBX' | 'USDZ' | 'GENERATED';

/** FR-AST-02: convert (if needed) → validate against CON-06 → store derivatives. */
export interface ProcessAssetJob {
  type: 'process-asset';
  assetId: string;
  productId: string;
  /** Object key of the raw upload in the bucket. */
  rawObjectKey: string;
  sourceFormat: Exclude<AssetSourceFormat, 'GENERATED'>;
  /** Vendor-declared dimensions (metres) for the scale sanity check. */
  declared: { width: number; depth: number; height: number };
}

/** FR-AST-03: Tier 2 parametric placeholder from dimensions (+ optional photo texture). */
export interface GenerateParametricJob {
  type: 'generate-parametric';
  assetId: string;
  productId: string;
  declared: { width: number; depth: number; height: number };
  anchorType: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  /** Public URL of the product photo to use as the front-face texture, if any. */
  photoUrl?: string;
}

/** Repair algorithms a stored child can carry. A child keeps the version it was made with (OC-07). */
export const REPAIR_ALGORITHM_VERSIONS = ['heuristic-v1', 'heuristic-v2'] as const;
export type RepairAlgorithmVersion = typeof REPAIR_ALGORITHM_VERSIONS[number];

/** Immutable child identity; source bytes and strategy are re-read from persisted rows. */
export interface RepairAssetJob {
  type: 'repair-asset';
  assetId: string;
  productId: string;
  sourceAssetId: string;
  inputHash: string;
  algorithmVersion: RepairAlgorithmVersion;
}

/** The v1 id is unchanged, so queued v1 jobs keep deduplicating against the ids they were added with. */
export const repairJobId = (assetId: string, version: RepairAlgorithmVersion = 'heuristic-v1'): string => `repair-${assetId}-${version}`;
export type AssetJob = ProcessAssetJob | GenerateParametricJob | RepairAssetJob;

export interface AssetJobResult {
  assetId: string;
  /** ADMIN_REVIEW: a vendor scan that passed the automatic checks and waits for an admin (V26). */
  status: 'VALIDATED' | 'ADMIN_REVIEW' | 'REJECTED' | 'FAILED';
  reason?: string;
  glbObjectKey?: string;
  triangleCount?: number;
  fileSize?: number;
  bounds?: { width: number; depth: number; height: number };
  processingMs: number;
  repairedAssetId?: string;
  repairState?: string;
}

/** CON-06 budget; the API passes its configured values so both sides agree. */
export interface AssetBudget {
  maxTriangles: number;
  maxFileBytes: number;
  maxTexturePx: number;
}

export const DEFAULT_ASSET_BUDGET: AssetBudget = {
  maxTriangles: 50_000,
  maxFileBytes: 5 * 1024 * 1024,
  maxTexturePx: 2048,
};

/** Job options shared by producers so retries/backoff are consistent. */
export const ASSET_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 500 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** Capture validation is advisory and isolated from saving a room. */
export const ROOM_CAPTURE_QUEUE = 'room-capture';
export interface ValidateRoomCaptureJob {
  type: 'validate-room-capture';
  roomId: string;
}
export const ROOM_CAPTURE_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2_000 },
  removeOnComplete: { age: 24 * 3600, count: 500 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

// ───────────────────────── M9-4 scan-to-editor matcher (docs/tasks/mobile/M9-4-scan-to-editor-matcher-worker.md) ─────────────────────────

/**
 * The matcher proposes catalogue products for the objects of a scanned room. It runs in its own container (`matcher`), never in the
 * asset worker, and it never writes a design: only `room_match_runs`.
 */
export const ROOM_MATCH_QUEUE = 'room-match';

/** SIZE: size, category and colour only (right after Save). PHOTO: also the crops (after the crop manifest). */
export const ROOM_MATCH_PASSES = ['SIZE', 'PHOTO'] as const;
export type RoomMatchPass = typeof ROOM_MATCH_PASSES[number];

export interface RoomMatchJob {
  type: 'match-room';
  roomId: string;
  pass: RoomMatchPass;
  /**
   * The QUEUED run the producer wrote. Absent on the delayed PHOTO fallback, whose crop set is not known at Save: the matcher then
   * opens the run for the room's current document and crops itself.
   */
  runId?: string;
}

/**
 * Bump on every change of the algorithm, its weights or thresholds: it is part of the run identity, so all rooms re-run. A value with
 * characters outside `[A-Za-z0-9._-]` would break the BullMQ job id (custom ids must not contain `:`).
 */
export const MATCHER_VERSION = 'p1b.6';
// p1b.1 (audit 2026-11-15): a product whose declared size disagrees with its validated GLB's measured bounds by more than 5 % is no longer dropped, it is scored with
// the GLB bounds (S6); the family used for AUTO is read from the normalised capture key. Entries gain the optional `autoBasis` (ROOM_MATCH_SIZE_AUTO, off by default).
// p1b.2 (2026-11-15): ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: with it on, size-based AUTO no longer needs the rank-2 margin and candidates of equal score are ordered by colour distance first;
// entries gain the optional `autoAmbiguous`. Bumped so existing rooms re-run (the flag is env-only, the run identity does not carry it).
// p1b.3 (2026-11-15): ROOM_MATCH_SIZE_AUTO_MODE=fits: every non-approximate suggestion that fits is AUTO (no axis tolerance, no margin); entries gain the optional `autoLoose`.
// p1b.4 (2026-11-15, M9-7b S1a-2): detector hints (levels, opening-bound curtain runs, LOW quality, R5 twins), a per-axis size mask for detector boxes (an unmeasured axis takes no part in
// `fits`, the size error or the orientation choice; mode `fits` places such an entry as `autoLoose`); entries gain the optional `level`, `absorbs` and `axisMask`. An approved p1b.3 PHOTO table stops applying.
// Also in p1b.4 (M9-7a S5): a w/d swap is scored only for a front-less product (a fronted product is scored the way the editor places it).
// p1b.5 (2026-11-16, M9-7b S2): the hints read the stored `captureQuality` of a DETECTOR box (per-axis size status instead of the clamp inference, LOW_SCORE / FEW_OBS reasons; `facing` for M9-7a); entries gain nothing new.
// p1b.6 (2026-11-16, M9-7b S1c): the unbound curtains of one wall are one question (`kind: 'question'`, `question.key` curtain-behind, candidates kept, `place` = the boxes' span); R3 (a curtain over a
// narrow interior door) is part of that question instead of a silent KEEP.
// DETECTED_HINTS_VERSION (scene-engine) 1 shipped with p1b.4, 2 with p1b.5 and p1b.6: the pair is pinned in apps/worker detected-hints.test.ts and the hint rules in scene-engine detectedHintsFingerprint.test.ts;
// a change of the hint rules is a new DETECTED_HINTS_VERSION and a new MATCHER_VERSION.

/**
 * The embedding space the matcher of this version reads and writes: SigLIP 2 base (Apache-2.0), 768-d, at this exact revision of the weights
 * (google/siglip2-base-patch16-224). Catalogue vectors are read with `model` and `revision` both; a new revision is a MATCHER_VERSION bump and new rows.
 */
export const MATCHER_EMBEDDING = { model: 'siglip2-base', revision: '75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2' } as const;

/** Retries: three attempts, 5 s exponential backoff, the same retention as the other queues. */
export const ROOM_MATCH_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 500 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** The delayed PHOTO job that covers a crop manifest that never arrives (§3.2): ten minutes after Save. */
export const ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS = 10 * 60_000;
/** The matcher sweep (§3.2): runs stuck QUEUED or RUNNING for longer than this are queued again. */
export const ROOM_MATCH_STUCK_AFTER_MS = 15 * 60_000;
export const ROOM_MATCH_SWEEP_MS = 10 * 60_000;

export const ROOM_MATCH_STATUSES = ['QUEUED', 'RUNNING', 'READY', 'PARTIAL', 'FAILED', 'SUPERSEDED'] as const;
export type RoomMatchStatus = typeof ROOM_MATCH_STATUSES[number];

/**
 * Allowed status moves. FAILED may be opened again by a retry, a sweep or a new enqueue of the same input after an infrastructure failure.
 * READY and PARTIAL only get replaced. SUPERSEDED moves back to QUEUED only when the room returns to that exact document and crop set
 * (an undo): the enqueuer then recomputes it.
 */
const ROOM_MATCH_TRANSITIONS: Record<RoomMatchStatus, readonly RoomMatchStatus[]> = {
  QUEUED: ['RUNNING', 'FAILED', 'SUPERSEDED'],
  RUNNING: ['RUNNING', 'QUEUED', 'READY', 'PARTIAL', 'FAILED', 'SUPERSEDED'],
  READY: ['SUPERSEDED'],
  PARTIAL: ['SUPERSEDED'],
  FAILED: ['QUEUED', 'RUNNING', 'SUPERSEDED'],
  SUPERSEDED: ['QUEUED'],
};
export const canMoveRoomMatchRun = (from: RoomMatchStatus, to: RoomMatchStatus): boolean => ROOM_MATCH_TRANSITIONS[from].includes(to);
/** Error codes of runs that failed for infrastructure reasons: a new enqueue of the same input opens them again. */
export const ROOM_MATCH_RETRYABLE_CODES = ['RETRIES_EXHAUSTED', 'STUCK', 'DEADLINE'] as const;

/** Statuses that hold a proposal the editor may show. */
export const ROOM_MATCH_PROPOSAL_STATUSES = ['READY', 'PARTIAL'] as const satisfies readonly RoomMatchStatus[];

/** Machine-readable reasons stored in `room_match_runs.error_code` (never free text, never ids). */
export const ROOM_MATCH_ERROR_CODES = {
  /** The P1b engine is not plugged in yet (P1a). A deterministic failure: not retried. */
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  /** The room or its capture is gone, or it is no longer a capture room. */
  ROOM_GONE: 'ROOM_GONE',
  /** The engine refused the input (invalid document). Not retried. */
  INVALID_INPUT: 'INVALID_INPUT',
  /** All attempts ended in an infrastructure error (database, Redis, bucket). */
  RETRIES_EXHAUSTED: 'RETRIES_EXHAUSTED',
  /** The run saw no progress for ROOM_MATCH_STUCK_AFTER_MS more than three times. */
  STUCK: 'STUCK',
  /** The proposal would exceed the 256 KB cap of the run record. */
  PROPOSAL_TOO_LARGE: 'PROPOSAL_TOO_LARGE',
  /** The per-job deadline of the matcher stopped the run (one stop, no automatic attempts; a load-dependent timeout may succeed later, so a new enqueue of the same input opens it again: it is in ROOM_MATCH_RETRYABLE_CODES). */
  DEADLINE: 'DEADLINE',
} as const;
export type RoomMatchErrorCode = typeof ROOM_MATCH_ERROR_CODES[keyof typeof ROOM_MATCH_ERROR_CODES];

/** JSON with sorted keys, so the same value always hashes the same (jsonb and JS disagree on key order). */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

/**
 * Hash of a room's crop set: md5 of one line per crop, `storage_key:sha256:azimuth_bin:meta`, in UTF-16 code-unit order (not the database
 * collation). `meta` (the phone manifest) and the azimuth bin are part of it on purpose: the manifest PUT only updates them, and a late or
 * revised manifest must give a new PHOTO run (the matcher reads them). Spec 3.2 named only key and sha256; this is a deliberate extension.
 */
export function roomMatchCropSetHash(crops: readonly { storageKey: string; sha256: string; azimuthBin?: number | null; meta?: unknown }[]): string {
  const lines = crops.map((c) => `${c.storageKey}:${c.sha256}:${c.azimuthBin ?? ''}:${stableJson(c.meta ?? null)}`).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('md5').update(lines.join('\n')).digest('hex');
}
/** The crop hash of a SIZE run, and of a PHOTO run whose room has no crops. */
export const ROOM_MATCH_NO_CROPS = 'none';

const JOB_ID_PART = /^[A-Za-z0-9._-]+$/;
const jobIdPart = (value: string, label: string): string => {
  if (!JOB_ID_PART.test(value)) throw new Error(`room-match job id: ${label} has characters BullMQ ids do not allow`);
  return value;
};

/**
 * Deterministic id: a duplicate enqueue is a no-op. Dashes, never `:` (BullMQ 6 refuses it in a custom id).
 * `docHash` is `md5(rooms.document::text)` computed by Postgres on both sides; `cropHash` is `roomMatchCropSetHash` or `none`.
 */
export function roomMatchJobId(input: { roomId: string; pass: RoomMatchPass; docHash: string; cropHash: string; version?: string }): string {
  const { roomId, pass, docHash, cropHash, version = MATCHER_VERSION } = input;
  return ['room-match', jobIdPart(roomId, 'roomId'), pass, jobIdPart(docHash, 'docHash'), jobIdPart(cropHash, 'cropHash'), jobIdPart(version, 'version')].join('-');
}

/** The delayed PHOTO fallback: its crop set is unknown at Save, so it has an id of its own per document. */
export function roomMatchFallbackJobId(input: { roomId: string; docHash: string; version?: string }): string {
  const { roomId, docHash, version = MATCHER_VERSION } = input;
  return ['room-match', jobIdPart(roomId, 'roomId'), 'PHOTO-fallback', jobIdPart(docHash, 'docHash'), jobIdPart(version, 'version')].join('-');
}

export * from './room-match-population';
