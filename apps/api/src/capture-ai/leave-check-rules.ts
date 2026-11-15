import type { CaptureAdviceCode, CaptureAdvicePart } from '@keyif/scene-schema';
import type { AiImageBlock, AiInputMessage } from '../ai/ai.types';
import { CONSENT_LOCALES, OBJECT_CAPTURE_CONSENT, isTextGrantable, type ConsentTexts } from '../users/consent';
import { pickJudgeImages } from './judge-images';
import { leaveCheckFrameLabel } from './leave-check-prompt';
import {
  LEAVE_CHECK_BLUR, LEAVE_CHECK_CLOSEUP_PARTS, LEAVE_CHECK_CONDITIONS, LEAVE_CHECK_MAX_CLOSEUPS, LEAVE_CHECK_PLACEMENTS, LEAVE_CHECK_SIDES,
  type LeaveCheckBlur, type LeaveCheckCloseupPart, type LeaveCheckCondition, type LeaveCheckPlacement, type LeaveCheckSide,
} from './leave-check-schema';

/**
 * OC-08d: the decisions of the leave check as pure functions (OC-08 §3a), so each rule is tested on its own. The service
 * (`capture-leave-check.service.ts`) only fetches, calls these and answers. Nothing here is stored.
 */

/** Billed leave checks one asset may have (the first, then one after each of the two close-up slots). */
export const LEAVE_CHECK_ASSET_LIMIT = 3;
/**
 * The per-asset count looks back this far (review m9): no evidence set lives longer, so no leave check of the asset can be
 * older, and the count is bounded by the ledger's (vendor, created_at) index instead of the vendor's whole history.
 */
export const LEAVE_CHECK_ASSET_WINDOW_MS = 30 * 86_400_000;
/** The leave check's deadline: `min(30 s, lease TTL - 5 s)`; it is off when that is under 10 s. Not measured with 12 images. */
export const LEAVE_CHECK_CALL_MAX_MS = 30_000;
export const LEAVE_CHECK_CALL_MIN_MS = 10_000;
const AI_LEASE_MARGIN_MS = 5_000;
/** The prefix of every leave check's `operationId`: `leave-<assetId>-<uuid>`. The per-asset count reads it from the ledger. */
export const leaveCheckOperationPrefix = (assetId: string): string => `leave-${assetId}-`;

export function leaveCheckCallTimeoutMs(leaseTtlSeconds: number): number {
  return Math.min(LEAVE_CHECK_CALL_MAX_MS, leaseTtlSeconds * 1000 - AI_LEASE_MARGIN_MS);
}

/**
 * OC-00 plan rule 25 (a): the leave check runs only for an uploader whose OBJECT_CAPTURE consent is at this text version or
 * later. Version 2 is the amended text whose "Advice for the shoot" bullet covers the leave check (up to 12 of the kept scan
 * photos sent right after a scan); version 1 covers keeping scan photos for checking and repairing a model, which is all an
 * evidence upload needs (`policy.required.OBJECT_CAPTURE` stays 1). Below it the caller gets 400
 * OBJECT_CAPTURE_CONSENT_OUTDATED. While this version cannot be granted here (in production: not released by the lawyer,
 * OC-00 rule 13) the gate is `CONSENT_TEXT_UNRELEASED` and the route answers 503, whatever consent rows exist.
 */
export const LEAVE_CHECK_CONSENT_VERSION = 2;

/** One OBJECT_CAPTURE text that can be granted here now: its version, its locale and the sha256 of its exact wording. */
export interface LeaveCheckConsentText { version: number; locale: string; sha256: string }

/**
 * The OBJECT_CAPTURE texts that cover the leave check and can be granted here now: every version from
 * `LEAVE_CHECK_CONSENT_VERSION` up to the policy's `latest`, in every locale whose text `isTextGrantable` (in production:
 * released). A text superseded before release does not keep the route dark: a later released version is enough (second
 * review). Empty: the gate is `CONSENT_TEXT_UNRELEASED`.
 */
export function leaveCheckGrantableTexts(texts: ConsentTexts, latest: number, production: boolean): LeaveCheckConsentText[] {
  const found: LeaveCheckConsentText[] = [];
  for (let version = LEAVE_CHECK_CONSENT_VERSION; version <= latest; version++) {
    for (const locale of CONSENT_LOCALES) {
      const sha256 = texts.sha256(OBJECT_CAPTURE_CONSENT, version, locale);
      if (sha256 !== undefined && isTextGrantable(texts, OBJECT_CAPTURE_CONSENT, version, locale, production)) found.push({ version, locale, sha256 });
    }
  }
  return found;
}

/** An active OBJECT_CAPTURE consent row as the leave check reads it. */
export interface LeaveCheckConsentRow { textVersion: number | null; locale: string | null; textSha256: string | null }

/**
 * Whether one of the caller's active rows is a grant of a text that can be granted now: its version, locale AND sha256 match one
 * of `grantable` exactly (second review). A row of the same version whose sha differs is a grant of another wording of it, such
 * as the draft that a non-production server let people grant before the lawyer's release changed the text; a row in a locale
 * whose text is not grantable here does not count either. Neither covers sending the frames.
 */
export function leaveCheckConsentCovers(rows: readonly LeaveCheckConsentRow[], grantable: readonly LeaveCheckConsentText[]): boolean {
  return rows.some((row) => grantable.some((text) => row.textVersion === text.version && row.locale === text.locale && row.textSha256 === text.sha256));
}

export type LeaveCheckGate = 'ON' | 'DISABLED' | 'BUDGET_ZERO' | 'NO_EVIDENCE_STORAGE' | 'TIMEOUT_TOO_SHORT' | 'CONSENT_TEXT_UNRELEASED';

/**
 * Whether a leave check may be asked for at all: switched on, both capture ceilings above 0, evidence storage on, deadline long
 * enough, and some consent text of a version in [`LEAVE_CHECK_CONSENT_VERSION`, latest] grantable here (`consentTextGrantable`,
 * from `leaveCheckGrantableTexts`).
 */
export function leaveCheckGate(input: {
  enabled: boolean; captureBudgetMicroUsd: bigint; vendorBudgetMicroUsd: bigint; evidenceStorage: boolean; leaseTtlSeconds: number;
  consentTextGrantable: boolean;
}): LeaveCheckGate {
  if (!input.enabled) return 'DISABLED';
  if (!(input.captureBudgetMicroUsd > 0n && input.vendorBudgetMicroUsd > 0n)) return 'BUDGET_ZERO';
  if (!input.evidenceStorage) return 'NO_EVIDENCE_STORAGE';
  if (leaveCheckCallTimeoutMs(input.leaseTtlSeconds) < LEAVE_CHECK_CALL_MIN_MS) return 'TIMEOUT_TOO_SHORT';
  if (!input.consentTextGrantable) return 'CONSENT_TEXT_UNRELEASED';
  return 'ON';
}

// ---------------------------------------------------------------------------------------------------------------- answer

/** What the model said of the frames, after the lenient read. Never stored. */
export interface LeaveCheckRead {
  productSeen: boolean;
  sidesMissing: LeaveCheckSide[];
  blur: LeaveCheckBlur;
  closeups: LeaveCheckCloseupPart[];
  conditions: LeaveCheckCondition[];
  /** UNSURE when the answer did not say: then a missing back is not advised (the vendor may not be able to go there). */
  placement: LeaveCheckPlacement;
}

/** The sides a vendor can walk to, by where the product stands (`LEAVE_CHECK_PLACEMENTS`); only these count as missing. */
export const LEAVE_CHECK_REACHABLE: Readonly<Record<LeaveCheckPlacement, readonly LeaveCheckSide[]>> = {
  FREE_STANDING: ['FRONT', 'BACK', 'LEFT', 'RIGHT'],
  AGAINST_WALL: ['FRONT', 'LEFT', 'RIGHT'],
  IN_CORNER_LEFT: ['FRONT', 'RIGHT'],
  IN_CORNER_RIGHT: ['FRONT', 'LEFT'],
  BUILT_IN: ['FRONT'],
  UNSURE: ['FRONT', 'LEFT', 'RIGHT'],
};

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
 * toward the value that claims less: an unknown blur is NONE, an unknown placement UNSURE, unknown or repeated sides, parts
 * (the four close-up parts only) and conditions are dropped, and close-ups are cut to 2.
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
      closeups: eachOf(LEAVE_CHECK_CLOSEUP_PARTS, answer.closeups).slice(0, LEAVE_CHECK_MAX_CLOSEUPS),
      conditions: eachOf(LEAVE_CHECK_CONDITIONS, answer.conditions),
      placement: oneOf(LEAVE_CHECK_PLACEMENTS, answer.placement) ?? 'UNSURE',
    };
  } catch {
    // A getter that throws, a proxy: whatever it was, it is not an answer.
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------- advice

export interface LeaveCheckAdvice {
  code: CaptureAdviceCode;
  params: { part?: CaptureAdvicePart };
}

/**
 * OC-08 §3a "What code derives". Empty when the product was not seen. Otherwise, each code once and in this order:
 *  1. `RESHOOT_SIDE_PASS` when a side the vendor can reach is missing (`LEAVE_CHECK_REACHABLE`: BACK only for FREE_STANDING;
 *     a corner also drops its walled side; BUILT_IN leaves FRONT). Its part is FRONT or BACK when that is the one side missing
 *     (the parts list has no LEFT or RIGHT);
 *  2. `SHOOT_BLURRED` when most frames are blurred (SOME says nothing: the phone already took the sharpest frame of each run);
 *  3. the conditions, in the order of `LEAVE_CHECK_CONDITIONS`;
 *  4. `TAKE_CLOSEUP` per part, at most 2.
 * `SHOOT_BLURRED` and `TAKE_CLOSEUP` are the leave check's own codes in the shared list (`CAPTURE_LEAVE_CHECK_ADVICE_CODES`),
 * with sentences the owner read and approved (OC-00 rule 25 (b)).
 */
export function leaveCheckAdvice(read: LeaveCheckRead): LeaveCheckAdvice[] {
  if (!read.productSeen) return [];
  const advice: LeaveCheckAdvice[] = [];
  const reachable = LEAVE_CHECK_REACHABLE[read.placement];
  const sides = read.sidesMissing.filter((side) => reachable.includes(side));
  if (sides.length > 0) {
    const only = sides.length === 1 ? sides[0] : undefined;
    advice.push({ code: 'RESHOOT_SIDE_PASS', params: only === 'FRONT' || only === 'BACK' ? { part: only } : {} });
  }
  if (read.blur === 'MOST') advice.push({ code: 'SHOOT_BLURRED', params: {} });
  for (const condition of LEAVE_CHECK_CONDITIONS) if (read.conditions.includes(condition)) advice.push({ code: condition, params: {} });
  const parts: LeaveCheckCloseupPart[] = [];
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
