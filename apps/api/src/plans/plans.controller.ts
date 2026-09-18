import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { PlanAudience } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** FR-SUB-10/13: plan comparison surface (screen 15). Public so guests can see what an account gives them. */
@ApiTags('plans')
@Controller('plans')
export class PlansController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'List plan definitions for an audience' })
  @ApiQuery({ name: 'audience', enum: PlanAudience, required: false })
  async list(@Query('audience') audience?: PlanAudience) {
    const plans = await this.prisma.planDefinition.findMany({
      where: audience ? { audience } : undefined,
      orderBy: [{ audience: 'asc' }, { sortOrder: 'asc' }],
    });
    return plans.map((p) => ({ ...p, price: Number(p.price) }));
  }
}
