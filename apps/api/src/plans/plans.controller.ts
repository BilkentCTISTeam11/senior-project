import { Controller, Get, Query } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { PlanAudience } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PlanResponse } from './dto/plan.response';

/** FR-SUB-10/13: plan comparison surface (screen 15). Public so guests can see what an account gives them. */
@ApiTags('plans')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('plans')
export class PlansController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'List plan definitions for an audience' })
  @ApiQuery({ name: 'audience', enum: PlanAudience, required: false })
  @ApiOkResponse({ type: PlanResponse, isArray: true })
  async list(@Query('audience') audience?: PlanAudience) {
    // P7 (D3): non-public plans (the platform plan, the application plan) are never offered.
    const plans = await this.prisma.planDefinition.findMany({
      where: { isPublic: true, ...(audience ? { audience } : {}) },
      orderBy: [{ audience: 'asc' }, { sortOrder: 'asc' }],
    });
    return plans.map((p) => ({ ...p, price: Number(p.price) }));
  }
}
