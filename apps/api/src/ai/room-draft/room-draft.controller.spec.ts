import { PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { AiErrorFilter } from '../ai-http';
import { RoomDraftController } from './room-draft.controller';

describe('RoomDraftController', () => {
  const handler = RoomDraftController.prototype.draft;

  it('is POST /rooms/ai/draft, customer-only, 200 OK, with the AI error filter and the per-user throttle (10 per minute)', () => {
    expect(Reflect.getMetadata(PATH_METADATA, RoomDraftController)).toBe('rooms/ai');
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('draft');
    expect(Reflect.getMetadata('__httpCode__', handler)).toBe(200);
    expect(Reflect.getMetadata(ROLES_KEY, RoomDraftController)).toEqual(['END_USER']);
    expect(Reflect.getMetadata('__guards__', handler)).toContain(AiUserThrottlerGuard);
    expect(Reflect.getMetadata('__exceptionFilters__', RoomDraftController)).toContain(AiErrorFilter);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(10);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
    expect(Reflect.getMetadata(ROUTE_ARGS_METADATA, RoomDraftController, 'draft')).toBeDefined();
  });

  it('aborts the provider call when the client goes away before the answer is written, and not after', async () => {
    const seen: AbortSignal[] = [];
    const service = { draft: vi.fn(async (_u: string, _d: unknown, signal: AbortSignal) => { seen.push(signal); return { ok: true }; }) };
    const controller = new RoomDraftController(service as never);
    const listeners: Record<string, () => void> = {};
    const res = { writableFinished: false, on: (event: string, fn: () => void) => { listeners[event] = fn; } };
    await controller.draft({ id: 'u1' } as never, { text: 'salon' } as never, res as never);
    expect(service.draft).toHaveBeenCalledWith('u1', { text: 'salon' }, seen[0]);
    expect(seen[0]!.aborted).toBe(false);
    res.writableFinished = true;
    listeners.close!();
    expect(seen[0]!.aborted).toBe(false);
    res.writableFinished = false;
    listeners.close!();
    expect(seen[0]!.aborted).toBe(true);
  });
});
