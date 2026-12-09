import { Controller, Get, Query } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ADDON, CREDIT_COSTS, DEFAULT_AI_MODE, JOB_MODES } from '../billing/catalogue';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { PlanAudience } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PlanListResponse } from './dto/plan.response';

/**
 * FR-SUB-10/13: plan comparison surface (screen 15). Public so guests can see what an account gives them.
 *
 * S6 §4.7/§4.8: only END_USER plans are public, with a whitelisted field set; vendor plans and their prices are never public
 * (vendors read them through the authenticated `GET /vendor/plan`). `audience=VENDOR` (or any other value) therefore answers
 * an empty plan list (200, not 404, so an older client that still asks renders "no plans" instead of an error). The response
 * also carries the credit price list (`creditCosts`, `jobModes`, `defaultMode`, `addon`) from billing/catalogue.ts.
 */
@ApiTags('plans')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('plans')
export class PlansController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Public end-user plans and the credit price list (audience=VENDOR answers an empty list)' })
  @ApiQuery({ name: 'audience', enum: PlanAudience, required: false })
  @ApiOkResponse({ type: PlanListResponse })
  async list(@Query('audience') audience?: string): Promise<PlanListResponse> {
    // P7 (D3): non-public plans (the platform plan, the application plan) are never offered.
    const plans = audience === undefined || audience === PlanAudience.END_USER
      ? await this.prisma.planDefinition.findMany({
          where: { isPublic: true, audience: PlanAudience.END_USER },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        })
      : [];
    return {
      plans: plans.map((p) => ({
        code: p.code,
        name: p.name,
        period: p.period,
        price: Number(p.price),
        currency: p.currency,
        priceUsdCents: p.priceUsdCents,
        monthlyCredits: p.monthlyCredits,
        roomQuota: p.roomQuota,
        placementQuota: p.placementQuota,
        placementTotalQuota: p.placementTotalQuota,
        captureEnabled: p.captureEnabled,
        modes: [...p.modes],
        isDefault: p.isDefault,
        sortOrder: p.sortOrder,
      })),
      creditCosts: Object.fromEntries(Object.entries(CREDIT_COSTS).map(([job, costs]) => [job, { ...costs }])),
      jobModes: Object.fromEntries(Object.entries(JOB_MODES).map(([job, modes]) => [job, [...modes]])),
      defaultMode: DEFAULT_AI_MODE,
      addon: { ...ADDON },
    };
  }
}
