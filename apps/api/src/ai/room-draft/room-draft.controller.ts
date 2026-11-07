import { Body, Controller, HttpCode, Post, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { AiErrorFilter } from '../ai-http';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { RoomDraftDto } from './room-draft.dto';
import { RoomDraftService } from './room-draft.service';

@ApiTags('ai')
@ApiBearerAuth()
@CustomerOnly()
@UseFilters(AiErrorFilter)
@Controller('rooms/ai')
export class RoomDraftController {
  constructor(private readonly service: RoomDraftService) {}

  @Post('draft')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Turn a free-text description into a room draft (the body of POST /rooms/rect or /rooms/polygon). Nothing is saved.' })
  @ApiOkResponse({ description: 'RoomDraftResponse (see AI-05)' })
  draft(@CurrentUser() user: AuthUser, @Body() dto: RoomDraftDto, @Res({ passthrough: true }) res: Response) {
    // A draft has no receipt to replay, so a vanished client has nothing to come back for: abort and save the retry spend.
    const close = new AbortController();
    res.on('close', () => { if (!res.writableFinished) close.abort(); });
    return this.service.draft(user.id, dto, close.signal);
  }
}
