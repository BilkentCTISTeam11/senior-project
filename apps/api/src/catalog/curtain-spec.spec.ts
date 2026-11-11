import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertCurtainTypeForActivation, assertCurtainWritable, curtainSpecOf, writeCurtainType } from './curtain-spec';

const code = (fn: () => void): string | undefined => {
  try { fn(); } catch (e) { return (e as BadRequestException).getResponse() ? ((e as BadRequestException).getResponse() as { code: string }).code : undefined; }
  return undefined;
};

describe('CV2-21 21a0 curtain type helpers', () => {
  it('curtainSpecOf exposes the type only while the leaf is perde (R8)', () => {
    expect(curtainSpecOf({ curtainType: 'SHEER' }, 'perde')).toEqual({ curtainType: 'SHEER' });
    expect(curtainSpecOf({ curtainType: 'SHEER' }, 'stor')).toBeNull();
    expect(curtainSpecOf(null, 'perde')).toBeNull();
    expect(curtainSpecOf(undefined, 'perde')).toBeNull();
    // the row is a Prisma row with productId: only curtainType is exposed
    expect(curtainSpecOf({ curtainType: 'DRAPE', productId: 'x' } as { curtainType: 'DRAPE' }, 'perde')).toEqual({ curtainType: 'DRAPE' });
  });

  it('assertCurtainWritable: only an OBJECT in perde; null and undefined are never refused', () => {
    expect(code(() => assertCurtainWritable('OBJECT', 'perde', { curtainType: 'BLACKOUT' }))).toBeUndefined();
    expect(code(() => assertCurtainWritable('OBJECT', 'sofa', { curtainType: 'SHEER' }))).toBe('CURTAIN_TYPE_INVALID');
    expect(code(() => assertCurtainWritable('SURFACE', 'perde', { curtainType: 'SHEER' }))).toBe('CURTAIN_TYPE_INVALID');
    expect(code(() => assertCurtainWritable('OBJECT', 'sofa', null))).toBeUndefined();
    expect(code(() => assertCurtainWritable('OBJECT', 'sofa', undefined))).toBeUndefined();
  });

  it('assertCurtainTypeForActivation: a perde OBJECT needs a type; other products do not', () => {
    expect(code(() => assertCurtainTypeForActivation({ kind: 'OBJECT', curtain: null, category: { slug: 'perde' } }))).toBe('CURTAIN_TYPE_REQUIRED');
    expect(code(() => assertCurtainTypeForActivation({ kind: 'OBJECT', curtain: { curtainType: 'SHEER' }, category: { slug: 'perde' } }))).toBeUndefined();
    expect(code(() => assertCurtainTypeForActivation({ kind: 'OBJECT', curtain: null, category: { slug: 'stor' } }))).toBeUndefined();
    expect(code(() => assertCurtainTypeForActivation({ kind: 'SURFACE', curtain: null, category: { slug: 'perde' } }))).toBeUndefined();
  });

  it('writeCurtainType: upserts a type; removing an existing row bumps the content version itself, removing nothing does not', async () => {
    const calls: string[] = [];
    const tx = (stored: { curtainType: string } | null) =>
      ({
        productCurtainSpec: {
          findUnique: async () => stored,
          upsert: async () => { calls.push('upsert'); },
          delete: async () => { calls.push('delete'); },
        },
        $executeRaw: async () => { calls.push('bump'); },
      }) as never;
    expect(await writeCurtainType(tx(null), 'p', { curtainType: 'SHEER' })).toEqual({ before: null, after: 'SHEER' });
    expect(calls).toEqual(['upsert']);
    calls.length = 0;
    expect(await writeCurtainType(tx({ curtainType: 'SHEER' }), 'p', null)).toEqual({ before: 'SHEER', after: null });
    expect(calls).toEqual(['delete', 'bump']);
    calls.length = 0;
    expect(await writeCurtainType(tx(null), 'p', null)).toEqual({ before: null, after: null });
    expect(calls).toEqual([]);
  });
});
