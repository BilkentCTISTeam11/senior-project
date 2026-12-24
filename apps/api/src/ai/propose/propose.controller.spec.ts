import { PATH_METADATA } from '@nestjs/common/constants';
import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { AiErrorFilter } from '../ai-http';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { AcceptDto, AlternativesDto, DesignProposeDto } from './propose.dto';
import { AiProposeController } from './propose.controller';

// The same options as apps/api/src/main.ts.
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const body = <T>(metatype: new () => T, value: unknown): Promise<T> => pipe.transform(value, { type: 'body', metatype }) as Promise<T>;

describe('AiProposeController routes', () => {
  it('alternatives is POST :id/ai/alternatives, 200, customer-only, with the AI error filter and a per-user throttle of 20 per minute', () => {
    const handler = AiProposeController.prototype.alternativesFor;
    expect(Reflect.getMetadata(PATH_METADATA, AiProposeController)).toBe('designs');
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/ai/alternatives');
    expect(Reflect.getMetadata('__httpCode__', handler)).toBe(200);
    expect(Reflect.getMetadata(ROLES_KEY, AiProposeController)).toEqual(['END_USER']);
    expect(Reflect.getMetadata('__guards__', handler)).toContain(AiUserThrottlerGuard);
    expect(Reflect.getMetadata('__exceptionFilters__', AiProposeController)).toContain(AiErrorFilter);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(20);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
    // propose keeps its own 5 per minute, accept stays unthrottled
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', AiProposeController.prototype.propose)).toBe(5);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', AiProposeController.prototype.accept)).toBeUndefined();
  });

  it('delegates: alternatives to the alternatives service with the user, accept with the applied block', async () => {
    const service = { accept: vi.fn(async () => ({ ok: true })) };
    const alternatives = { alternatives: vi.fn(async () => ({ alternatives: [], more: false })) };
    const controller = new AiProposeController(service as never, alternatives as never);
    const dto = { requestKey: 'k', slotId: 's1' } as AlternativesDto;
    await controller.alternativesFor({ id: 'u1' } as never, 'd1', dto);
    expect(alternatives.alternatives).toHaveBeenCalledWith('u1', 'd1', dto);
    // S3.1: the legacy client counts are not passed on; the approval claim and the saved version are.
    await controller.accept({ id: 'u1' } as never, 'd1', { requestKey: 'k', applied: { itemCount: 3, totalTry: 10 }, savedVersion: 4, approvedPartial: true } as AcceptDto);
    expect(service.accept).toHaveBeenCalledWith('u1', 'd1', 'k', { savedVersion: 4, approvedPartial: true });
    await controller.accept({ id: 'u1' } as never, 'd1', { requestKey: 'k' } as AcceptDto);
    expect(service.accept).toHaveBeenLastCalledWith('u1', 'd1', 'k', {});
  });
});

describe('AcceptDto applied (S3)', () => {
  it('accepts the old body and a nested applied object under forbidNonWhitelisted', async () => {
    await expect(body(AcceptDto, { requestKey: 'key-1' })).resolves.toMatchObject({ requestKey: 'key-1' });
    const out = await body(AcceptDto, { requestKey: 'key-1', applied: { itemCount: 12, totalTry: 45_000.5 } });
    expect(out.applied).toEqual({ itemCount: 12, totalTry: 45_000.5 });
    await expect(body(AcceptDto, { requestKey: 'key-1', applied: { itemCount: 0, totalTry: 0 } })).resolves.toBeDefined();
    await expect(body(AcceptDto, { requestKey: 'key-1', applied: { itemCount: 200, totalTry: 1 } })).resolves.toBeDefined();
  });
  it('rejects out-of-range or unknown applied fields', async () => {
    for (const applied of [{ itemCount: 201, totalTry: 1 }, { itemCount: -1, totalTry: 1 }, { itemCount: 1.5, totalTry: 1 }, { itemCount: 1, totalTry: -10_000_001 }, { itemCount: 1, totalTry: 1, suggestionsAccepted: 201 }, { itemCount: 1, totalTry: 1, suggestionsOffered: -1 }, { itemCount: 1 }, { itemCount: 1, totalTry: 1, extra: true }, 'x']) {
      await expect(body(AcceptDto, { requestKey: 'key-1', applied }), JSON.stringify(applied)).rejects.toMatchObject({ status: 400 });
    }
    await expect(body(AcceptDto, { requestKey: 'key-1', other: 1 })).rejects.toMatchObject({ status: 400 });
  });
  it('AI-20a: a negative applied total (accepted removals) and the suggestion counts are accepted', async () => {
    const applied = { itemCount: 0, totalTry: -1250.5, suggestionsOffered: 3, suggestionsAccepted: 1 };
    await expect(body(AcceptDto, { requestKey: 'key-1', applied })).resolves.toMatchObject({ applied });
  });
});

describe('AlternativesDto', () => {
  const ok = { requestKey: 'key-1', slotId: 's4-o2' };
  it('takes the documented body', async () => {
    await expect(body(AlternativesDto, ok)).resolves.toMatchObject(ok);
    const full = await body(AlternativesDto, { ...ok, exclude: [`00000000-0000-4000-8000-${'1'.padStart(12, '0')}`], maxUnitPrice: 1500.5, limit: 4 });
    expect(full).toMatchObject({ maxUnitPrice: 1500.5, limit: 4 });
    await expect(body(AlternativesDto, { ...ok, exclude: Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`) })).resolves.toBeDefined();
  });
  it('rejects bad keys, slot ids, excludes, caps and limits', async () => {
    const bad: Record<string, unknown>[] = [
      { ...ok, requestKey: 'has space' }, { ...ok, requestKey: '' }, { ...ok, slotId: '' }, { ...ok, slotId: 's 1' }, { ...ok, slotId: 'x'.repeat(41) },
      { ...ok, exclude: ['not-a-uuid'] }, { ...ok, exclude: Array.from({ length: 41 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`) },
      { ...ok, maxUnitPrice: 0 }, { ...ok, maxUnitPrice: -5 }, { ...ok, limit: 0 }, { ...ok, limit: 5 }, { ...ok, limit: 1.5 }, { ...ok, nope: 1 },
    ];
    for (const value of bad) await expect(body(AlternativesDto, value), JSON.stringify(value)).rejects.toMatchObject({ status: 400 });
  });
});

describe('DesignProposeDto brief (AI-12 F6)', () => {
  const ok = { requestKey: 'k1', baseVersion: 0, priceBand: { min: 0, max: 50_000 }, mode: 'FULL_ROOM' };
  it('accepts a raw brief of up to 8000 characters (normalised to 2000 later) and rejects 8001', async () => {
    await expect(body(DesignProposeDto, { ...ok, brief: 'x'.repeat(8000) })).resolves.toMatchObject({ brief: 'x'.repeat(8000) });
    await expect(body(DesignProposeDto, { ...ok, brief: `${'a '.repeat(3999)}a` })).resolves.toBeDefined();
    await expect(body(DesignProposeDto, { ...ok, brief: 'x'.repeat(8001) })).rejects.toMatchObject({ status: 400 });
    await expect(body(DesignProposeDto, { ...ok, brief: '' })).rejects.toMatchObject({ status: 400 });
  });
  it('AI-14 F8: priceBand is optional (no budget); when sent it needs both min and max', async () => {
    const { priceBand: _band, ...noBand } = ok;
    expect((await body(DesignProposeDto, { ...noBand, brief: 'salon' })).priceBand).toBeUndefined();
    await expect(body(DesignProposeDto, { ...ok, brief: 'salon', priceBand: { max: 50_000 } })).rejects.toMatchObject({ status: 400 });
    await expect(body(DesignProposeDto, { ...ok, brief: 'salon', priceBand: { min: 0 } })).rejects.toMatchObject({ status: 400 });
  });
  it('AI-15: locale is optional and only tr or en', async () => {
    expect((await body(DesignProposeDto, { ...ok, brief: 'salon' })).locale).toBeUndefined();
    expect((await body(DesignProposeDto, { ...ok, brief: 'salon', locale: 'en' })).locale).toBe('en');
    await expect(body(DesignProposeDto, { ...ok, brief: 'salon', locale: 'de' })).rejects.toMatchObject({ status: 400 });
  });
});


describe('AI-24 receipt recovery route', () => {
  it('is a guarded read-only receipt path and delegates without a body', async () => {
    const handler = AiProposeController.prototype.proposalReceipt;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/ai/proposals/:requestKey');
    expect(Reflect.getMetadata('__guards__', handler)).toContain(AiUserThrottlerGuard);
    const service = { proposalReceipt: vi.fn(async () => ({ replayed: true })) };
    const controller = new AiProposeController(service as never, {} as never);
    await controller.proposalReceipt({ id: 'u1' } as never, 'd1', 'key-1');
    expect(service.proposalReceipt).toHaveBeenCalledExactlyOnceWith('u1', 'd1', 'key-1');
  });
});
