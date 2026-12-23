import {
  capturePhotoSlotsOf, captureRouteOf, captureScanBlockersOf, CAPTURE_COMPLEXITIES, CAPTURE_PRECHECK_PHOTO_SLOTS, CAPTURE_PRECHECK_CONDITION_CODES, CAPTURE_REFLECTIVE,
  missingPhotoSlots,
  type CaptureAdviceCode, type CapturePhotoSlot, type CapturePrecheckConditionCode, type CaptureRoute,
  type CaptureScanBlocker, type CaptureSizeVerdict,
} from '@keyif/scene-schema';
import type { AiImageBlock, AiInputMessage } from '../ai/ai.types';
import type { StoredPrecheck } from './precheck-answer';
import { PRECHECK_SOURCES, precheckPhotoLabel, type PrecheckSource } from './precheck-prompt';

/**
 * OC-08c: the decisions of the pre-check as pure functions, so each rule of the spec (part 2 "Pre-check") and of OC-00 rule 17
 * is tested on its own. The service (`capture-precheck.service.ts`) only fetches, calls these and writes.
 *
 * The model states what the photos show (`StoredPrecheck`); everything a vendor is told to do is derived here, at read.
 */

/** At most this many photos in one pre-check. */
export const PRECHECK_MAX_PHOTOS = 2;
/** One vendor's pre-check calls per UTC day, counted from the ledger's `capture-precheck` rows that carry a cost. */
export const PRECHECK_VENDOR_DAILY = 30;
/** The call's deadline: `min(20 s, lease TTL - 5 s)`; the pre-check is off when that is under 10 s. */
export const PRECHECK_CALL_MAX_MS = 20_000;
export const PRECHECK_CALL_MIN_MS = 10_000;
const AI_LEASE_MARGIN_MS = 5_000;
/** While the vendor's lease is taken (another capture call of that vendor): this many tries, this far apart, then 429. */
export const PRECHECK_BUSY_TRIES = 4;
export const PRECHECK_BUSY_WAIT_MS = 1_000;

export function precheckCallTimeoutMs(leaseTtlSeconds: number): number {
  return Math.min(PRECHECK_CALL_MAX_MS, leaseTtlSeconds * 1000 - AI_LEASE_MARGIN_MS);
}

export type PrecheckGate = 'ON' | 'DISABLED' | 'BUDGET_ZERO' | 'TIMEOUT_TOO_SHORT';

/** Whether a pre-check may be asked for at all: switched on, both capture ceilings above 0, the call deadline long enough. */
export function precheckGate(input: { enabled: boolean; captureBudgetMicroUsd: bigint; vendorBudgetMicroUsd: bigint; leaseTtlSeconds: number }): PrecheckGate {
  if (!input.enabled) return 'DISABLED';
  if (!(input.captureBudgetMicroUsd > 0n && input.vendorBudgetMicroUsd > 0n)) return 'BUDGET_ZERO';
  if (precheckCallTimeoutMs(input.leaseTtlSeconds) < PRECHECK_CALL_MIN_MS) return 'TIMEOUT_TOO_SHORT';
  return 'ON';
}

/** The start of the UTC day containing `now`: where the daily cap counts from. */
export const utcDayStart = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
/** Whole seconds from `now` to the next UTC midnight, at least 1: the `Retry-After` of the daily cap. */
export const secondsToNextUtcDay = (now: Date): number => Math.max(1, Math.ceil((utcDayStart(now).getTime() + 86_400_000 - now.getTime()) / 1000));

// ------------------------------------------------------------------------------------------------------------- size check

/** Beyond 20 % apart (on a log scale) the declared size does not fit the photo; from 12 % it is not certain either way. */
export const PRECHECK_SIZE_MISMATCH = 1.2;
export const PRECHECK_SIZE_UNSURE = 1.12;

/**
 * Whether the answer holds a reading of the front face to compare a size with: the first photo is frontal, its slot is FRONT
 * (the two must agree), and there is a ratio.
 */
export function precheckFrontRead(read: Pick<StoredPrecheck, 'frontal' | 'frontRatio' | 'photoSlots'>): boolean {
  return read.frontal === true && read.photoSlots[0] === 'FRONT' && read.frontRatio !== null && read.frontRatio > 0;
}

/** The declared size, in any one unit. */
export interface DeclaredSize { width: number; depth: number; height: number }

/**
 * OC-08 part 2 "Size check, in code". The model only read the front face's width over height; this compares it with the
 * declared size on a log scale, against both width over height and depth over height (vendors swap them) and takes the
 * nearer: beyond 20 % is MISMATCH, between 12 and 20 % is UNKNOWN, within 12 % is OK. Without a reading (`precheckFrontRead`)
 * or with a declared size that is not three positive numbers it is UNKNOWN: nothing was compared.
 */
export function precheckSizeVerdict(read: Pick<StoredPrecheck, 'frontal' | 'frontRatio' | 'photoSlots'>, declared: DeclaredSize): CaptureSizeVerdict {
  if (!precheckFrontRead(read)) return 'UNKNOWN';
  const sides = [declared.width, declared.depth, declared.height];
  if (!sides.every((side) => Number.isFinite(side) && side > 0)) return 'UNKNOWN';
  const apart = Math.min(...[declared.width / declared.height, declared.depth / declared.height].map((ratio) => Math.abs(Math.log(read.frontRatio! / ratio))));
  // A hair of tolerance so that a ratio exactly on a limit (1.2 times) falls on the milder side whatever the rounding.
  if (apart > Math.log(PRECHECK_SIZE_MISMATCH) + 1e-9) return 'MISMATCH';
  return apart > Math.log(PRECHECK_SIZE_UNSURE) + 1e-9 ? 'UNKNOWN' : 'OK';
}

// ------------------------------------------------------------------------------------------------------------ route rule

/**
 * OC-00 rule 17 and the reflective rule (§5), owner's answer of 2026-11-14: a scan blocker, or a main surface that reflects,
 * makes the proposal the photo route and sets `scanWarning`. It is a warning: the client keeps the scan button and asks for a
 * "scan anyway" confirm; nothing on the server refuses a scan because of it. Otherwise the proposal is the model's own route.
 */
export function precheckRoute(read: Pick<StoredPrecheck, 'route' | 'blockers' | 'reflective'>): { route: CaptureRoute; scanWarning: boolean } {
  const scanWarning = read.blockers.length > 0 || read.reflective === 'MAIN_SURFACE';
  return { route: scanWarning ? 'PHOTO' : read.route, scanWarning };
}

// ---------------------------------------------------------------------------------------------------------------- advice

/**
 * The advice of one pre-check, built by code: `USE_PHOTO_ROUTE` when the proposal is the photo route, `CHECK_SIZE` when the
 * declared size does not fit the photo, `PHOTO_NOT_FRONTAL` when the size was not compared because the first of the vendor's
 * own photos gave no reading of the front (`frontRead` false: not frontal, not sorted as FRONT, or no ratio), so the vendor
 * knows why. It is not said of scan frames (nobody aims those) nor when the answer did not say whether the photo is frontal.
 * Then the conditions the model saw. Each code once, in that order.
 */
export function precheckAdvice(input: {
  route: CaptureRoute; size: CaptureSizeVerdict; frontal: boolean | null; frontRead: boolean; source: PrecheckSource; conditions: readonly CapturePrecheckConditionCode[];
}):
{ code: CaptureAdviceCode; params: Record<string, never> }[] {
  const codes: CaptureAdviceCode[] = [];
  if (input.route === 'PHOTO') codes.push('USE_PHOTO_ROUTE');
  if (input.size === 'MISMATCH') codes.push('CHECK_SIZE');
  if (input.frontal !== null && !input.frontRead && input.source === 'PHOTOS') codes.push('PHOTO_NOT_FRONTAL');
  for (const code of input.conditions) if (!codes.includes(code)) codes.push(code);
  return codes.map((code) => ({ code, params: {} }));
}

// ------------------------------------------------------------------------------------------------------------ projection

/** A stored pre-check as the store returns it: the columns of `capture_prechecks` the projection reads. */
export interface PrecheckRow {
  id: string | null;
  source: string;
  route: string;
  complexity: string | null;
  reflective: string | null;
  blockers: unknown;
  frontal: boolean | null;
  frontRatio: number | null;
  conditions: unknown;
  photoSlots: unknown;
  createdAt: Date;
}

/**
 * What a vendor gets of a pre-check. Codes and booleans only: no ratio, no model name, no cost, no prompt version. `route` is
 * a proposal and `scanWarning` a warning; neither locks anything. `complexity` and `reflective` are stored for the build job
 * (OC-10) and not sent: a vendor has no use for them.
 */
export interface VendorPrecheck {
  /** Null when the answer could not be stored (it is still returned: a pre-check never blocks a shoot). */
  id: string | null;
  createdAt: string;
  source: PrecheckSource;
  route: CaptureRoute;
  /** True when a scan of this product is expected to fail: show the warning, propose photos, keep "scan anyway". */
  scanWarning: boolean;
  blockers: CaptureScanBlocker[];
  /** The declared size against the first photo, compared now (so a corrected size is seen at the next read). */
  size: CaptureSizeVerdict;
  advice: { code: CaptureAdviceCode; params: Record<string, never> }[];
  photos: {
    /** One entry per photo sent, in order: the photo slot it shows (OC-10a's names), or null. */
    slots: (CapturePhotoSlot | null)[];
    /**
     * Of these one or two photos only: the photo route's required views that none of them shows; each inner list is satisfied
     * by any one of its slots. It says nothing about photos the vendor took earlier: what a whole photo set lacks is the
     * photo-set route's answer (OC-10a).
     */
    missingFromThese: CapturePhotoSlot[][];
  };
}

const member = <T extends string>(list: readonly T[], value: unknown): T | null => (typeof value === 'string' && (list as readonly string[]).includes(value) ? value as T : null);

/** A stored row read back into `StoredPrecheck`, field by field from the lists; null when its route is not one of them. */
export function storedPrecheckOf(row: PrecheckRow): StoredPrecheck | null {
  const route = captureRouteOf(row.route);
  if (!route) return null;
  const frontal = typeof row.frontal === 'boolean' ? row.frontal : null;
  const slots = Array.isArray(row.photoSlots) ? row.photoSlots.slice(0, PRECHECK_MAX_PHOTOS) : [];
  return {
    route,
    complexity: member(CAPTURE_COMPLEXITIES, row.complexity),
    reflective: member(CAPTURE_REFLECTIVE, row.reflective),
    blockers: captureScanBlockersOf(row.blockers),
    frontal,
    frontRatio: frontal === true && slots[0] === 'FRONT' && typeof row.frontRatio === 'number' && Number.isFinite(row.frontRatio) ? row.frontRatio : null,
    conditions: (Array.isArray(row.conditions) ? row.conditions : [])
      .map((code) => member(CAPTURE_PRECHECK_CONDITION_CODES, code))
      .filter((code, index, all): code is CapturePrecheckConditionCode => code !== null && all.indexOf(code) === index),
    photoSlots: slots.map((slot) => member(CAPTURE_PRECHECK_PHOTO_SLOTS, slot)),
  };
}

/** The vendor's view of one stored pre-check, with the product's size as it is declared now. Null for a row it cannot read. */
export function vendorPrecheck(row: PrecheckRow, declared: DeclaredSize): VendorPrecheck | null {
  const read = storedPrecheckOf(row);
  if (!read) return null;
  const source: PrecheckSource = row.source === 'SCAN_FRAMES' ? 'SCAN_FRAMES' : 'PHOTOS';
  const { route, scanWarning } = precheckRoute(read);
  const size = precheckSizeVerdict(read, declared);
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    source,
    route,
    scanWarning,
    blockers: read.blockers,
    size,
    advice: precheckAdvice({ route, size, frontal: read.frontal, frontRead: precheckFrontRead(read), source, conditions: read.conditions }),
    photos: { slots: read.photoSlots, missingFromThese: missingPhotoSlots(capturePhotoSlotsOf(read.photoSlots)) },
  };
}

// ---------------------------------------------------------------------------------------------------------- admin history

/** A stored pre-check with the two columns only an admin reads. */
export interface AdminPrecheckRow extends PrecheckRow {
  promptVersion: string;
  model: string;
}

/** Bounds of the admin history (`GET admin/products/:productId/capture-prechecks`). */
export const PRECHECK_HISTORY_DEFAULT = 20;
export const PRECHECK_HISTORY_MAX = 50;

/**
 * OC-09 A3: one pre-check as an admin reads it. `read` is what the model said of the photos, as stored; `vendor` is what the
 * vendor is told of it: the vendor projection itself (`vendorPrecheck`), so the two can never differ. Both follow the size
 * declared now (the vendor's own read does too): `size` and the size advice are today's verdict, not the one of the day the
 * check ran. `declaredRatios` are the two figures `frontRatio` is compared with. A row whose route is not one of the list
 * (it cannot be read back) keeps its place with `read` and `vendor` null.
 */
export interface AdminPrecheck {
  id: string | null;
  createdAt: string;
  /** The stored source, or null when it is not one of the list: never a default. */
  source: PrecheckSource | null;
  promptVersion: string;
  model: string;
  read: StoredPrecheck | null;
  vendor: VendorPrecheck | null;
  /** The declared width over height and depth over height, as compared now; null when the declared size is not three positive numbers. */
  declaredRatios: { widthOverHeight: number; depthOverHeight: number } | null;
}

export function adminPrecheck(row: AdminPrecheckRow, declared: DeclaredSize): AdminPrecheck {
  const sides = [declared.width, declared.depth, declared.height];
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    source: member(PRECHECK_SOURCES, row.source),
    promptVersion: row.promptVersion,
    model: row.model,
    read: storedPrecheckOf(row),
    vendor: vendorPrecheck(row, declared),
    declaredRatios: sides.every((side) => Number.isFinite(side) && side > 0)
      ? { widthOverHeight: declared.width / declared.height, depthOverHeight: declared.depth / declared.height } : null,
  };
}

// --------------------------------------------------------------------------------------------------------------- message

/** The one user message: each photo after its label, then the task. No cache flag: every pre-check is its own photos. */
export function precheckMessage(photos: readonly Buffer[], source: PrecheckSource, task: string): AiInputMessage {
  const content: ({ type: 'text'; text: string } | AiImageBlock)[] = [];
  photos.forEach((photo, index) => content.push(
    { type: 'text', text: precheckPhotoLabel(index + 1, photos.length, source) },
    { type: 'image', mediaType: 'image/jpeg', data: photo.toString('base64') },
  ));
  content.push({ type: 'text', text: task });
  return { role: 'user', content };
}
