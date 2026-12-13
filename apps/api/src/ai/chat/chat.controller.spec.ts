import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AnonymousChatDto } from './chat.dto';
import { EventEmitter } from 'node:events';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import type { AuthUser } from '../../auth/auth.types';
import type { AppConfigService } from '../../config/app-config.service';
import { AnonymousChatController, ChatController, chatStream, encodeChatEvent } from './chat.controller';
import type { ChatService } from './chat.service';
function response() {
  const emitter = new EventEmitter();
  const res = { on: emitter.on.bind(emitter), writableEnded: false, status: vi.fn(), setHeader: vi.fn(), flushHeaders: vi.fn(), write: vi.fn(), json: vi.fn(), end: vi.fn() };
  res.status.mockReturnValue(res);
  return { res, emitter, typed: res as unknown as Response };
}
describe('chat SSE controller', () => {
  it('keeps another user conversation failure as HTTP 404 before SSE starts', async () => {
    const service = { owned: vi.fn().mockRejectedValue(new NotFoundException()), send: vi.fn() };
    const controller = new ChatController(service as unknown as ChatService); const r = response();
    await expect(controller.send({ id: 'u' } as AuthUser, 'other', { text: 'hi' }, r.typed)).rejects.toBeInstanceOf(NotFoundException);
    expect(service.owned).toHaveBeenCalledWith('u', 'other'); expect(service.send).not.toHaveBeenCalled();
    expect(r.res.flushHeaders).not.toHaveBeenCalled(); expect(r.res.setHeader).not.toHaveBeenCalled();
  });
  it('frames payload newlines as JSON and aborts on disconnect', () => {
    expect(encodeChatEvent({ event: 'delta', data: { text: 'hi\nevent: done\n\n' } })).toBe('event: delta\ndata: {"text":"hi\\nevent: done\\n\\n"}\n\n');
    const r = response(); const stream = chatStream(r.typed);
    stream.emit({ event: 'delta', data: { text: 'hi' } }); expect(r.res.write).toHaveBeenCalledOnce();
    r.emitter.emit('close'); expect(stream.signal.aborted).toBe(true);
    stream.emit({ event: 'done', data: { messageId: 'x' } }); expect(r.res.write).toHaveBeenCalledOnce();
  });
  it('does not mark a completed response as an abort', () => {
    const r = response(); const stream = chatStream(r.typed); r.res.writableEnded = true; r.emitter.emit('close'); expect(stream.signal.aborted).toBe(false);
  });
  it('returns 404 for disabled anonymous chat before streaming or service execution', async () => {
    const service = { anonymous: vi.fn() }; const r = response();
    const controller = new AnonymousChatController(service as unknown as ChatService, { chat: { enabled: true, anonEnabled: false } } as AppConfigService);
    await controller.send({ text: 'hi' }, r.typed);
    expect(r.res.status).toHaveBeenCalledWith(404); expect(r.res.flushHeaders).not.toHaveBeenCalled(); expect(service.anonymous).not.toHaveBeenCalled();
  });
});

describe('anonymous history validation', () => {
  it('accepts a long generated assistant answer while retaining the user message limit', async () => {
    const dto = (role: string, text: string) => plainToInstance(AnonymousChatDto, { text: 'Continue', history: [{ role, text }] });
    expect(await validate(dto('assistant', 'a'.repeat(5000)))).toEqual([]);
    expect(await validate(dto('assistant', 'a'.repeat(32001)))).not.toEqual([]);
    expect(await validate(dto('user', 'a'.repeat(4001)))).not.toEqual([]);
  });
});
