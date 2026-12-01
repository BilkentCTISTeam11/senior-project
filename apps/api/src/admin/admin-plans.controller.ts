import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { InteractionType, ModelRequestStatus, PlanAudience, type PlanDefinition, Prisma, ProductStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { monthWindow } from '../vendor/quota-usage';
import { AdminAreas } from './admin-access';
import { StepUp } from '../auth/step-up/step-up.guard';

const MAX_LIMIT = 1_000_000;
const utc = (d: Date) => Prisma.sql`${d}::timestamptz AT TIME ZONE 'UTC'`;

/** The limits an admin may change. Price, name and period stay as seeded (no payments, CON-02). */
export class PlanLimitsDto {
  @ApiPropertyOptional({ nullable: true, description: 'Vendor: live listings; null = unlimited' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  listingQuota?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Vendor: Tier 1 model requests per month; null = unlimited' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  modelQuota?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Vendor: visual searches per month; null = unlimited' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  visualSearchQuota?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'End user: rooms; null = unlimited' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  roomQuota?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  designQuota?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  placementQuota?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  aiEnabled?: boolean;

  @ApiPropertyOptional({ description: 'AI uses per period' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  aiAllowance?: number;

  @ApiPropertyOptional()
  @ValidateIf((_o, v) => v !== undefined)
  @IsBoolean()
  chatEnabled?: boolean;

  @ApiPropertyOptional({ type: [String], enum: ['fast', 'balanced', 'strong'], isArray: true })
  @ValidateIf((_o, v) => v !== undefined)
  @IsArray()
  @ArrayUnique()
  @IsIn(['fast', 'balanced', 'strong'], { each: true })
  chatTiers?: string[];

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_LIMIT })
  @ValidateIf((_o, v) => v !== undefined)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  chatMonthlyCredits?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_LIMIT })
  @ValidateIf((_o, v) => v !== undefined)
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT)
  chatDailyMessages?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  captureEnabled?: boolean;

  // AI-12 F5 (M4): NOT NULL plan columns. `undefined` = not sent; `null` and 0 are rejected (400), never "unlimited".
  @ApiPropertyOptional({ minimum: 1, description: 'End user: AI proposals a user may start per UTC day (charged or not)' })
  @ValidateIf((_o, v) => v !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  aiDailyAttempts?: number;

  @ApiPropertyOptional({ minimum: 1, description: "End user: ceiling on one user's UTC-month AI spend, US cents" })
  @ValidateIf((_o, v) => v !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  aiMonthlyCostCapCents?: number;
}

const LIMIT_KEYS = ['listingQuota', 'modelQuota', 'visualSearchQuota', 'roomQuota', 'designQuota', 'placementQuota', 'aiEnabled', 'aiAllowance', 'captureEnabled', 'aiDailyAttempts', 'aiMonthlyCostCapCents', 'chatEnabled', 'chatTiers', 'chatMonthlyCredits', 'chatDailyMessages'] as const;
type LimitKey = (typeof LIMIT_KEYS)[number];
const VENDOR_KEYS: LimitKey[] = ['listingQuota', 'modelQuota', 'visualSearchQuota', 'aiEnabled', 'aiAllowance'];
const USER_KEYS: LimitKey[] = ['roomQuota', 'designQuota', 'placementQuota', 'aiEnabled', 'aiAllowance', 'captureEnabled', 'aiDailyAttempts', 'aiMonthlyCostCapCents', 'chatEnabled', 'chatTiers', 'chatMonthlyCredits', 'chatDailyMessages'];

class UpdatePlanDto {
  @ApiProperty({ type: PlanLimitsDto, description: 'New values' })
  @IsObject()
  @ValidateNested()
  @Type(() => PlanLimitsDto)
  limits!: PlanLimitsDto;

  @ApiProperty({ type: PlanLimitsDto, description: 'The values the change was made from (compare-and-set: 409 when they changed meanwhile)' })
  @IsObject()
  @ValidateNested()
  @Type(() => PlanLimitsDto)
  expected!: PlanLimitsDto;

  @ApiProperty({ minLength: 3, maxLength: 500, description: '"Yayın notu"' })
  @IsString()
  @Length(3, 500)
  note!: string;
}

class PreviewDto {
  @ApiProperty({ type: PlanLimitsDto })
  @IsObject()
  @ValidateNested()
  @Type(() => PlanLimitsDto)
  limits!: PlanLimitsDto;
}

const pick = (plan: PlanDefinition) => Object.fromEntries(LIMIT_KEYS.map((k) => [k, plan[k]])) as Record<LimitKey, number | boolean | string[] | null>;

/**
 * A19 Plan, Kota ve AI Limitleri [FR-ADM-04, FR-SUB-13]: the plan matrix, this month's use against it, and editing
 * a plan's limits. An edit is confirmed with a note, shows its effect first (who is on the plan, who would be over
 * the new limit), is compare-and-set against the values it was made from, and is audited. Lowering a limit does
 * not take anything down: what is already live stays, new actions stop at the limit. There is no draft/publish
 * step and no sponsorship weight (K7); AI usage is the real count (0 while no AI flow exists).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('settings')
@Controller('admin/plans')
export class AdminPlansController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Plans by audience with members and this month\'s use' })
  async list() {
    const now = new Date();
    const { start, end } = monthWindow(now);
    const [plans, vendorCounts, userCounts, usage, aiUsers] = await Promise.all([
      this.prisma.planDefinition.findMany({ orderBy: [{ audience: 'asc' }, { sortOrder: 'asc' }] }),
      this.prisma.vendorProfile.groupBy({ by: ['planId'], _count: { _all: true } }),
      this.prisma.userSubscription.groupBy({ by: ['planId'], where: { status: 'ACTIVE' }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ plan_id: string; products: number; models: number; visual: number; ai: number }[]>`
        WITH per AS (
          SELECT v.plan_id,
            (SELECT count(*) FROM products p WHERE p.vendor_id = v.id AND p.status = 'ACTIVE' AND p.deleted_at IS NULL) AS products,
            (SELECT count(*) FROM model_requests m WHERE m.vendor_id = v.id AND m.created_at >= ${utc(start)} AND m.created_at < ${utc(end)} AND m.status <> 'REJECTED') AS models,
            (SELECT count(*) FROM interaction_events e JOIN products p ON p.id = e.product_id
              WHERE p.vendor_id = v.id AND e.type = 'VISUAL_SEARCH' AND e.created_at >= ${utc(start)} AND e.created_at < ${utc(end)}) AS visual,
            (SELECT count(*) FROM vendor_ai_usage a WHERE a.vendor_id = v.id AND a.created_at >= ${utc(start)} AND a.created_at < ${utc(end)}) AS ai
          FROM vendor_profiles v
        )
        SELECT plan_id, sum(products)::int AS products, sum(models)::int AS models, sum(visual)::int AS visual, sum(ai)::int AS ai
          FROM per GROUP BY plan_id`,
      this.prisma.interactionEvent.count({ where: { type: InteractionType.AI_ACCEPT, createdAt: { gte: start, lt: end } } }),
    ]);
    const members = new Map([...vendorCounts, ...userCounts].map((c) => [c.planId, c._count._all]));
    const used = new Map(usage.map((u) => [u.plan_id, u]));
    return {
      month: { start, end },
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        audience: p.audience,
        period: p.period,
        price: Number(p.price),
        currency: p.currency,
        isDefault: p.isDefault,
        limits: pick(p),
        members: members.get(p.id) ?? 0,
        usage: p.audience === PlanAudience.VENDOR ? (({ plan_id: _id, ...u }) => u)(used.get(p.id) ?? { plan_id: p.id, products: 0, models: 0, visual: 0, ai: 0 }) : null,
      })),
      // End users' AI is counted from accepted AI suggestions; both are real counts (0 while no AI flow exists).
      endUserAiThisMonth: aiUsers,
    };
  }

  @Post(':id/preview')
  @ApiOperation({ summary: '"Değişiklik etkisi": who is on the plan and who would be over the proposed limits' })
  async preview(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PreviewDto) {
    const plan = await this.plan(id);
    this.assertKeys(plan, dto.limits);
    return this.impact(plan, dto.limits);
  }

  @Patch(':id')
  @StepUp('admin.plans.update')
  @ApiOperation({ summary: 'Change a plan\'s limits (compare-and-set against `expected`, note required, audited)' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlanDto, @CurrentUser() admin: AuthUser) {
    const plan = await this.plan(id);
    this.assertKeys(plan, dto.limits);
    const keys = Object.keys(dto.limits).filter((k) => (dto.limits as Record<string, unknown>)[k] !== undefined) as LimitKey[];
    if (keys.length === 0) throw new BadRequestException({ code: 'PLAN_EMPTY', message: 'Nothing to change.' });
    const expected = dto.expected as Record<string, unknown>;
    if (keys.some((k) => expected[k] === undefined)) throw new BadRequestException({ code: 'PLAN_EXPECTED', message: 'Send the current value of every changed limit.' });
    const impact = await this.impact(plan, dto.limits);
    return this.prisma.$transaction(async (tx) => {
      const where: Prisma.PlanDefinitionWhereInput = { id, AND: keys.map((k) => ({ [k]: k === 'chatTiers' ? { equals: expected[k] } : expected[k] })) };
      const data = Object.fromEntries(keys.map((k) => [k, (dto.limits as Record<string, unknown>)[k]])) as Prisma.PlanDefinitionUpdateManyMutationInput;
      const claimed = await tx.planDefinition.updateMany({ where, data });
      if (claimed.count === 0) throw new ConflictException({ code: 'PLAN_CHANGED', message: 'The plan was changed meanwhile; reload it.' });
      const after = await tx.planDefinition.findUniqueOrThrow({ where: { id } });
      // AI-12 F5 (m14): a changed monthly allowance applies at once. A NULL period start is stale, so the next read
      // recomputes remaining = new allowance - this month's receipts. The new per-plan limits are read live.
      if (plan.aiAllowance !== after.aiAllowance) {
        await tx.userSubscription.updateMany({ where: { planId: id, status: 'ACTIVE' }, data: { aiAllowancePeriodStart: null } });
      }
      await this.audit.record(
        {
          actorId: admin.id,
          action: 'plan.update',
          targetType: 'plan',
          targetId: id,
          targetLabel: plan.name,
          note: dto.note,
          metadata: { ...Object.fromEntries(keys.map((k) => [k, { from: plan[k], to: after[k] }])), affected: impact.members, overLimit: impact.overLimit } as Prisma.InputJsonObject,
        },
        tx,
      );
      return { id, limits: pick(after), impact };
    });
  }

  private async plan(id: string) {
    const plan = await this.prisma.planDefinition.findUnique({ where: { id } });
    if (!plan) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Plan not found.' });
    return plan;
  }

  /** A vendor plan takes vendor limits only, an end-user plan end-user limits only. */
  private assertKeys(plan: PlanDefinition, limits: PlanLimitsDto) {
    const allowed = plan.audience === PlanAudience.VENDOR ? VENDOR_KEYS : USER_KEYS;
    const wrong = Object.keys(limits).filter((k) => (limits as Record<string, unknown>)[k] !== undefined && !allowed.includes(k as LimitKey));
    if (wrong.length) throw new BadRequestException({ code: 'PLAN_FIELD', message: `Not a limit of this plan: ${wrong.join(', ')}.` });
  }

  private async impact(plan: PlanDefinition, limits: PlanLimitsDto) {
    const { start, end } = monthWindow();
    if (plan.audience === PlanAudience.VENDOR) {
      const members = await this.prisma.vendorProfile.count({ where: { planId: plan.id } });
      const over = async (limit: number | null | undefined, count: Prisma.Sql) => {
        if (limit === undefined || limit === null) return 0;
        const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM vendor_profiles v WHERE v.plan_id = ${plan.id} AND (${count}) > ${limit}`;
        return row?.n ?? 0;
      };
      const [products, models, visualSearch] = await Promise.all([
        over(limits.listingQuota, Prisma.sql`SELECT count(*) FROM products p WHERE p.vendor_id = v.id AND p.status = ${ProductStatus.ACTIVE}::"ProductStatus" AND p.deleted_at IS NULL`),
        over(
          limits.modelQuota,
          Prisma.sql`SELECT count(*) FROM model_requests m WHERE m.vendor_id = v.id AND m.created_at >= ${utc(start)} AND m.created_at < ${utc(end)} AND m.status <> ${ModelRequestStatus.REJECTED}::"ModelRequestStatus"`,
        ),
        over(
          limits.visualSearchQuota,
          Prisma.sql`SELECT count(*) FROM interaction_events e JOIN products p ON p.id = e.product_id WHERE p.vendor_id = v.id AND e.type = 'VISUAL_SEARCH' AND e.created_at >= ${utc(start)} AND e.created_at < ${utc(end)}`,
        ),
      ]);
      return { members, overLimit: { products, models, visualSearch } };
    }
    const members = await this.prisma.userSubscription.count({ where: { planId: plan.id, status: 'ACTIVE' } });
    const overRooms =
      limits.roomQuota === undefined || limits.roomQuota === null
        ? 0
        : (
            await this.prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM user_subscriptions s
               WHERE s.plan_id = ${plan.id} AND s.status = 'ACTIVE'
                 AND (SELECT count(DISTINCT COALESCE(hs.home_id, r.id)) FROM rooms r LEFT JOIN home_spaces hs ON hs.room_id = r.id
                       WHERE r.user_id = s.user_id AND r.deleted_at IS NULL AND r.is_template = false) > ${limits.roomQuota}`
          )[0]?.n ?? 0;
    return { members, overLimit: { rooms: overRooms } };
  }
}
