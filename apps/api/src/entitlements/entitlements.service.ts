import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { PlanAudience, type Prisma, Role, SubscriptionStatus } from '../generated/prisma/client';
import { VENDOR_APPLICATION_PLAN } from '../bootstrap/plans';
import { isPanelDemoVendorSlug } from '../common/demo-vendors';
import { type AiMode, type CreditJob } from '../billing/catalogue';
import { type CreditBalance, CreditsService, type RefundQuote, type ResolvedPlan } from '../billing/credits.service';
import { assertSelfServePlan } from '../billing/plan-gate';
import { PrismaService } from '../prisma/prisma.service';
import { utcMonth, withUserLock } from './user-lock';

export { utcMonth } from './user-lock';

/** Every plan-gated action funnels through here (FR-SUB-14: enforced server-side at the point of action). */
export type UserAction =
  'room.create' | 'design.create' | 'design.place' | 'capture' | 'ai.room.draft' | 'building.create';
export type VendorAction = 'listing.activate';

export interface AiProposalContext {
  requestKey: string;
  /** SHA-256 of canonical validated input, computed by the server orchestration layer. */
  inputHash: string;
}

/** S6 §4.4: what a proposal is charged as (room_design for FULL_ROOM / PLACE_ONLY, product_suggestion for PICK_ONLY). */
export interface AiProposalCharge {
  job: CreditJob;
  mode: AiMode;
}

// eslint-disable-next-line no-control-regex -- U+0000 is exactly what JSONB rejects
const UNSAFE_JSONB_TEXT = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const jsonbSafe = (text: string): boolean => !UNSAFE_JSONB_TEXT.test(text);
type PlanRow = NonNullable<Awaited<ReturnType<PrismaService['planDefinition']['findFirst']>>>;

export interface QuotaLine {
  used: number;
  limit: number | null; // null = unlimited
}

export interface UserEntitlements {
  plan: { id: string; code: string; name: string; period: string };
  rooms: QuotaLine;
  designs: QuotaLine;
  placementsPerDesign: QuotaLine;
  /** S6 §4.5: placements across all of the user's designs. Only the limit for now (`used` is counted from S6-3 on). */
  placementsTotal: QuotaLine;
  captureEnabled: boolean;
  aiEnabled: boolean;
  /** S6 §4.3: the credit pool (plan bucket of this UTC month, promo, add-on). Zero for vendor and admin accounts. */
  credits: CreditBalance;
  /** S6 §4.1: the AI modes the user may choose explicitly (plan column). */
  modes: string[];
  /** AI-12 F5: distinct AI proposals the user may start per UTC day (plan column, admin-editable). */
  aiDailyAttempts: number;
  /** AI-12 F5: the user's UTC-month AI spend ceiling in US cents (plan column, admin-editable). */
  aiMonthlyCostCapCents: number;
  variantsEnabled: boolean;
}

/**
 * What a client sees of the entitlements: the hidden safety limits (`aiDailyAttempts`, `aiMonthlyCostCapCents`) stay
 * server-side (S6 §4.3: never shown; no client reads them). Used by `GET /users/me`, the plan switch and the admin grant.
 */
export type PublicUserEntitlements = Omit<UserEntitlements, 'aiDailyAttempts' | 'aiMonthlyCostCapCents'>;
export function publicEntitlements<T extends UserEntitlements>(ent: T): Omit<T, 'aiDailyAttempts' | 'aiMonthlyCostCapCents'> {
  const { aiDailyAttempts: _attempts, aiMonthlyCostCapCents: _cap, ...rest } = ent;
  return rest;
}

export interface UserPlanChange {
  from: { id: string; code: string };
  to: { id: string; code: string };
  refundQuote: RefundQuote | null;
}

export interface VendorPlanChange {
  from: { id: string; code: string };
  to: { id: string; code: string };
}

export interface VendorEntitlements {
  plan: { id: string; code: string; name: string; period: string };
  /** S4-01 §2: the panel shows no plan name or price (the panel demo store, in every environment). */
  planHidden: boolean;
  activeListings: QuotaLine;
}

export class PlanChangeNotAllowedException extends ForbiddenException {
  constructor() {
    super({ code: 'PLAN_CHANGE_NOT_ALLOWED', message: 'This store cannot change its plan.' });
  }
}

export class QuotaExceededException extends ForbiddenException {
  constructor(action: string, line: QuotaLine) {
    super({
      code: 'QUOTA_EXCEEDED',
      action,
      used: line.used,
      limit: line.limit,
      message: 'Your current plan does not allow this. Compare plans to continue.',
    });
  }
}

export class FeatureNotInPlanException extends ForbiddenException {
  constructor(action: string) {
    super({
      code: 'FEATURE_NOT_IN_PLAN',
      action,
      message: 'This feature is available on paid plans.',
    });
  }
}

@Injectable()
export class EntitlementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credits: CreditsService,
  ) {}

  // ───────────────────────── end users ─────────────────────────

  async forUser(
    userId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<UserEntitlements> {
    // S-2: the common case is a plain read. The per-user lock (and its transaction) is only taken when a write is needed: the
    // first initialisation of a legacy END_USER account without a subscription. S6: credits are ledger sums, so a new month
    // needs no write (the allowance refresh and its compare-and-set are gone).
    const readOnly = await this.readOnlySubscription(userId, db);
    if (readOnly) return this.entitlementsOf(userId, readOnly, db);
    return this.withUserLock(userId, db, (tx) => this.forUserLocked(userId, tx));
  }

  private async forUserLocked(userId: string, db: Prisma.TransactionClient): Promise<UserEntitlements> {
    return this.entitlementsOf(userId, await this.activeSubscription(userId, db), db);
  }

  private async entitlementsOf(
    userId: string,
    sub: { plan: PlanRow; customer: boolean },
    db: Prisma.TransactionClient,
  ): Promise<UserEntitlements> {
    const plan = sub.plan;
    const [rooms, designs, credits] = await Promise.all([
      this.countRoomUnits(userId, db),
      this.countDesignUnits(userId, db),
      this.credits.balanceFor(userId, sub.customer ? plan.monthlyCredits : null, db),
    ]);
    return {
      plan: { id: plan.id, code: plan.code, name: plan.name, period: plan.period },
      rooms: { used: rooms, limit: plan.roomQuota },
      designs: { used: designs, limit: plan.designQuota },
      placementsPerDesign: { used: 0, limit: plan.placementQuota },
      placementsTotal: { used: 0, limit: plan.placementTotalQuota },
      captureEnabled: plan.captureEnabled,
      // Vendor and admin accounts can never spend: the AI pre-checks answer FEATURE_NOT_IN_PLAN, not CREDITS_EXHAUSTED.
      aiEnabled: sub.customer && plan.aiEnabled,
      credits,
      modes: [...plan.modes],
      aiDailyAttempts: plan.aiDailyAttempts,
      aiMonthlyCostCapCents: plan.aiMonthlyCostCapCents,
      variantsEnabled: plan.variantsEnabled,
    };
  }

  /**
   * Throws 403 with a machine-readable code when the action is not allowed.
   * `count` is the number that would exist after the action (e.g. items in the design being saved).
   */
  async assertUser(
    userId: string,
    action: UserAction,
    count?: number,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const ent = await this.forUser(userId, db);
    switch (action) {
      case 'room.create':
        this.check(action, { used: ent.rooms.used + 1, limit: ent.rooms.limit });
        return;
      case 'design.create':
        this.check(action, { used: ent.designs.used + 1, limit: ent.designs.limit });
        return;
      case 'building.create': {
        // P3-8a §8: not under the user lock (that is `assertBuildingCreate`, used by the create itself); a plain check for callers that only ask.
        const sub = await this.activeSubscription(userId, db);
        this.check(action, { used: (await db.building.count({ where: { userId } })) + 1, limit: sub.plan.buildingQuota });
        return;
      }
      case 'design.place':
        this.check(action, { used: count ?? 0, limit: ent.placementsPerDesign.limit });
        return;
      case 'capture':
        if (!ent.captureEnabled) throw new FeatureNotInPlanException(action);
        return;
      case 'ai.room.draft': {
        // AI-05: a draft needs a plan with AI enabled but never touches the proposal allowance. Non-customer accounts
        // read the default plan's flags, so the role is checked here too (mirrors consumeAiProposal).
        const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
        if (user.role !== Role.END_USER || !ent.aiEnabled) throw new FeatureNotInPlanException(action);
        return;
      }
    }
  }

  /**
   * P3-quota §3: the room-create quota check inside the caller's transaction. Takes the user lock (held to commit, so two
   * first-room creates of one user cannot both pass), counts the user's units and throws the same QUOTA_EXCEEDED as
   * `assertUser('room.create')`. A create that adds a room to a home that already has a live room skips this call.
   * Lock order across the API: home lock first, then this user lock.
   */
  async assertRoomCreate(userId: string, tx: Prisma.TransactionClient): Promise<void> {
    await this.withUserLock(userId, tx, async (db) => {
      const sub = await this.activeSubscription(userId, db);
      const used = await this.countRoomUnits(userId, db);
      this.check('room.create', { used: used + 1, limit: sub.plan.roomQuota });
    });
  }

  /**
   * The standalone design create / duplicate quota check inside the caller's transaction, under the user lock (held to commit, so a standalone
   * create, a duplicate and a home design set create of one user cannot all pass at the last unit). Same QUOTA_EXCEEDED as
   * `assertUser('design.create')`, which takes no lock in its common (read-only) case. Lock order: home / space rows first, then this lock.
   */
  async assertDesignCreate(userId: string, tx: Prisma.TransactionClient): Promise<void> {
    await this.withUserLock(userId, tx, async (db) => {
      const sub = await this.activeSubscription(userId, db);
      const used = await this.countDesignUnits(userId, db);
      this.check('design.create', { used: used + 1, limit: sub.plan.designQuota });
    });
  }

  /**
   * P3-8a §8: the building-create quota check inside the caller's transaction, under the user lock (held to commit, so two
   * creates of one user cannot both pass). Same QUOTA_EXCEEDED as `assertUser('building.create')`. The plan's `buildingQuota`
   * is 0 on the free plan and after a downgrade: existing buildings stay readable and editable, only a create is refused.
   * Lock order across the API: building row, then home rows, then this user lock (a create has no building row yet).
   */
  async assertBuildingCreate(userId: string, tx: Prisma.TransactionClient): Promise<void> {
    await this.withUserLock(userId, tx, async (db) => {
      const sub = await this.activeSubscription(userId, db);
      const used = await db.building.count({ where: { userId } });
      this.check('building.create', { used: used + 1, limit: sub.plan.buildingQuota });
    });
  }

  /**
   * P3-7 Rev 4: the quota check of creating a home design set, inside the caller's transaction, under the user lock (held to commit, so two
   * creates of one user cannot both pass). Lock order across the API: home row (FOR NO KEY UPDATE), then this user lock, then the adopted designs.
   * `inLock` runs under the user lock: the caller counts its per-home set cap, locks the standalone designs the new set adopts and returns how
   * many it adopted. The set is one unit (a member design is no unit of its own) and every adopted standalone design stops being one, so the
   * check is `used - adopted + 1 <= limit`: adopting at a full quota passes. Same QUOTA_EXCEEDED as `assertUser('design.create')`.
   */
  async assertDesignUnitCreate(userId: string, tx: Prisma.TransactionClient, inLock: () => Promise<number>): Promise<void> {
    await this.withUserLock(userId, tx, async (db) => {
      const adopted = await inLock();
      const sub = await this.activeSubscription(userId, db);
      const used = await this.countDesignUnits(userId, db);
      this.check('design.create', { used: used - adopted + 1, limit: sub.plan.designQuota });
    });
  }

  /**
   * The `ai.propose` check on entitlements already read (AI-12 F5: the propose lease reuses one in-lease `forUser`). S6: a plan
   * with AI, then the credit gates of the job and mode (MODE_UNAVAILABLE, MODE_NOT_IN_PLAN, CREDITS_EXHAUSTED).
   */
  assertAiPropose(ent: UserEntitlements, charge: AiProposalCharge): void {
    if (!ent.aiEnabled) throw new FeatureNotInPlanException('ai.propose');
    this.credits.assertCanSpend(ent, charge.job, charge.mode);
  }

  /**
   * FR-SUB-13: a plan switch changes entitlements directly (no payment step). S6 §4.9: who may pick which plan is the caller's
   * gate (`POST /users/me/plan` takes the default free plan only, the admin route any END_USER plan); this method only switches.
   * A switch never refills the month's plan credits: the balance is the new plan's monthly credits minus the PLAN-bucket spend
   * of this UTC month across every subscription. `refundQuote` is the display-only figure for leaving the previous plan
   * (its unused plan credits at its per-credit USD price; null for a free plan). `inTx` runs in the same transaction, under
   * the user lock (the admin route writes its audit row there).
   */
  async switchUserPlan(
    userId: string,
    planCode: string,
    inTx?: (tx: Prisma.TransactionClient, change: UserPlanChange) => Promise<void>,
  ): Promise<UserEntitlements & { refundQuote: RefundQuote | null }> {
    const plan = await this.prisma.planDefinition.findUnique({ where: { code: planCode } });
    if (!plan || plan.audience !== PlanAudience.END_USER) {
      throw new ForbiddenException({ code: 'PLAN_UNKNOWN', message: 'Unknown plan.' });
    }
    return this.withUserLock(userId, this.prisma, async (db) => {
      const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
      // Unreachable through the customer-only route; a role error, not a misleading plan-gating one (N-8).
      if (user.role !== Role.END_USER) throw new ForbiddenException({ code: 'PLAN_UNKNOWN', message: 'Unknown plan.' });
      // The quote is taken under the lock, before the switch: the plan being left and its unused credits this month.
      const { plan: fromPlan, subscriptionId } = await this.credits.planOf(userId, db);
      // Already on it: nothing is rewritten (no new subscription row, no audit, no quote).
      if (subscriptionId && fromPlan.id === plan.id) return { ...(await this.forUserLocked(userId, db)), refundQuote: null };
      const before = await this.credits.balanceFor(userId, fromPlan.monthlyCredits, db);
      const refundQuote = this.credits.refundQuote(fromPlan, before.plan.remaining);
      await db.userSubscription.updateMany({
        where: { userId, status: SubscriptionStatus.ACTIVE },
        data: { status: SubscriptionStatus.CANCELLED },
      });
      await db.userSubscription.create({ data: { userId, planId: plan.id } });
      await inTx?.(db, { from: { id: fromPlan.id, code: fromPlan.code }, to: { id: plan.id, code: plan.code }, refundQuote });
      return { ...(await this.forUserLocked(userId, db)), refundQuote };
    });
  }

  /** Read-only replay lookup before any provider work. Never returns another user's receipt. */
  async aiProposalReceipt(userId: string, context: AiProposalContext) {
    this.validateProposalContext(context);
    const receipt = await this.prisma.aiProposalReceipt.findUnique({
      where: { userId_requestKey: { userId, requestKey: context.requestKey } },
    });
    if (receipt && receipt.inputHash !== context.inputHash) this.idempotencyConflict();
    return receipt;
  }

  /**
   * Charge a complete, validated proposal, never an individual provider call or editor acceptance. S6 §4.4: the credit charge
   * (`proposal:<requestKey>`, the job and mode's price) and the receipt are written in one transaction under the user lock; the
   * receipt stays the replay guard and records what was charged. A stored receipt replays without charging.
   */
  async consumeAiProposal(
    userId: string,
    context: AiProposalContext,
    proposal: Prisma.InputJsonObject,
    charge: AiProposalCharge,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    this.validateProposalContext(context);
    // The orchestrator validates the feature's schema; this boundary additionally caps replay storage.
    let snapshot: Prisma.InputJsonObject;
    try {
      if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) throw new Error();
      const json = JSON.stringify(proposal, (key, value: unknown) => {
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error();
        // JSONB cannot store U+0000 or an unpaired surrogate in a key or a string; reject here as a clean 400, not a DB 500 (N-7).
        if (!jsonbSafe(key) || (typeof value === 'string' && !jsonbSafe(value))) throw new Error();
        return value;
      });
      if (Buffer.byteLength(json, 'utf8') > 256 * 1024) throw new Error();
      snapshot = JSON.parse(json) as Prisma.InputJsonObject;
    } catch {
      throw new BadRequestException({ code: 'AI_PROPOSAL_INVALID', message: 'Invalid proposal snapshot.' });
    }
    return this.withUserLock(userId, db, async (tx) => {
      // One post-lock timestamp for both the charged month and receipt, independent of
      // PostgreSQL CURRENT_TIMESTAMP (which is fixed at transaction start).
      const finalizedAt = new Date();
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
      if (user.role !== Role.END_USER) throw new FeatureNotInPlanException('ai.propose');
      const existing = await tx.aiProposalReceipt.findUnique({
        where: { userId_requestKey: { userId, requestKey: context.requestKey } },
      });
      if (existing) {
        if (existing.inputHash !== context.inputHash) this.idempotencyConflict();
        return existing;
      }
      const subscription = await this.activeSubscription(userId, tx);
      if (!subscription.customer || !subscription.plan.aiEnabled || !subscription.subscriptionId) throw new FeatureNotInPlanException('ai.propose');
      // Throws MODE_NOT_IN_PLAN / CREDITS_EXHAUSTED when a plan switch or an admin edit happened mid-run: nothing is stored.
      const { operation } = await this.credits.spend(userId, { ...charge, operationKey: `proposal:${context.requestKey}` }, tx);
      return tx.aiProposalReceipt.create({
        data: {
          userId, requestKey: context.requestKey, inputHash: context.inputHash,
          subscriptionId: subscription.subscriptionId,
          allowancePeriodStart: utcMonth(finalizedAt),
          createdAt: finalizedAt,
          proposalJson: snapshot,
          credits: operation.cost,
          aiMode: operation.mode,
          operationId: operation.id,
        },
      });
    });
  }

  // ───────────────────────── vendors ─────────────────────────

  async forVendor(vendorId: string): Promise<VendorEntitlements> {
    const vendor = await this.prisma.vendorProfile.findUniqueOrThrow({
      where: { id: vendorId },
      include: { plan: true },
    });
    const active = await this.prisma.product.count({
      where: { vendorId, status: 'ACTIVE', deletedAt: null },
    });
    return {
      plan: {
        id: vendor.plan.id,
        code: vendor.plan.code,
        name: vendor.plan.name,
        period: vendor.plan.period,
      },
      planHidden: isPanelDemoVendorSlug(vendor.slug),
      activeListings: { used: active, limit: vendor.plan.listingQuota },
    };
  }

  /** FR-SUB-03: quota checked at listing creation/activation; `additional` defaults to 1. */
  async assertVendor(vendorId: string, action: VendorAction, additional = 1): Promise<void> {
    const ent = await this.forVendor(vendorId);
    if (action === 'listing.activate') {
      this.check(action, {
        used: ent.activeListings.used + additional,
        limit: ent.activeListings.limit,
      });
    }
  }

  /**
   * `by: 'self'` (the vendor's own `POST /vendor/me/plan`): an applicant cannot pick a plan, a hidden plan is never offered and
   * a paid plan is admin-only while payments are off (S6 §4.9, `assertSelfServePlan`). `by: 'admin'` (`POST
   * /admin/vendors/:id/plan`) may assign any VENDOR plan, including to an applicant; `inTx` runs in the switch's transaction
   * (the admin route writes its audit row there).
   */
  async switchVendorPlan(
    vendorId: string,
    planCode: string,
    options: { by?: 'self' | 'admin'; inTx?: (tx: Prisma.TransactionClient, change: VendorPlanChange) => Promise<void> } = {},
  ): Promise<VendorEntitlements> {
    const by = options.by ?? 'self';
    const plan = await this.prisma.planDefinition.findUnique({ where: { code: planCode } });
    if (!plan || plan.audience !== PlanAudience.VENDOR) {
      throw new ForbiddenException({ code: 'PLAN_UNKNOWN', message: 'Unknown plan.' });
    }
    await this.prisma.$transaction(async (tx) => {
      // The row lock makes the audited `from` the plan this write replaces.
      await tx.$queryRaw`SELECT id FROM vendor_profiles WHERE id = ${vendorId} FOR NO KEY UPDATE`;
      const current = await tx.vendorProfile.findUniqueOrThrow({
        where: { id: vendorId },
        select: { planId: true, slug: true, plan: { select: { id: true, code: true } } },
      });
      if (isPanelDemoVendorSlug(current.slug)) throw new PlanChangeNotAllowedException();
      if (current.planId === plan.id) return;
      if (by === 'self') {
        // P7 (D3): an applicant cannot pick a plan itself (no plan is promised before the listing terms exist), and a plan
        // that is not public (the platform plan, the application plan) is never self-service.
        if (current.plan.code === VENDOR_APPLICATION_PLAN)
          throw new ForbiddenException({ code: 'PLAN_APPLICATION_PENDING', message: 'Listing terms will be announced separately.' });
        if (!plan.isPublic) throw new ForbiddenException({ code: 'PLAN_UNKNOWN', message: 'Unknown plan.' });
        assertSelfServePlan(plan);
      }
      await tx.vendorProfile.update({ where: { id: vendorId }, data: { planId: plan.id } });
      await options.inTx?.(tx, { from: { id: current.plan.id, code: current.plan.code }, to: { id: plan.id, code: plan.code } });
    });
    return this.forVendor(vendorId);
  }

  // ───────────────────────── internals ─────────────────────────

  private check(action: string, line: QuotaLine): void {
    if (line.limit !== null && line.used > line.limit)
      throw new QuotaExceededException(action, line);
  }

  /**
   * P3-quota §2 + P3-8a §8: `rooms.used` counts units, not rooms: the distinct buildings that hold a home with a live room of
   * the user (a building counts as one unit), the distinct homes outside any building that hold a live room, plus every
   * live room without a home space (legacy rows). A soft-deleted home's unit row stays but its rooms are deleted, so it adds
   * nothing. User-owned rooms are never templates (templates have no owner), the filter is kept for safety. Uses
   * rooms_user_id_idx, the unique home_spaces.room_id and the primary key of building_units.
   */
  private async countRoomUnits(userId: string, db: Prisma.TransactionClient): Promise<number> {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT COALESCE(bu.building_id, s.home_id, r.id))::int AS n
        FROM rooms r LEFT JOIN home_spaces s ON s.room_id = r.id
                     LEFT JOIN building_units bu ON bu.home_id = s.home_id
       WHERE r.user_id = ${userId} AND r.deleted_at IS NULL AND r.is_template = false`;
    return row?.n ?? 0;
  }

  /**
   * P3-7 Rev 4: `designs.used` counts units: every live design that is not a member of a set, plus every live set of a live home (a set is
   * one unit with or without members; a member design adds nothing, and neither does a set of a deleted home).
   */
  private async countDesignUnits(userId: string, db: Prisma.TransactionClient): Promise<number> {
    const [standalone, sets] = await Promise.all([
      db.design.count({ where: { userId, deletedAt: null, homeDesignId: null } }),
      db.homeDesign.count({ where: { userId, deletedAt: null, home: { deletedAt: null } } }),
    ]);
    return standalone + sets;
  }

  /**
   * The plan the user is on (one resolution for entitlements and credits: `CreditsService.planOf`), with a subscription
   * created on the default plan for a legacy END_USER account without one (call under the user lock). Vendor and admin
   * accounts have no customer side: they read the default limits (GET /users/me keeps its shape) and are never subscribed.
   */
  private async activeSubscription(userId: string, db: Prisma.TransactionClient): Promise<ResolvedPlan> {
    const resolved = await this.credits.planOf(userId, db);
    if (!resolved.customer || resolved.subscriptionId) return resolved;
    const created = await db.userSubscription.create({ data: { userId, planId: resolved.plan.id } });
    return { ...resolved, subscriptionId: created.id };
  }

  /** Lock-free read for the common path; null means "initialise under the lock" (a legacy END_USER without a subscription). */
  private async readOnlySubscription(userId: string, db: Prisma.TransactionClient): Promise<ResolvedPlan | null> {
    const resolved = await this.credits.planOf(userId, db);
    return resolved.customer && !resolved.subscriptionId ? null : resolved;
  }

  /** See `entitlements/user-lock.ts` for the lock and the lock order across the API. */
  private withUserLock<T>(
    userId: string, db: Prisma.TransactionClient, action: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return withUserLock(this.prisma, userId, db, action);
  }

  private validateProposalContext(context: AiProposalContext): void {
    if (!context || typeof context.requestKey !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(context.requestKey) ||
      typeof context.inputHash !== 'string' || !/^[a-f0-9]{64}$/.test(context.inputHash)) {
      throw new BadRequestException({ code: 'AI_PROPOSAL_INVALID', message: 'Invalid proposal identity.' });
    }
  }

  private idempotencyConflict(): never {
    throw new ConflictException({ code: 'AI_IDEMPOTENCY_CONFLICT', message: 'Request key was already used for different input.' });
  }
}
