import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiDefaultResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { ApiErrorDto } from '../../common/dto/api-error.response';
import { ThrottlePerUser } from '../../rate-limit/per-user-throttle';
import { RoomMatchResponse } from './room-match.response';
import { RoomMatchService } from './room-match.service';

/** M9-4 §3.3: the matcher's proposal for a scanned room (owner only). The decision and apply routes arrive with the editor (P1c). */
@ApiTags('rooms')
@ApiDefaultResponse({ type: ApiErrorDto })
@ApiBearerAuth()
@CustomerOnly()
@Controller('rooms/:roomId/match')
export class RoomMatchController {
  constructor(private readonly match: RoomMatchService) {}

  // The editor polls every 5 s for up to 5 minutes while a run is QUEUED or RUNNING (§3.3): 600 per hour per account covers that twice.
  @Throttle({ default: { limit: 2400, ttl: 3_600_000 } })
  @ThrottlePerUser(600, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Get()
  @ApiOperation({ summary: 'The latest scan-to-editor match run of one room (M9-4; owner only)' })
  @ApiOkResponse({ type: RoomMatchResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'MATCH_DISABLED: the matcher is off or the account has no ROOM_DETECTOR feature. NOT_FOUND: not the caller\'s room, or it was deleted.' })
  latest(@CurrentUser() user: AuthUser, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.match.latest(user.id, roomId);
  }
}
