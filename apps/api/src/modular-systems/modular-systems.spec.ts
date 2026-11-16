import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { parseModularPairs } from './modular-systems.controller';
import { isDeadlock, modularMappingViolation } from './mapping-errors';
import { CreateModularSystemDto, ModularCandidatesQueryDto, UpdateModularSystemDto } from './modular-systems.dto';
import {
  MODULAR_CANDIDATES_PAGE,
  MODULAR_ROOT_CATEGORY_BY_KIND,
  ModularSystemsService,
  footprintMiss,
  mappingConstraintOf,
  publicMappingOf,
  withKindDefaults,
} from './modular-systems.service';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('MOD-1b parseModularPairs', () => {
  it('reads distinct systemId:rev pairs, lower-cased; missing is empty', () => {
    expect(parseModularPairs(undefined)).toEqual([]);
    expect(parseModularPairs('')).toEqual([]);
    expect(parseModularPairs(` ${uuid(1).toUpperCase()}:2 ,${uuid(2)}:1`)).toEqual([{ systemId: uuid(1), rev: 2 }, { systemId: uuid(2), rev: 1 }]);
  });

  it.each([
    ['a repeated pair', `${uuid(1)}:1,${uuid(1)}:1`],
    ['rev 0', `${uuid(1)}:0`],
    ['no rev', uuid(1)],
    ['not a uuid', 'abc:1'],
    ['17 pairs', Array.from({ length: 17 }, (_, i) => `${uuid(i)}:1`).join(',')],
    ['a repeated parameter', [`${uuid(1)}:1`, `${uuid(2)}:1`]],
  ])('400 PAIRS_INVALID on %s', (_label, raw) => {
    expect(() => parseModularPairs(raw)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'PAIRS_INVALID' }) }));
  });

  it('accepts 16 pairs', () => {
    expect(parseModularPairs(Array.from({ length: 16 }, (_, i) => `${uuid(i)}:1`).join(','))).toHaveLength(16);
  });
});

describe('MOD-1b footprintMiss', () => {
  const fp = { w: 1.388, d: 0.991 };
  it('passes within 1 cm on each axis and reports the deltas in cm beyond it', () => {
    expect(footprintMiss({ width: 1.388 + 0.009, depth: 0.991 - 0.01 }, fp)).toBeNull();
    expect(footprintMiss({ width: 1.388 + 0.011, depth: 0.991 }, fp)).toEqual({ dw: 1.1, dd: 0 });
    expect(footprintMiss({ width: 1.388, depth: 0.991 - 0.02 }, fp)).toEqual({ dw: 0, dd: -2 });
  });
  it('a missing or non-finite dimension is a failure', () => {
    expect(footprintMiss({ width: null, depth: 0.991 }, fp)).toBe('missing');
    expect(footprintMiss({ width: Number.NaN, depth: 0.991 }, fp)).toBe('missing');
  });
});

describe('MOD-1b mappingConstraintOf', () => {
  it('names the trigger constraint from the error text, a P2002 as a partial unique, anything else as null', () => {
    expect(mappingConstraintOf(new Error('ERROR: modular_mapping_one_system: A product belongs to one modular system'))).toBe('modular_mapping_one_system');
    expect(mappingConstraintOf(new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'x' }))).toBe('modular_system_products_product_uniq');
    expect(mappingConstraintOf(new Error('connection reset'))).toBeNull();
  });
});

describe('MOD-1b mapping-errors', () => {
  it('finds a trigger refusal by its constraint field or message prefix, nested in the adapter error', () => {
    expect(modularMappingViolation({ meta: { driverAdapterError: { cause: { code: '23514', constraint: 'modular_mapping_vendor_match' } } } })).toBe('modular_mapping_vendor_match');
    expect(modularMappingViolation({ cause: { originalMessage: 'modular_mapping_product_shape: A modular module product is…' } })).toBe('modular_mapping_product_shape');
    expect(modularMappingViolation({ code: '23514', constraint: 'family_vendor_match' })).toBeNull();
  });
  it('detects a deadlock', () => {
    expect(isDeadlock({ cause: { originalCode: '40P01' } })).toBe(true);
    expect(isDeadlock(new Error('deadlock detected'))).toBe(true);
    expect(isDeadlock(new Error('timeout'))).toBe(false);
  });
});

describe('MOD-2 candidates', () => {
  const dto = (plain: object) => plainToInstance(ModularCandidatesQueryDto, plain);
  it('query: q 1..100 chars, page a positive integer; both optional', () => {
    expect(validateSync(dto({}))).toHaveLength(0);
    expect(validateSync(dto({ q: 'dove', page: '2' }))).toHaveLength(0);
    expect(dto({ page: '2' }).page).toBe(2);
    expect(validateSync(dto({ q: '' }))).not.toHaveLength(0);
    expect(validateSync(dto({ q: 'x'.repeat(101) }))).not.toHaveLength(0);
    expect(validateSync(dto({ page: '0' }))).not.toHaveLength(0);
  });

  function service(system: { vendorId: string; categoryId: string } | null, rows: unknown[] = []) {
    const prisma = {
      modularSystem: { findUnique: vi.fn().mockResolvedValue(system) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'cat-root' }, { id: 'cat-leaf' }]),
      product: { findMany: vi.fn().mockResolvedValue(rows), count: vi.fn().mockResolvedValue(rows.length) },
    };
    return { prisma, svc: new ModularSystemsService(prisma as never, {} as never, {} as never) };
  }

  it('404 for an unknown system', async () => {
    await expect(service(null).svc.candidates('x', {})).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });

  it('filters by the system vendor and category subtree, never by the query; 50 per page; name search', async () => {
    const { prisma, svc } = service({ vendorId: 'v1', categoryId: 'c1' });
    await svc.candidates('s1', { q: 'Dove', page: 3 });
    const arg = prisma.product.findMany.mock.calls[0]![0];
    expect(arg.where).toEqual({
      vendorId: 'v1', deletedAt: null, status: { not: 'DELETED' },
      categoryId: { in: ['cat-root', 'cat-leaf'] }, name: { contains: 'Dove', mode: 'insensitive' },
    });
    expect(arg.take).toBe(MODULAR_CANDIDATES_PAGE);
    expect(arg.skip).toBe(2 * MODULAR_CANDIDATES_PAGE);
  });

  it('shapes rows: price as a number, current media, variants, mappedAt only when mapped here', async () => {
    const row = (id: string, mapped: boolean) => ({
      id, name: id, status: 'ACTIVE', width: 1, depth: 2, price: { toString: () => '12.50' },
      images: [{ url: 'https://x/t.webp' }], assets: [{ glbUrl: 'https://x/a.glb', mobileGlbUrl: null }],
      variants: [{ id: 'va', name: 'Gri', available: true }],
      modularMappings: mapped ? [{ moduleKey: 'corner', finishKey: 'dove' }] : [],
    });
    const { svc } = service({ vendorId: 'v1', categoryId: 'c1' }, [row('a', true), { ...row('b', false), images: [], assets: [] }]);
    const res = await svc.candidates('s1', {});
    expect(res).toMatchObject({ total: 2, page: 1, pageSize: 50 });
    expect(res.items[0]).toEqual({
      id: 'a', name: 'a', status: 'ACTIVE', width: 1, depth: 2, price: 12.5, thumbnailUrl: 'https://x/t.webp',
      glbUrl: 'https://x/a.glb', mobileGlbUrl: null, variants: [{ id: 'va', name: 'Gri', available: true }],
      mappedAt: { moduleKey: 'corner', finishKey: 'dove' },
    });
    expect(res.items[1]).toMatchObject({ thumbnailUrl: null, glbUrl: null, mobileGlbUrl: null });
    expect(res.items[1]).not.toHaveProperty('mappedAt');
  });
});

describe('MOD-9a kind', () => {
  const create = (plain: object) => plainToInstance(CreateModularSystemDto, { vendorId: uuid(1), name: 'Iris CX', slug: 'iris-cx', categoryId: uuid(2), ...plain });

  it('create DTO: kind optional (SOFA by default in the service), SOFA or STORAGE only', () => {
    expect(validateSync(create({}))).toHaveLength(0);
    expect(validateSync(create({ kind: 'SOFA' }))).toHaveLength(0);
    expect(validateSync(create({ kind: 'STORAGE' }))).toHaveLength(0);
    expect(validateSync(create({ kind: 'WARDROBE' }))).not.toHaveLength(0);
    expect(validateSync(create({ kind: 'storage' }))).not.toHaveLength(0);
  });

  it('the update DTO has no kind field (immutable)', () => {
    expect(Object.keys(plainToInstance(UpdateModularSystemDto, { contentVersion: 1, name: 'x' }))).not.toContain('kind');
  });

  it('category roots by kind', () => {
    expect(MODULAR_ROOT_CATEGORY_BY_KIND).toEqual({ SOFA: 'moduler-kanepe', STORAGE: 'depolama' });
  });

  it('withKindDefaults: a STORAGE revision without rules.openEnd gets ALLOW; nothing else changes', () => {
    const payload = { payloadVersion: 1, rules: { maxModules: 8 } };
    expect(withKindDefaults(payload, 'STORAGE')).toEqual({ payloadVersion: 1, rules: { maxModules: 8, openEnd: 'ALLOW' } });
    expect(payload.rules).toEqual({ maxModules: 8 });
    expect(withKindDefaults(payload, 'SOFA')).toBe(payload);
    const given = { rules: { maxModules: 8, openEnd: 'WARN' } };
    expect(withKindDefaults(given, 'STORAGE')).toBe(given);
    const noRules = { payloadVersion: 1 };
    expect(withKindDefaults(noRules, 'STORAGE')).toBe(noRules);
    const arrayRules = { rules: [] };
    expect(withKindDefaults(arrayRules, 'STORAGE')).toBe(arrayRules);
  });

  function service(category: { slug: string; parent?: { slug: string; parent?: { slug: string } | null } | null } | null) {
    const prisma = {
      vendorProfile: { findUnique: vi.fn().mockResolvedValue({ id: uuid(1) }) },
      category: { findUnique: vi.fn().mockResolvedValue(category) },
      $transaction: vi.fn().mockRejectedValue(new Error('reached the write')),
    };
    return new ModularSystemsService(prisma as never, {} as never, {} as never);
  }
  const dto = (kind?: 'SOFA' | 'STORAGE') => ({ vendorId: uuid(1), name: 'Iris CX', slug: 'iris-cx', categoryId: uuid(2), ...(kind ? { kind } : {}) });

  it.each([
    ['STORAGE', { slug: 'depolama' }],
    ['STORAGE', { slug: 'raf', parent: { slug: 'kitaplik', parent: { slug: 'depolama' } } }],
    ['SOFA', { slug: 'moduler-kanepe' }],
    [undefined, { slug: 'kose', parent: { slug: 'moduler-kanepe' } }],
  ] as const)('accepts a %s system in its root subtree', async (kind, category) => {
    await expect(service(category).create(dto(kind), { id: 'admin' } as never)).rejects.toThrow('reached the write');
  });

  it.each([
    ['STORAGE', { slug: 'moduler-kanepe' }, 'depolama'],
    ['SOFA', { slug: 'kitaplik', parent: { slug: 'depolama' } }, 'moduler-kanepe'],
    [undefined, { slug: 'depolama' }, 'moduler-kanepe'],
    ['STORAGE', null, 'depolama'],
  ] as const)('refuses a %s system outside its root and names the root', async (kind, category, root) => {
    await expect(service(category).create(dto(kind), { id: 'admin' } as never)).rejects.toMatchObject({
      response: { code: 'MODULAR_CATEGORY_INVALID', message: `The category is not ${root} or one of its descendants.`, details: { kind: kind ?? 'SOFA', root } },
    });
  });

  it('the public mapping entry carries the product dimensions', () => {
    const entry = publicMappingOf({
      moduleKey: 'cx1', finishKey: 'brown',
      product: { id: 'p', name: 'CX-1', price: { toString: () => '10' } as never, width: 0.415, depth: 0.29, height: 0.305, images: [], assets: [] },
      variant: null,
    } as never);
    expect(entry.product).toEqual({ id: 'p', name: 'CX-1', price: 10, width: 0.415, depth: 0.29, height: 0.305, thumbnail: null, glb: null, mobileGlb: null });
  });
});
