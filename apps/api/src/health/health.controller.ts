import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { CATALOG_CAPABILITIES } from './capabilities';
import { HealthResponse } from './dto/health.response';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('health')
@ApiDefaultResponse({ type: ApiErrorDto })
@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Liveness probe' })
  @ApiOkResponse({ type: HealthResponse })
  live(): { status: 'ok'; time: string; capabilities: string[] } {
    return { status: 'ok', time: new Date().toISOString(), capabilities: [...CATALOG_CAPABILITIES] };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe (database reachable)' })
  async ready(): Promise<{ status: 'ok'; database: 'up' }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({ status: 'degraded', database: 'down' });
    }
    return { status: 'ok', database: 'up' };
  }
}
