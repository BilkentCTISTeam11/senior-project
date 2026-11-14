import type { RoomMatchErrorCode, RoomMatchPass } from '@keyif/jobs';
import type { RoomDocument } from '@keyif/scene-schema';
import type { CropReader } from './crop-reader.js';
import type { CropRow } from './db.js';

/**
 * The seam between the matcher's plumbing (queue, run record, status, retries) and its algorithm (M9-4 §3.5, phase P1b).
 * P1a ships this interface and a stub; P1b replaces `runMatch` without touching the plumbing.
 *
 * Contract for the P1b implementation:
 *  - It is pure with respect to the database: it reads only what is in `input` and what the context hands it, and never writes. The
 *    plumbing writes the run row (`finishWithProposal`), so a result of a run that was superseded meanwhile is dropped.
 *  - It never writes a design or a room, and it never calls a paid or external service (§3.2: zero paid calls).
 *  - A deterministic refusal returns `{ kind: 'failed', ... }` (no retry). Throwing means "infrastructure problem, try again": the job is
 *    retried three times with backoff and then ends FAILED / RETRIES_EXHAUSTED.
 *  - The proposal holds ids, scores and room-local numbers only (no photo bytes, no world coordinates) and is at most 256 KB.
 *  - `partial: true` ends the run PARTIAL (over budget, some crops unreadable): it keeps what it has.
 */
export interface MatchRunKey {
  id: string;
  roomId: string;
  userId: string;
  pass: RoomMatchPass;
  docHash: string;
  cropHash: string;
  matcherVersion: string;
}

/** The per-room budget of §3.2. The CPU budget is set by the P0 measurement and is not part of P1a. */
export const MATCH_LIMITS = { maxCropsPerObject: 8, maxObjects: 64, maxCandidates: 3 } as const;

export interface MatchInput {
  run: MatchRunKey;
  /** The room document, already validated against the scene schema. */
  room: RoomDocument;
  /** Crop metadata rows of the room (empty for a SIZE run). Bytes come from `ctx.crops`. */
  crops: readonly CropRow[];
  limits: typeof MATCH_LIMITS;
}

export interface MatchContext {
  /** Reads one crop object with the matcher's read-only key. Absent when the private bucket is not configured (then PHOTO is PARTIAL at best). */
  crops: CropReader | undefined;
  signal?: AbortSignal;
}

export type MatchResult =
  | { kind: 'proposal'; proposal: unknown; counts: Record<string, number>; params: Record<string, unknown>; catalogueVersion?: string; partial?: boolean }
  | { kind: 'failed'; errorCode: Extract<RoomMatchErrorCode, 'NOT_IMPLEMENTED' | 'INVALID_INPUT'> };

export type RunMatch = (input: MatchInput, ctx: MatchContext) => Promise<MatchResult>;

/** P1a stub: marks the run FAILED / NOT_IMPLEMENTED without retries. P1b exports the real engine under this name. */
export const runMatch: RunMatch = async () => ({ kind: 'failed', errorCode: 'NOT_IMPLEMENTED' });
