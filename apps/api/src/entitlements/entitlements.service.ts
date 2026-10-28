import { ForbiddenException, Injectable } from '@nestjs/common';
import { PlanAudience, type Prisma, Role, SubscriptionStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Every plan-gated action funnels through here (FR-SUB-14: enforced server-side at the point of action). */
export type UserAction =
  'room.create' | 'design.create' | 'design.place' | 'capture' | 'ai.propose';
export type VendorAction = 'listing.activate';

export interface QuotaLine {
  used: number;
  limit: number | null; // null = unlimited
}

export interface UserEntitlements {
  plan: { id: string; code: string; name: string; period: string };
  rooms: QuotaLine;
  designs: QuotaLine;
  placementsPerDesign: QuotaLine;
  captureEnabled: boolean;
  aiEnabled: boolean;
  aiAllowanceRemaining: number;
  variantsEnabled: boolean;
}

export interface VendorEntitlements {
  plan: { id: string; code: string; name: string; period: string };
  activeListings: QuotaLine;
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
  constructor(private readonly prisma: PrismaService) {}

  // ───────────────────────── end users ─────────────────────────

  async forUser(
    userId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<UserEntitlements> {
    const sub = await this.activeSubscription(userId, db);
    const [rooms, designs] = await Promise.all([
      db.room.count({ where: { userId, deletedAt: null } }),
      db.design.count({ where: { userId, deletedAt: null } }),
    ]);
    const plan = sub.plan;
    return {
      plan: { id: plan.id, code: plan.code, name: plan.name, period: plan.period },
      rooms: { used: rooms, limit: plan.roomQuota },
      designs: { used: designs, limit: plan.designQuota },
      placementsPerDesign: { used: 0, limit: plan.placementQuota },
      captureEnabled: plan.captureEnabled,
      aiEnabled: plan.aiEnabled,
      aiAllowanceRemaining: sub.aiAllowanceRemaining,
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
      case 'design.place':
        this.check(action, { used: count ?? 0, limit: ent.placementsPerDesign.limit });
        return;
      case 'capture':
        if (!ent.captureEnabled) throw new FeatureNotInPlanException(action);
        return;
      case 'ai.propose':
        if (!ent.aiEnabled) throw new FeatureNotInPlanException(action);
        if (ent.aiAllowanceRemaining <= 0) {
          throw new QuotaExceededException(action, { used: 0, limit: 0 });
        }
        return;
    }
  }

  /** FR-SUB-13: plan selection changes entitlements directly; no payment step (CON-02). */
  async switchUserPlan(userId: string, planCode: string): Promise<UserEntitlements> {
    const plan = await this.prisma.planDefinition.findUnique({ where: { code: planCode } });
    if (!plan || plan.audience !== PlanAudience.END_USER) {
      throw new ForbiddenException({ code: 'PLAN_UNKNOWN', message: 'Unknown plan.' });
    }
    await this.prisma.$transaction([
      this.prisma.userSubscription.updateMany({
        where: { userId, status: SubscriptionStatus.ACTIVE },
        data: { status: SubscriptionStatus.CANCELLED },
      }),
      this.prisma.userSubscription.create({
        data: { userId, planId: plan.id, aiAllowanceRemaining: plan.aiAllowance },
      }),
    ]);
    return this.forUser(userId);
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

  async switchVendorPlan(vendorId: string, planCode: string): Promise<VendorEntitlements> {
    const plan = await this.prisma.planDefinition.findUnique({ where: { code: planCode } });
    if (!plan || plan.audience !== PlanAudience.VENDOR) {
      throw new ForbiddenException({ code: 'PLAN_UNKNOWN', message: 'Unknown plan.' });
    }
    await this.prisma.vendorProfile.update({ where: { id: vendorId }, data: { planId: plan.id } });
    return this.forVendor(vendorId);
  }

  // ───────────────────────── internals ─────────────────────────

  private check(action: string, line: QuotaLine): void {
    if (line.limit !== null && line.used > line.limit)
      throw new QuotaExceededException(action, line);
  }

  private async activeSubscription(userId: string, db: Prisma.TransactionClient) {
    const sub = await db.userSubscription.findFirst({
      where: { userId, status: SubscriptionStatus.ACTIVE },
      orderBy: { startedAt: 'desc' },
      include: { plan: true },
    });
    if (sub) return sub;
    // Legacy accounts without a subscription fall back to the default end-user plan.
    const plan = await db.planDefinition.findFirstOrThrow({
      where: { audience: PlanAudience.END_USER, isDefault: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    // Vendor and admin accounts have no customer side: report the default limits (GET /users/me keeps its shape) but
    // never subscribe them to an end-user plan. Their customer routes answer 403 before any quota is checked.
    const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
    if (user.role !== Role.END_USER) return { plan, aiAllowanceRemaining: 0 };
    return db.userSubscription.create({
      data: { userId, planId: plan.id, aiAllowanceRemaining: plan.aiAllowance },
      include: { plan: true },
    });
  }
}
