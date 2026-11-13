import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiDefaultResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { DetectorModelService } from './detector-model.service';
import { DetectorModelResponse } from './dto/detector-model.response';

@ApiTags('capture')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('capture')
export class DetectorModelController {
  constructor(private readonly detector: DetectorModelService) {}

  @ApiBearerAuth()
  @CustomerOnly()
  // 20 per hour per account (code review finding 2: phones behind one NAT share an address), and a looser 120 per hour per
  // address for the global throttler, which runs before authentication (architect review finding 15).
  @Throttle({ default: { limit: 120, ttl: 3_600_000 } })
  @ThrottlePerUser(20, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Get('detector-model')
  @ApiOperation({
    summary: 'The active on-device detector model with a 300 s download link (M9-1a; accounts with ROOM_DETECTOR and capture only)',
  })
  @ApiQuery({
    name: 'caps',
    required: false,
    type: String,
    description:
      'M9-1g capability marker: comma-separated tokens the client understands. `computeUnits` means it applies the model\'s computeUnits. A model whose row names computeUnits is answered DETECTOR_NONE to a client without this token (older builds would run it on the Neural Engine, where it fails parity).',
  })
  @ApiOkResponse({ type: DetectorModelResponse })
  @ApiNotFoundResponse({
    type: ApiErrorDto,
    description: 'DETECTOR_DISABLED: no ROOM_DETECTOR flag or no capture in the plan. DETECTOR_NONE: no active model, the private store is off, or the active model needs a capability the client did not announce (`caps`).',
  })
  detectorModel(@CurrentUser() user: AuthUser, @Query('caps') caps?: string): Promise<DetectorModelResponse> {
    return this.detector.activeFor(user.id, caps);
  }
}
