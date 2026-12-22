import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { VENDOR_SCAN_COSTS } from '../billing/catalogue';
import { VendorScanCreditsExhaustedException, VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import type { Prisma } from '../generated/prisma/client';
import type { PhotoModelDb } from './run-store';
import type { PhotoModelEngine, PhotoModelRoundOrigin } from './run-state';
import type { AgentTierName } from './agent-tier';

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
 * OC-36: the port is bound to `ScanCreditsCharge`, which wraps `VendorScanCreditsService.spend/refund`; the prices are the
 * catalogue's (`VENDOR_SCAN_COSTS`), so what is asked for and what is taken cannot differ. `NoCharge` is for tests.
 */
export const PHOTO_MODEL_CREDIT_COST = {
  FAST: VENDOR_SCAN_COSTS.photo_model_fast, DETAILED: VENDOR_SCAN_COSTS.photo_model_detailed, REVISION: VENDOR_SCAN_COSTS.photo_model_revision, FIRST_REVISION: 0,
} as const;

/**
 * OC-29 decision 3 (owner, 2026-12-21): a DETAILED first round is priced by its product class (the classifier's tier, the
 * row its budget comes from). Only the shape is here: the amounts are the owner's to set, and until then every class costs
 * today's `PHOTO_MODEL_CREDIT_COST.DETAILED`, so nothing changes. Nothing reads it yet: the round is charged at its start
 * (`run-store.enrol`), before CLASSIFY knows the class, so a class price needs a second charge or a refund of the difference
 * after CLASSIFY, and a charge there that cannot be paid must not stop the round (the owner's condition). The options are in
 * spec OC-29 §8.3; the owner chooses one before this is wired.
 */
export const PHOTO_MODEL_DETAILED_TIER_CREDITS: Readonly<Record<AgentTierName, number>> = { SIMPLE: 20, MODERATE: 20, COMPLEX: 20 };

/**
 * OC-29 decision 3: what a classified DETAILED first round still owes over what its start charged (`charged`), or is owed
 * back: `{ more }` above zero, `{ back }` above zero, or null when they are equal. Pure: who charges or refunds is §8.3's
 * choice.
 */
export function photoModelTierDifference(tier: AgentTierName, charged: number = PHOTO_MODEL_CREDIT_COST.DETAILED): { more: number } | { back: number } | null {
  const price = PHOTO_MODEL_DETAILED_TIER_CREDITS[tier];
  return price > charged ? { more: price - charged } : price < charged ? { back: charged - price } : null;
}

/** The kind of a charge, one of `VENDOR_SCAN_KINDS`. */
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
 *  - `charge` that cannot be paid answers EXHAUSTED and takes nothing (the month's plan grant may have been written: it is due anyway);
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
 * VENDOR_SCAN_CREDITS_EXHAUSTED, "Your scan credits are used up for now."), without its `balance`.
 */
export class PhotoModelCreditsExhaustedException extends ForbiddenException {
  constructor(needed: number) {
    super({ code: 'VENDOR_SCAN_CREDITS_EXHAUSTED', needed, message: 'Your scan credits are used up for now.' });
  }
}

/**
 * OC-36: the vendor's scan credits. Both calls take the vendor's row lock inside the caller's transaction, so two starts at once
 * cannot spend the same credit (`PhotoModelDb` is the part of the transaction client the stores use; what they pass is the whole one).
 * Refused for want of credits: EXHAUSTED (the caller rolls its transaction back). Any other
 * refusal (a vendor that is not APPROVED, a key that was refunded) is thrown and rolls back too.
 */
@Injectable()
export class ScanCreditsCharge implements PhotoModelCharge {
  constructor(private readonly credits: VendorScanCreditsService) {}

  async charge(vendorId: string, request: PhotoModelChargeRequest, db: PhotoModelDb): Promise<'OK' | 'EXHAUSTED'> {
    if (request.credits !== this.credits.cost(request.kind)) throw new Error(`photo model charge ${request.kind}: asked ${request.credits}, the price is ${this.credits.cost(request.kind)}`);
    try {
      await this.credits.spend(vendorId, { kind: request.kind, operationKey: request.operationKey }, db as Prisma.TransactionClient);
      return 'OK';
    } catch (error) {
      if (error instanceof VendorScanCreditsExhaustedException) return 'EXHAUSTED';
      throw error;
    }
  }

  async refund(vendorId: string, operationKey: string, db: PhotoModelDb): Promise<void> {
    await this.credits.refund(vendorId, operationKey, db as Prisma.TransactionClient);
  }
}

/** For tests: every charge is allowed; the would-be charge and refund are logged. */
@Injectable()
export class NoCharge implements PhotoModelCharge {
  private readonly log = new Logger('PhotoModelCharge');

  async charge(vendorId: string, request: PhotoModelChargeRequest): Promise<'OK'> {
    this.log.log(`Photo model: would charge vendor ${vendorId} ${request.credits} credits (${request.kind}, ${request.operationKey}); no charge.`);
    return 'OK';
  }

  async refund(vendorId: string, operationKey: string): Promise<void> {
    this.log.log(`Photo model: would refund vendor ${vendorId} the charge ${operationKey}, if any; no charge.`);
  }
}
