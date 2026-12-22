import { Controller, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorDto } from '../../common/dto/api-error.response';
import { type AuthUser } from '../auth.types';
import { AuthEventsService, type SessionView } from './auth-events.service';

export class SessionViewResponse implements SessionView {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: Boolean, description: 'The session this request was made with' }) current!: boolean;
  @ApiProperty({ type: String, description: 'Coarse device label, e.g. "Chrome · macOS"' }) device!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) surface!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Country code from Cloudflare, when known' }) country!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' }) signedInAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) lastActiveAt!: string;
}

export class SessionListResponse {
  @ApiProperty({ type: [SessionViewResponse] }) sessions!: SessionViewResponse[];
}

export class SessionsClosedResponse {
  @ApiProperty({ type: Number }) closed!: number;
}

/**
 * M3 "my sessions" (docs/architecture/mobile-admin-vendor-access.md O6), for every signed-in account. 404 SESSIONS_OFF while
 * AUTH_EVENTS=off. Closing a session revokes its refresh token and stops its access token at once.
 */
@ApiTags('auth')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('auth/sessions')
export class SessionsController {
  constructor(private readonly events: AuthEventsService) {}

  @Get()
  @ApiOperation({ summary: 'M3: my open sessions (device, surface, country, sign-in and last activity)' })
  @ApiOkResponse({ type: SessionListResponse })
  async list(@CurrentUser() user: AuthUser): Promise<SessionListResponse> {
    return { sessions: await this.events.list(user.id, user.sid) };
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  @Post('others/close')
  @ApiOperation({ summary: 'M3: close every session except this one' })
  @ApiOkResponse({ type: SessionsClosedResponse })
  async closeOthers(@CurrentUser() user: AuthUser): Promise<SessionsClosedResponse> {
    if (!this.events.enabled) throw new NotFoundException({ code: 'SESSIONS_OFF', message: 'The session list is not switched on.' });
    // A token from before M3 carries no session id: then "the others" cannot be told apart, so nothing is kept back.
    const closed = await this.events.close(user.id, user.sid ? { keep: user.sid } : {});
    if (closed) void this.events.record({ userId: user.id, type: 'SESSION_CLOSED', reason: 'self_others', sessionId: user.sid });
    return { closed };
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  @Post(':id/close')
  @ApiOperation({ summary: 'M3: close one of my sessions (this one included); another account\'s session id answers 404' })
  @ApiOkResponse({ type: SessionsClosedResponse })
  async close(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<SessionsClosedResponse> {
    if (!this.events.enabled) throw new NotFoundException({ code: 'SESSIONS_OFF', message: 'The session list is not switched on.' });
    const closed = await this.events.close(user.id, { sessionId: id.slice(0, 64) });
    if (!closed) throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: 'This session is not open.' });
    void this.events.record({ userId: user.id, type: 'SESSION_CLOSED', reason: 'self', sessionId: id.slice(0, 64) });
    return { closed };
  }
}
