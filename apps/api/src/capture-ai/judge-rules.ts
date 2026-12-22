import { createHash } from 'node:crypto';
import { AiError, type AiErrorCode } from '../ai/ai.errors';
import type { AiImageBlock, AiInputMessage } from '../ai/ai.types';
import type { EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { reviewManifestEntries, type ReviewEntry } from '../storage/review-keys';
import type { JudgeView } from './codes';
import type { JudgeKind, JudgeRenderPhase } from './judge-images';
import { judgeFrameLabel, judgeRenderLabel, JUDGE_PROMPT_VERSION, type JudgeScanFacts } from './judge-prompt';
import { JUDGE_SCHEMA_VERSION } from './judge-schema';

/**
 * OC-08 08b-1: the decisions of the capture judge's runner, as pure functions of what the database and the evidence service
 * returned, so each rule of the spec ("Enrolment", "One judgement per lineage", "Claim and run", "Failures") is tested on its own.
 * The runner (`capture-judge.runner.ts`) and the service (`capture-judge.service.ts`) only fetch, call these and write.
 */

/** The runner's timer. */
export const JUDGE_TICK_MS = 15_000;
/** Rows claimed in one run at most; the rest waits for the next tick. */
export const JUDGE_ROWS_PER_RUN = 5;
/** A claimed row's lease (literal in the claim): longer than the call (at most 100 s) plus reading its images. */
export const JUDGE_ROW_LEASE_SECONDS = 300;
/** The call's deadline: `min(100 s, lease TTL - 5 s)`; the runner does not start when that is under 60 s. */
export const JUDGE_CALL_MAX_MS = 100_000;
export const JUDGE_CALL_MIN_MS = 60_000;
const AI_LEASE_MARGIN_MS = 5_000;
/** Daily caps per UTC day: AUTO judgements per vendor and per product (the rest wait), admin re-judges per asset. */
export const JUDGE_VENDOR_DAILY = 10;
export const JUDGE_PRODUCT_DAILY = 3;
export const JUDGE_ADMIN_DAILY_PER_ASSET = 3;
/** A root whose repair child is still processing is released for 2 minutes, for at most 20 minutes from its enrolment. */
export const JUDGE_CHILD_WAIT_MS = 2 * 60_000;
export const JUDGE_CHILD_WAIT_LIMIT_MS = 20 * 60_000;
/** The failure table's delays and pauses. */
export const JUDGE_BUDGET_RETRY_MS = 6 * 60 * 60_000;
export const JUDGE_BUDGET_PAUSE_MS = 10 * 60_000;
export const JUDGE_BUSY_RETRY_MS = 60_000;
export const JUDGE_TRANSIENT_RETRY_MS = 15 * 60_000;
export const JUDGE_TRANSIENT_PAUSE_MS = 15 * 60_000;
export const JUDGE_CONFIG_PAUSE_MS = 30 * 60_000;
/** Consecutive transient pauses double, from 15 minutes up to this; only a successful call starts them at 15 minutes again. */
export const JUDGE_TRANSIENT_PAUSE_MAX_MS = 6 * 60 * 60_000;
/** A row held by a passing condition (vendor not approved for now, product deleted for now, asset back in processing). */
export const JUDGE_HOLD_RETRY_MS = 6 * 60 * 60_000;
/** The failure code of a row deferred to the next UTC month because its vendor's own capture ceiling would be crossed. */
export const JUDGE_VENDOR_BUDGET_CODE = 'VENDOR_BUDGET';

/** The pause after the `n`th consecutive transient streak (n from 0): 15 min, 30 min, 1 h, ... at most 6 h. */
export function judgeTransientPauseMs(n: number): number {
  return Math.min(JUDGE_TRANSIENT_PAUSE_MAX_MS, JUDGE_TRANSIENT_PAUSE_MS * 2 ** Math.min(Math.max(0, n), 16));
}
/** A row is billed at most this many times. */
export const JUDGE_MAX_ATTEMPTS = 2;

export function judgeCallTimeoutMs(leaseTtlSeconds: number): number {
  return Math.min(JUDGE_CALL_MAX_MS, leaseTtlSeconds * 1000 - AI_LEASE_MARGIN_MS);
}

export type JudgeGate = 'ON' | 'DISABLED' | 'BUDGET_ZERO' | 'NO_REVIEW_STORAGE' | 'NO_EVIDENCE_STORAGE' | 'TIMEOUT_TOO_SHORT';

/** Whether anything may be enrolled or claimed. Budget and switch are not skips: while either says no, PENDING rows wait. */
export function judgeGate(input: {
  enabled: boolean; captureBudgetMicroUsd: bigint; vendorBudgetMicroUsd: bigint; reviewStorage: boolean; evidenceStorage: boolean; leaseTtlSeconds: number;
}): JudgeGate {
  if (!input.enabled) return 'DISABLED';
  if (!(input.captureBudgetMicroUsd > 0n && input.vendorBudgetMicroUsd > 0n)) return 'BUDGET_ZERO';
  if (judgeCallTimeoutMs(input.leaseTtlSeconds) < JUDGE_CALL_MIN_MS) return 'TIMEOUT_TOO_SHORT';
  if (!input.reviewStorage) return 'NO_REVIEW_STORAGE';
  if (!input.evidenceStorage) return 'NO_EVIDENCE_STORAGE';
  return 'ON';
}

// ---------------------------------------------------------------------------------------------------------------- lineage

/** A `VendorProfile.id` as `AiClient` accepts it (uuid v7, canonical). Any other id would fail every call as a request error. */
const VENDOR_PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PROCESSING = ['PENDING', 'CONVERTING', 'VALIDATING'];

export interface JudgeAssetFacts {
  id: string;
  status: string;
  tier: string;
  repairSourceAssetId: string | null;
  repairMetadata: unknown;
  /** Set by an admin's approval or rejection (the worker never sets it). */
  reviewedById: string | null;
  productId: string;
  productKind: string;
  productDeleted: boolean;
  productName: string;
  /** The declared size, in metres (as `products` stores it). */
  width: number;
  depth: number;
  height: number;
  categoryId: string;
  categoryName: string;
  vendorId: string | null;
  vendorStatus: string | null;
}

export interface JudgeLineage {
  asset: JudgeAssetFacts;
  /** The repair children of the asset when it is a root; empty for a child. */
  children: { id: string; status: string; repairSourceAssetId: string | null; repairMetadata: unknown }[];
  /**
   * OC-11 slice 2a (R7.4): the lineage's refinement run is not DONE and its wait (its deadline + 10 minutes, the worker
   * sweep's line) is not over. Computed by the database against now() (`CaptureJudgeStore.lineage`), so neither the API's
   * clock nor the session's time zone matters; absent or false when no run is active.
   */
  refineWaiting?: boolean;
}

export type JudgeSkipReason = 'ASSET_DECIDED' | 'NOT_REVIEWABLE' | 'EVIDENCE_GONE' | 'SUPERSEDED';

export type JudgeTarget =
  | { kind: 'judge'; judgeKind: JudgeKind; renders: { before: ReviewEntry[] | null; after: ReviewEntry[] | null } }
  | { kind: 'skip'; reason: JudgeSkipReason }
  | { kind: 'hold'; reason: 'NOT_REVIEWABLE' }
  | { kind: 'wait' };

/**
 * What to do with one asset, from its lineage. Used at enrolment (no `childWaitOver`: a root whose child still processes is not
 * enrolled) and after a claim (with the claim's `childWaitOver`, computed by the database: the root waits, then after 20 minutes
 * from its enrolment is judged alone).
 *
 *  - approved, or rejected by an admin: ASSET_DECIDED (an approved repair child decides its root too);
 *  - what cannot come back: rejected by the worker or failed, not a vendor scan, not an object (a product's kind is immutable),
 *    a vendor id the client would refuse, no review bucket, or no valid manifest of the renders it needs (a root its `before`,
 *    a child its `after`): NOT_REVIEWABLE, terminal;
 *  - what may pass (owner review of 08b-1, m8): the vendor not approved now, the product deleted now, the asset back in
 *    processing: `hold` (the runner tries again later, without counting the attempt, until the evidence set is gone);
 *  - a root whose repair child is in review with an `after` manifest: SUPERSEDED (the child is judged, before and after in one
 *    call); a root whose child is still processing: wait; a root with no child, or whose child failed or was rejected: judged alone.
 *  - OC-11 slice 2a (R7.4.3): a root whose refined child (`repair_metadata.refine.state` REFINED) is in review WITHOUT an
 *    `after` manifest (FINALISE could not render it): SUPERSEDED as well. The refined child is the final model; the root is not
 *    judged as if it were, and the child cannot be judged without its after views, so the lineage has no AI judgement and the
 *    gate does not hold it (every failure of the judge lets a scan through); the admin reviews it as before the judge.
 */
export function judgeTarget(lineage: JudgeLineage, options: { reviewStorage: boolean; childWaitOver?: boolean }): JudgeTarget {
  const asset = lineage.asset;
  if (asset.status === 'VALIDATED' || (asset.status === 'REJECTED' && asset.reviewedById !== null)) return { kind: 'skip', reason: 'ASSET_DECIDED' };
  const processing = PROCESSING.includes(asset.status);
  if ((asset.status !== 'ADMIN_REVIEW' && !processing) || asset.tier !== 'TIER3_VENDOR_SCAN' || asset.productKind !== 'OBJECT'
    || !VENDOR_PROFILE_ID.test(asset.vendorId ?? '') || !options.reviewStorage) {
    return { kind: 'skip', reason: 'NOT_REVIEWABLE' };
  }
  if (processing || asset.productDeleted || asset.vendorStatus !== 'APPROVED') return { kind: 'hold', reason: 'NOT_REVIEWABLE' };
  if (asset.repairSourceAssetId !== null) {
    const after = reviewManifestEntries(asset, 'after');
    if (!after) return { kind: 'skip', reason: 'NOT_REVIEWABLE' };
    return { kind: 'judge', judgeKind: 'CHILD', renders: { before: reviewManifestEntries(asset, 'before'), after } };
  }
  const before = reviewManifestEntries(asset, 'before');
  if (!before) return { kind: 'skip', reason: 'NOT_REVIEWABLE' };
  const children = lineage.children.filter((child) => child.repairSourceAssetId === asset.id);
  if (children.some((child) => child.status === 'VALIDATED')) return { kind: 'skip', reason: 'ASSET_DECIDED' };
  if (children.some((child) => child.status === 'ADMIN_REVIEW' && (reviewManifestEntries(child, 'after') || refinedChild(child)))) {
    return { kind: 'skip', reason: 'SUPERSEDED' };
  }
  if (children.some((child) => PROCESSING.includes(child.status))) {
    // OC-11 slice 2a (R7.4): a refined child is the final model; the root is not judged while its run lasts (up to its deadline
    // + 10 minutes), whatever the 20 minutes of `childWaitOver` say. After that the root is judged alone, as before.
    if (lineage.refineWaiting === true || options.childWaitOver !== true) return { kind: 'wait' };
  }
  return { kind: 'judge', judgeKind: 'ROOT', renders: { before, after: null } };
}

/** OC-11 slice 2a: a child carrying the refined model (FINALISE wrote `refine.state = REFINED`). */
function refinedChild(child: { repairMetadata: unknown }): boolean {
  const refine = (child.repairMetadata as { refine?: { state?: unknown } } | null | undefined)?.refine;
  return refine?.state === 'REFINED';
}

/**
 * The evidence set a judgement may use. At enrolment (no `wanted`): the newest live set. After a claim: the row's own set, if
 * it is still live. Either way only a set whose consent version reaches the policy's current `required` version of
 * OBJECT_CAPTURE (security review of 08a): a set below it is never enrolled, read or sent (EVIDENCE_GONE).
 */
export function judgeEvidence(sets: readonly EvidenceSet[], requiredConsentVersion: number, wanted?: string | null): EvidenceSet | null {
  const set = wanted === undefined ? sets[0] : sets.find((candidate) => candidate.id === wanted);
  if (!set || !Number.isInteger(requiredConsentVersion) || set.consentVersion < requiredConsentVersion) return null;
  if (set.frames.length === 0 || set.frames.length !== set.frameCount) return null;
  return set;
}

/** The AUTO caps of one UTC day (rows enrolled today and not skipped). */
export function underDailyCaps(today: { vendor: number; product: number }): boolean {
  return today.vendor < JUDGE_VENDOR_DAILY && today.product < JUDGE_PRODUCT_DAILY;
}

/** The ADMIN cap: re-judges of one asset asked for today and not skipped. */
export function underAdminCap(today: number): boolean {
  return today < JUDGE_ADMIN_DAILY_PER_ASSET;
}

// ---------------------------------------------------------------------------------------------------------------- inputs

/**
 * The fingerprint of what one call sees, stored with the judgement: prompt and schema version, model id, evidence id, the
 * chosen frames' sha256 in the order sent, the renders' sha256 in view order (before, then after), the declared size in mm,
 * the product's name and its category id. Built from an array, so the order is part of it and no key order can vary.
 */
export function judgeInputsHash(input: {
  model: string; evidenceId: string; frameSha256: readonly string[]; renderSha256: readonly string[];
  sizeMm: readonly [number, number, number]; name: string; categoryId: string;
  /** OC-07 07e: the task's facts about the sides that were shot; part of what the call sees. */
  scan?: JudgeScanFacts;
}): string {
  const closed = input.scan?.closedSide;
  const facts = [
    JUDGE_PROMPT_VERSION, JUDGE_SCHEMA_VERSION, input.model, input.evidenceId, [...input.frameSha256], [...input.renderSha256],
    [...input.sizeMm], input.name, input.categoryId,
    [input.scan?.backPanel === true, closed ? [closed.phoneNoScanPass, closed.fileSignals, closed.view] : null],
  ];
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

/** Metres (as stored) to whole millimetres (as the prompt says them). */
export const sizeMm = (asset: Pick<JudgeAssetFacts, 'width' | 'depth' | 'height'>): [number, number, number] =>
  [asset.width, asset.depth, asset.height].map((metres) => Math.round(metres * 1000)) as [number, number, number];

/** The one user message: each frame after its label, then each render after its label, then the task. No cache flag. */
export function judgeMessage(
  kind: JudgeKind,
  frames: readonly Buffer[],
  renders: readonly { phase: JudgeRenderPhase; view: JudgeView; data: Buffer }[],
  task: string,
): AiInputMessage {
  const content: ({ type: 'text'; text: string } | AiImageBlock)[] = [];
  frames.forEach((frame, i) => content.push(
    { type: 'text', text: judgeFrameLabel(i + 1, frames.length) },
    { type: 'image', mediaType: 'image/jpeg', data: frame.toString('base64') },
  ));
  for (const render of renders) {
    content.push({ type: 'text', text: judgeRenderLabel(kind, render.phase, render.view) }, { type: 'image', mediaType: 'image/png', data: render.data.toString('base64') });
  }
  content.push({ type: 'text', text: task });
  return { role: 'user', content };
}

// ---------------------------------------------------------------------------------------------------------------- failures

/**
 * OC-08 "Failures", one row per `AiErrorCode` (a new code fails to compile until it has one):
 *  - `delay`: stays PENDING, the attempt is not counted (nothing was billed), next attempt after `afterMs`; `pauseMs` pauses
 *    the runner (budget: 6 h and a 10 minute pause);
 *  - `retry`: timeout, 5xx, broken stream, abort: one more attempt after 15 minutes, then FAILED; two in a row across rows
 *    pause the runner for 15 minutes;
 *  - `fail`: FAILED without retry (refusal, truncation, invalid output); with `pauseMs` when it is configuration (auth,
 *    unpriced model, invalid request, 400).
 */
export type JudgeFailure = { action: 'delay'; afterMs: number; pauseMs?: number } | { action: 'retry' } | { action: 'fail'; pauseMs?: number };

const RETRY: JudgeFailure = { action: 'retry' };
const CONFIGURATION: JudgeFailure = { action: 'fail', pauseMs: JUDGE_CONFIG_PAUSE_MS };

export const JUDGE_FAILURES = {
  AI_BUDGET_EXCEEDED: { action: 'delay', afterMs: JUDGE_BUDGET_RETRY_MS, pauseMs: JUDGE_BUDGET_PAUSE_MS },
  AI_BUSY: { action: 'delay', afterMs: JUDGE_BUSY_RETRY_MS },
  AI_RATE_LIMITED: { action: 'delay', afterMs: JUDGE_BUSY_RETRY_MS },
  AI_TIMEOUT: RETRY,
  AI_UNAVAILABLE: RETRY,
  AI_ABORTED: RETRY,
  // An unmapped provider answer (a 404, a 409): booked at its worst case like a 5xx, so it gets the same single retry.
  AI_PROVIDER_ERROR: RETRY,
  // The ledger could not be read or written: the database, not the scan.
  AI_ACCOUNTING_FAILED: RETRY,
  AI_REFUSAL: { action: 'fail' },
  AI_MAX_TOKENS: { action: 'fail' },
  AI_INVALID_OUTPUT: { action: 'fail' },
  // This scan's images are too large for a call; nothing about the setup.
  AI_INPUT_TOO_LARGE: { action: 'fail' },
  AI_PROVIDER_AUTH: CONFIGURATION,
  AI_MODEL_UNPRICED: CONFIGURATION,
  AI_REQUEST_INVALID: CONFIGURATION,
  AI_PROVIDER_REQUEST: CONFIGURATION,
  AI_NOT_CONFIGURED: CONFIGURATION,
  AI_SLOT_INVALID: CONFIGURATION,
} as const satisfies Record<AiErrorCode, JudgeFailure>;

/** The table's row for a thrown value. Anything that is not an `AiError` is treated as a transient fault. */
export function judgeFailureOf(error: unknown): { code: string; failure: JudgeFailure } {
  if (!(error instanceof AiError)) return { code: 'INTERNAL', failure: RETRY };
  const failure: JudgeFailure = JUDGE_FAILURES[error.code];
  if (error.code === 'AI_RATE_LIMITED' && error.retryAfterSeconds !== undefined && failure.action === 'delay') {
    return { code: error.code, failure: { action: 'delay', afterMs: Math.max(JUDGE_BUSY_RETRY_MS, error.retryAfterSeconds * 1000) } };
  }
  return { code: error.code, failure };
}

/** What a failure does to the claimed row, given its attempt count after the claim (1 or 2). */
export type JudgeRowChange =
  | { kind: 'release'; countAttempt: boolean; afterMs: number; code: string }
  | { kind: 'fail'; code: string };

export function judgeRowChange(code: string, failure: JudgeFailure, attempts: number): JudgeRowChange {
  if (failure.action === 'delay') return { kind: 'release', countAttempt: false, afterMs: failure.afterMs, code };
  if (failure.action === 'fail' || attempts >= JUDGE_MAX_ATTEMPTS) return { kind: 'fail', code };
  return { kind: 'release', countAttempt: true, afterMs: JUDGE_TRANSIENT_RETRY_MS, code };
}
