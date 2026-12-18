import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { PhotoModelDb } from './run-store';
import type { PhotoModelEngine, PhotoModelRoundOrigin } from './run-state';

/**
 * OC-17 part B4 (spec §4, §13): the credits port of a photo model round.
 *
 * Launch costs (owner, 2026-12-13/14), in main's scan-credit unit where a product scan costs 10: a first round (the "build
 * my model" start) costs 10 on FAST and 20 on DETAILED; the first revision of a run is free and every later revision costs 5,
 * on both engines. A revision is a CORRECTION round or (owner, 2026-12-14, part A5) an ANSWER round (FAST only: a DETAILED
 * run asks no questions); the two share one counter, so "the first revision free" is the first CORRECTION or ANSWER round.
 * PHOTOS_ADDED rounds cost nothing: photos added to a set are not a new model. A revision is free while the run has no READY
 * version made by a CORRECTION or ANSWER round, so a revision that ended without a version (refunded) never used the free one.
 *
 * On this branch the port is `NoCharge`: it allows every charge and only logs what would have been charged. The real
 * adapter (`ScanCreditsCharge`, part P0b, after the merge with main) wraps main's `VendorScanCreditsService.spend/refund`
 * with the kinds below added to main's CHECK-held `VENDOR_SCAN_KINDS`, at the costs below.
 */
export const PHOTO_MODEL_CREDIT_COST = { FAST: 10, DETAILED: 20, REVISION: 5, FIRST_REVISION: 0 } as const;

/** The kind of a charge, named as main's `VENDOR_SCAN_KINDS` will name it (P0b). */
export type PhotoModelChargeKind = 'photo_model_fast' | 'photo_model_detailed' | 'photo_model_revision';

export interface PhotoModelChargeRequest {
  kind: PhotoModelChargeKind;
  /** `pm-<runId>-<roundId>`: one charge per round. Repeated, it is never charged twice (main's `spend` contract). */
  operationKey: string;
  /** The credits, from `photoModelRoundCost`; always above zero (a free round is not charged at all). */
  credits: number;
}

/**
 * The port. Both calls run in the caller's transaction (`db`): the charge commits with the round it pays for, the refund
 * with the statement that ended the round. Contract for every adapter:
 *  - `charge` with a key already charged and not refunded answers OK without charging again;
 *  - `charge` that cannot be paid answers EXHAUSTED and writes nothing;
 *  - `refund` of a key never charged, or already refunded, changes nothing.
 */
export interface PhotoModelCharge {
  charge(vendorId: string, request: PhotoModelChargeRequest, db: PhotoModelDb): Promise<'OK' | 'EXHAUSTED'>;
  refund(vendorId: string, operationKey: string, db: PhotoModelDb): Promise<void>;
}

export const PHOTO_MODEL_CHARGE = Symbol('PHOTO_MODEL_CHARGE');

/** The idempotency key of one round's charge. */
export const photoModelChargeKey = (runId: string, roundId: string): string => `pm-${runId}-${roundId}`;

/**
 * What a round costs. `priorRevisions` counts the run's earlier CORRECTION and ANSWER rounds that made a READY version (for a
 * CORRECTION round only). Null: the round is free and nothing is charged.
 */
export function photoModelRoundCost(
  round: { origin: PhotoModelRoundOrigin; engine: PhotoModelEngine; priorRevisions?: number },
): { kind: PhotoModelChargeKind; credits: number } | null {
  if (round.origin === 'FIRST') {
    return round.engine === 'DETAILED'
      ? { kind: 'photo_model_detailed', credits: PHOTO_MODEL_CREDIT_COST.DETAILED }
      : { kind: 'photo_model_fast', credits: PHOTO_MODEL_CREDIT_COST.FAST };
  }
  // Owner 2026-12-14: an ANSWER round is a revision too (one shared counter); PHOTOS_ADDED stays free.
  if (round.origin !== 'CORRECTION' && round.origin !== 'ANSWER') return null;
  const credits = (round.priorRevisions ?? 0) > 0 ? PHOTO_MODEL_CREDIT_COST.REVISION : PHOTO_MODEL_CREDIT_COST.FIRST_REVISION;
  return credits > 0 ? { kind: 'photo_model_revision', credits } : null;
}

/**
 * Thrown inside a queueing transaction whose charge answered EXHAUSTED, so that everything the transaction wrote is rolled
 * back (the run row of a start is inserted before it is charged, so a refused CONFLICT or NO_SET is never charged).
 */
export class PhotoModelCreditsExhausted extends Error {
  constructor(readonly credits: number) {
    super('VENDOR_SCAN_CREDITS_EXHAUSTED');
    this.name = 'PhotoModelCreditsExhausted';
  }
}

/**
 * The refusal the vendor sees: main's `VendorScanCreditsExhaustedException` code and sentence (403
 * VENDOR_SCAN_CREDITS_EXHAUSTED, "Your scan credits are used up for now."). P0b replaces it with main's own exception,
 * which also carries `balance`.
 */
export class PhotoModelCreditsExhaustedException extends ForbiddenException {
  constructor(needed: number) {
    super({ code: 'VENDOR_SCAN_CREDITS_EXHAUSTED', needed, message: 'Your scan credits are used up for now.' });
  }
}

/** The adapter of this branch: every charge is allowed; the would-be charge and refund are logged. */
@Injectable()
export class NoCharge implements PhotoModelCharge {
  private readonly log = new Logger('PhotoModelCharge');

  async charge(vendorId: string, request: PhotoModelChargeRequest): Promise<'OK'> {
    this.log.log(`Photo model: would charge vendor ${vendorId} ${request.credits} credits (${request.kind}, ${request.operationKey}); no charge on this branch.`);
    return 'OK';
  }

  async refund(vendorId: string, operationKey: string): Promise<void> {
    this.log.log(`Photo model: would refund vendor ${vendorId} the charge ${operationKey}, if any; no charge on this branch.`);
  }
}
