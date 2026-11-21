import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiDefaultResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiPayloadTooLargeResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { ApiErrorDto } from '../../common/dto/api-error.response';
import { ThrottlePerUser } from '../../rate-limit/per-user-throttle';
import { MatchApplyDto, MatchApplyResponse, MatchDecisionsDto } from './room-match.dto';
import { RoomMatchResponse } from './room-match.response';
import { RoomMatchService } from './room-match.service';

/** M9-4 §3.3 and P1c: the matcher's proposal for a scanned room (owner only), the apply claim and the review state. */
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

  @Throttle({ default: { limit: 600, ttl: 3_600_000 } })
  @ThrottlePerUser(60, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Post('apply')
  @HttpCode(200)
  @ApiOperation({ summary: 'Claim the automatic apply of a proposal on a fresh design (M9-4 P1c; idempotent per applyId; nothing is written to the design)' })
  @ApiOkResponse({ type: MatchApplyResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'MATCH_DISABLED, or NOT_FOUND (room, design or run is not the caller\'s).' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MATCH_APPLY_CLAIMED, MATCH_RUN_STALE, VERSION_CONFLICT (details.currentVersion), DESIGN_NOT_FRESH.' })
  apply(@CurrentUser() user: AuthUser, @Param('roomId', ParseUUIDPipe) roomId: string, @Body() dto: MatchApplyDto) {
    return this.match.apply(user.id, roomId, dto);
  }

  @Throttle({ default: { limit: 2400, ttl: 3_600_000 } })
  @ThrottlePerUser(600, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Patch('decisions')
  @ApiOperation({ summary: 'Record the review state (accepted, swapped, kept, hidden, answered) of scanned objects for one design (M9-4 P1c; idempotent)' })
  @ApiOkResponse({ description: 'The merged review state of the design: `{applied?, entries}`.' })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'MATCH_DISABLED, or NOT_FOUND (room, design or run is not the caller\'s).' })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'DECISION_INVALID: an object not in the proposal, a wrong product or answer.' })
  @ApiPayloadTooLargeResponse({ type: ApiErrorDto, description: 'DECISIONS_TOO_LARGE' })
  decide(@CurrentUser() user: AuthUser, @Param('roomId', ParseUUIDPipe) roomId: string, @Body() dto: MatchDecisionsDto) {
    return this.match.decide(user.id, roomId, dto);
  }
}
