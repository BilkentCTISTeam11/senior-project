import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AppConfigService } from '../../config/app-config.service';
import { AiErrorFilter } from '../ai-http';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { AnonymousChatDto, ChatMessageDto, ChatPageDto } from './chat.dto';
import type { ChatEvent } from './chat.events';
import { ChatService } from './chat.service';

/** JSON encoding escapes newlines inside payloads, so tool/catalogue strings cannot inject SSE events. */
export const encodeChatEvent = (event: ChatEvent) => `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
export function chatStream(res: Response) {
  const close = new AbortController();
  res.on('close', () => { if (!res.writableEnded) close.abort(); });
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  return { signal: close.signal, emit: (event: ChatEvent) => { if (!close.signal.aborted && !res.writableEnded) res.write(encodeChatEvent(event)); } };
}

@ApiTags('chat')
@ApiBearerAuth()
@CustomerOnly()
@UseFilters(AiErrorFilter)
@Controller('chat')
export class ChatController {
  constructor(private readonly service: ChatService) {}
  @Get('status')
  status(@CurrentUser() user: AuthUser) { return this.service.status(user.id); }
  @Post('conversations')
  create(@CurrentUser() user: AuthUser) { return this.service.create(user.id); }
  @Get('conversations')
  list(@CurrentUser() user: AuthUser, @Query() query: ChatPageDto) { return this.service.list(user.id, query.page); }
  @Get('conversations/:id')
  detail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(user.id, id); }
  @Delete('conversations/:id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.remove(user.id, id); }
  @Post('conversations/:id/messages')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiProduces('text/event-stream')
  @ApiOperation({ summary: 'Stream a catalogue assistant turn as typed Server-Sent Events; disconnect aborts generation' })
  @ApiOkResponse({ description: 'tier, delta, tool, products, map, placement, fit, budget, inquiry, modular, notice, usage, done or error SSE events' })
  async send(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChatMessageDto, @Res() res: Response) {
    await this.service.owned(user.id, id); // ownership remains an HTTP 404, before SSE headers
    const stream = chatStream(res);
    try { await this.service.send(user.id, id, dto, stream.emit, stream.signal); }
    finally { if (!res.writableEnded) res.end(); }
  }
}

@ApiTags('chat')
@Public()
@Controller('chat')
export class AnonymousChatController {
  constructor(private readonly service: ChatService, private readonly config: AppConfigService) {}
  @Get('config')
  settings() { return { enabled: this.config.chat.enabled, anonymousEnabled: this.config.chat.anonEnabled }; }
  @Post('anonymous/messages')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @ApiProduces('text/event-stream')
  async send(@Body() dto: AnonymousChatDto, @Res() res: Response) {
    // The service checks the flag before any model or storage operation.
    if (!this.config.chat.enabled || !this.config.chat.anonEnabled) {
      res.status(404).json({ statusCode: 404, code: 'NOT_FOUND', message: 'Not found.' }); return;
    }
    const stream = chatStream(res);
    try { await this.service.anonymous(dto, stream.emit, stream.signal); }
    finally { if (!res.writableEnded) res.end(); }
  }
}
