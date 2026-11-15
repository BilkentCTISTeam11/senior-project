import { CAPTURE_ADVICE_PARTS, type CaptureAdviceCode, type CaptureAdvicePart } from '@keyif/scene-schema';
import type { AiImageBlock, AiInputMessage } from '../ai/ai.types';
import type { LeaveCheckUnreadCode } from './codes';
import { pickJudgeImages } from './judge-images';
import { leaveCheckFrameLabel } from './leave-check-prompt';
import {
  LEAVE_CHECK_BLUR, LEAVE_CHECK_CONDITIONS, LEAVE_CHECK_MAX_CLOSEUPS, LEAVE_CHECK_SIDES,
  type LeaveCheckBlur, type LeaveCheckCondition, type LeaveCheckSide,
} from './leave-check-schema';

/**
 * OC-08d: the decisions of the leave check as pure functions (OC-08 §3a), so each rule is tested on its own. The service
 * (`capture-leave-check.service.ts`) only fetches, calls these and answers. Nothing here is stored.
 */

/** Billed leave checks one asset may have (the first, then one after each of the two close-up slots). */
export const LEAVE_CHECK_ASSET_LIMIT = 3;
/** The leave check's deadline: `min(30 s, lease TTL - 5 s)`; it is off when that is under 10 s. Not measured with 12 images. */
export const LEAVE_CHECK_CALL_MAX_MS = 30_000;
export const LEAVE_CHECK_CALL_MIN_MS = 10_000;
const AI_LEASE_MARGIN_MS = 5_000;
/** The prefix of every leave check's `operationId`: `leave-<assetId>-<uuid>`. The per-asset count reads it from the ledger. */
export const leaveCheckOperationPrefix = (assetId: string): string => `leave-${assetId}-`;

export function leaveCheckCallTimeoutMs(leaseTtlSeconds: number): number {
  return Math.min(LEAVE_CHECK_CALL_MAX_MS, leaseTtlSeconds * 1000 - AI_LEASE_MARGIN_MS);
}

export type LeaveCheckGate = 'ON' | 'DISABLED' | 'BUDGET_ZERO' | 'NO_EVIDENCE_STORAGE' | 'TIMEOUT_TOO_SHORT';

/** Whether a leave check may be asked for at all: switched on, both capture ceilings above 0, evidence storage on, deadline long enough. */
export function leaveCheckGate(input: {
  enabled: boolean; captureBudgetMicroUsd: bigint; vendorBudgetMicroUsd: bigint; evidenceStorage: boolean; leaseTtlSeconds: number;
}): LeaveCheckGate {
  if (!input.enabled) return 'DISABLED';
  if (!(input.captureBudgetMicroUsd > 0n && input.vendorBudgetMicroUsd > 0n)) return 'BUDGET_ZERO';
  if (!input.evidenceStorage) return 'NO_EVIDENCE_STORAGE';
  if (leaveCheckCallTimeoutMs(input.leaseTtlSeconds) < LEAVE_CHECK_CALL_MIN_MS) return 'TIMEOUT_TOO_SHORT';
  return 'ON';
}

// ---------------------------------------------------------------------------------------------------------------- answer

/** What the model said of the frames, after the lenient read. Never stored. */
export interface LeaveCheckRead {
  productSeen: boolean;
  sidesMissing: LeaveCheckSide[];
  blur: LeaveCheckBlur;
  closeups: CaptureAdvicePart[];
  conditions: LeaveCheckCondition[];
  /** Null when the answer did not say: then a missing back is not advised (the vendor may not be able to go there). */
  againstWall: boolean | null;
}

/** A hostile answer may hold an array of any length; no more than this many entries of one are looked at. */
const MAX_SCANNED = 50;

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const wanted = value.trim().toLowerCase();
  return list.find((item) => item.toLowerCase() === wanted) ?? null;
}

function eachOf<T extends string>(list: readonly T[], value: unknown): T[] {
  const found: T[] = [];
  for (const item of Array.isArray(value) ? value.slice(0, MAX_SCANNED) : []) {
    const known = oneOf(list, item);
    if (known && !found.includes(known)) found.push(known);
  }
  return found;
}

const truth = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : null;

/**
 * Reads a leave check's answer leniently, as `precheckAnswerOf` does. It never throws. It returns null only when `json` is not
 * an object or `productSeen` is not a boolean (the one thing every answer must say); everything else is repaired by dropping,
 * toward the value that claims less: an unknown blur is NONE, an unknown `againstWall` is null, unknown or repeated sides,
 * parts and conditions are dropped, and close-ups are cut to 2.
 */
export function leaveCheckAnswerOf(json: unknown): LeaveCheckRead | null {
  try {
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
    const answer = json as Record<string, unknown>;
    const productSeen = truth(answer.productSeen);
    if (productSeen === null) return null;
    return {
      productSeen,
      sidesMissing: eachOf(LEAVE_CHECK_SIDES, answer.sidesMissing),
      blur: oneOf(LEAVE_CHECK_BLUR, answer.blur) ?? 'NONE',
      closeups: eachOf(CAPTURE_ADVICE_PARTS, answer.closeups).slice(0, LEAVE_CHECK_MAX_CLOSEUPS),
      conditions: eachOf(LEAVE_CHECK_CONDITIONS, answer.conditions),
      againstWall: truth(answer.againstWall),
    };
  } catch {
    // A getter that throws, a proxy: whatever it was, it is not an answer.
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------- advice

export type LeaveCheckAdviceCode = CaptureAdviceCode | LeaveCheckUnreadCode;
export interface LeaveCheckAdvice {
  code: LeaveCheckAdviceCode;
  params: { part?: CaptureAdvicePart };
}

/**
 * OC-08 §3a "What code derives". Empty when the product was not seen. Otherwise, each code once and in this order:
 *  1. `RESHOOT_SIDE_PASS` when a side is missing; BACK counts only when the answer said the product is NOT against a wall. Its
 *     part is FRONT or BACK when that is the one side missing (the parts list has no LEFT or RIGHT);
 *  2. `SHOOT_BLURRED` when most frames are blurred (SOME says nothing: the phone already took the sharpest frame of each run);
 *  3. the conditions, in the order of `LEAVE_CHECK_CONDITIONS`;
 *  4. `TAKE_CLOSEUP` per part, at most 2.
 * `SHOOT_BLURRED` and `TAKE_CLOSEUP` are unread codes (`LEAVE_CHECK_UNREAD_CODES`): clients leave them out until their
 * sentences are read.
 */
export function leaveCheckAdvice(read: LeaveCheckRead): LeaveCheckAdvice[] {
  if (!read.productSeen) return [];
  const advice: LeaveCheckAdvice[] = [];
  const sides = read.sidesMissing.filter((side) => side !== 'BACK' || read.againstWall === false);
  if (sides.length > 0) {
    const only = sides.length === 1 ? sides[0] : undefined;
    advice.push({ code: 'RESHOOT_SIDE_PASS', params: only === 'FRONT' || only === 'BACK' ? { part: only } : {} });
  }
  if (read.blur === 'MOST') advice.push({ code: 'SHOOT_BLURRED', params: {} });
  for (const condition of LEAVE_CHECK_CONDITIONS) if (read.conditions.includes(condition)) advice.push({ code: condition, params: {} });
  const parts: CaptureAdvicePart[] = [];
  for (const part of read.closeups) if (!parts.includes(part) && parts.length < LEAVE_CHECK_MAX_CLOSEUPS) parts.push(part);
  for (const part of parts) advice.push({ code: 'TAKE_CLOSEUP', params: { part } });
  return advice;
}

// ---------------------------------------------------------------------------------------------------------------- frames

/**
 * The frames to send, by index, ascending: all of them (a set holds at most 12), dropped evenly until they weigh at most 8 MB
 * and their base64 fits the client's 12 MiB. The judge's plan for a root with no renders, so both see the same frames.
 */
export function leaveCheckFrames(frames: readonly { bytes: number }[]): number[] {
  return pickJudgeImages({ kind: 'ROOT', frames: frames.map((frame, index) => ({ index, bytes: frame.bytes })), renders: { before: false, after: false }, renderBytes: [] }).frames;
}

/** The one user message: each frame after its label, then the task. No cache flag: every leave check is its own frames. */
export function leaveCheckMessage(frames: readonly Buffer[], task: string): AiInputMessage {
  const content: ({ type: 'text'; text: string } | AiImageBlock)[] = [];
  frames.forEach((frame, index) => content.push(
    { type: 'text', text: leaveCheckFrameLabel(index + 1, frames.length) },
    { type: 'image', mediaType: 'image/jpeg', data: frame.toString('base64') },
  ));
  content.push({ type: 'text', text: task });
  return { role: 'user', content };
}

// -------------------------------------------------------------------------------------------------------------- response

/** What the phone gets: codes and counts only, never a model, a cost or a prompt version. */
export interface VendorLeaveCheck {
  /** The evidence set that was checked (after a close-up re-send, the new one). */
  evidenceId: string;
  checkedAt: string;
  /** How many frames the model was sent. */
  frames: number;
  /** False when the model could not make out one product in the frames: no advice; the phone says the check is not available. */
  readable: boolean;
  advice: LeaveCheckAdvice[];
}
