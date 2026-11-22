import { PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { AiErrorFilter } from '../ai-http';
import { ListingDraftController } from './listing-draft.controller';

describe('ListingDraftController', () => {
  it('exposes the vendor-only 200 route with UUID validation, AI filter and throttle', () => {
    const handler = ListingDraftController.prototype.draft;
    expect(Reflect.getMetadata(PATH_METADATA, ListingDraftController)).toBe('vendor/products');
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/ai/listing-draft');
    expect(Reflect.getMetadata('__httpCode__', handler)).toBe(200);
    expect(Reflect.getMetadata(ROLES_KEY, ListingDraftController)).toEqual(['VENDOR_USER']);
    expect(Reflect.getMetadata('__exceptionFilters__', ListingDraftController)).toContain(AiErrorFilter);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(10);
    expect(Reflect.getMetadata(ROUTE_ARGS_METADATA, ListingDraftController, 'draft')).toBeDefined();
  });

  it('passes vendor/product IDs and cancels only on premature disconnect', async () => {
    const service = { draft: vi.fn(async (_v: string, _p: string, signal: AbortSignal) => signal) };
    const controller = new ListingDraftController(service as never);
    let close = () => {};
    const res = { writableFinished: false, on: (_event: string, listener: () => void) => { close = listener; } };
    await controller.draft('v1', 'p1', {}, res as never);
    const signal = service.draft.mock.calls[0]![2];
    expect(service.draft).toHaveBeenCalledWith('v1', 'p1', signal);
    res.writableFinished = true; close(); expect(signal.aborted).toBe(false);
    res.writableFinished = false; close(); expect(signal.aborted).toBe(true);
  });
});
