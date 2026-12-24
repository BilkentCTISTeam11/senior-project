import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import { AdminPlacementController, PlacementRuleDto } from './admin-placement.controller';

const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  transformOptions: { enableImplicitConversion: true },
});
const oldFields = {
  defaultAnchor: 'WALL',
  defaultFixture: 'SCONCE',
  allowedAnchors: ['WALL', 'FLOOR'],
};
const parse = (extra: object) =>
  pipe.transform(
    { ...oldFields, ...extra },
    { type: 'body', metatype: PlacementRuleDto },
  ) as Promise<PlacementRuleDto>;

describe('admin support capability raw JSON validation', () => {
  it.each([true, false])('accepts literal %s', async (carriesItems) => {
    expect((await parse({ carriesItems })).carriesItems).toBe(carriesItems);
  });
  it('keeps omission absent', async () => {
    expect((await parse({})).carriesItems).toBeUndefined();
  });
  it.each([null, 'true', 'false', '0', '1', 0, 1, [], [true], {}])(
    'rejects %j before implicit Boolean conversion',
    async (carriesItems) => {
      await expect(parse({ carriesItems })).rejects.toThrow();
    },
  );
});

describe('admin support upsert and transactional resolved audit', () => {
  it('exposes support without changing existing overview mismatch counts', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValue([{ category_id: 'owned', products: 7, mismatched: 2 }]);
    const prisma = {
      placementType: { findMany: vi.fn().mockResolvedValue([]) },
      product: { groupBy: vi.fn().mockResolvedValue([]) },
      proxyMeshTemplate: { groupBy: vi.fn().mockResolvedValue([]) },
      categoryPlacementRule: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ categoryId: 'owned', ...oldFields, carriesItems: true }]),
      },
      category: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ id: 'owned', name: 'Owned', status: 'ACTIVE', parentId: null }]),
      },
      $queryRaw: queryRaw,
    };
    const controller = new AdminPlacementController(
      prisma as unknown as PrismaService,
      {} as AuditService,
    );
    expect((await controller.overview()).rules).toEqual([
      { categoryId: 'owned', ...oldFields, carriesItems: true, products: 7, mismatched: 2 },
    ]);
    const sql = (queryRaw.mock.calls[0]![0] as TemplateStringsArray).join('');
    expect(sql).toContain('NOT (p.anchor_type = ANY (r.allowed_anchors))');
    expect(sql).not.toContain('carries_items');
  });

  it.each([
    [true, undefined, true],
    [false, undefined, false],
    [undefined, true, true],
    [undefined, false, false],
    [undefined, undefined, false],
  ])('writes %s preserving previous %s → %s', async (supplied, previous, expected) => {
    const rule = { categoryId: 'owned', ...oldFields, carriesItems: previous ?? false };
    const upsert = vi.fn(async ({ create, update }: { create: object; update: object }) => ({
      ...rule,
      ...(previous === undefined ? create : update),
    }));
    const tx = { categoryPlacementRule: { upsert } };
    const prisma = {
      category: { findUnique: vi.fn().mockResolvedValue({ name: 'Owned category' }) },
      $transaction: vi.fn(async (fn: (value: typeof tx) => unknown) => fn(tx)),
    };
    const record = vi.fn();
    const controller = new AdminPlacementController(
      prisma as unknown as PrismaService,
      { record } as unknown as AuditService,
    );
    const dto = await parse(supplied === undefined ? {} : { carriesItems: supplied });
    expect((await controller.setRule('owned', dto, { id: 'admin' } as AuthUser)).carriesItems).toBe(
      expected,
    );
    const args = upsert.mock.calls[0]![0];
    for (const data of [args.create, args.update]) {
      expect(data).toMatchObject(oldFields);
      if (supplied === undefined) expect(data).not.toHaveProperty('carriesItems');
      else expect(data).toHaveProperty('carriesItems', supplied);
    }
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'placement.rule_set',
        targetId: 'owned',
        metadata: { ...oldFields, carriesItems: expected },
      }),
      tx,
    );
  });
});

describe('CV2-09a1 recess capability and fallback depth on the rule PUT', () => {
  it.each([true, false])('accepts literal acceptsRecessed %s and keeps omission absent', async (acceptsRecessed) => {
    expect((await parse({ acceptsRecessed })).acceptsRecessed).toBe(acceptsRecessed);
    expect((await parse({})).acceptsRecessed).toBeUndefined();
    expect((await parse({})).defaultRecessDepth).toBeUndefined();
  });
  it.each([null, 'true', 'false', '0', '1', 0, 1, [], [true], {}])('rejects acceptsRecessed %j before implicit Boolean conversion', async (acceptsRecessed) => {
    await expect(parse({ acceptsRecessed })).rejects.toThrow();
  });
  it.each([0.005, 0.01, 0.2, 1.5, null])('accepts defaultRecessDepth %j (null clears)', async (defaultRecessDepth) => {
    expect((await parse({ defaultRecessDepth })).defaultRecessDepth).toBe(defaultRecessDepth);
  });
  it.each([0, 0.004, 1e-9, -0.2, 1.5000001, 2, '0.2', '', true, false, [0.2], {}, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('rejects defaultRecessDepth %j', async (defaultRecessDepth) => {
    await expect(parse({ defaultRecessDepth })).rejects.toThrow();
  });

  const run = async (extra: object, previous?: { acceptsRecessed: boolean; defaultRecessDepth: number | null }) => {
    const rule = { categoryId: 'owned', ...oldFields, carriesItems: false, acceptsRecessed: false, defaultRecessDepth: null as number | null };
    const upsert = vi.fn(async ({ create, update }: { create: object; update: object }) => ({ ...rule, ...(previous ? { ...previous, ...update } : create) }));
    const findUnique = vi.fn().mockResolvedValue({ updatedAt: new Date('2026-10-27T10:00:00.000Z') });
    const tx = { categoryPlacementRule: { upsert, findUnique } };
    const prisma = {
      category: { findUnique: vi.fn().mockResolvedValue({ name: 'Owned category' }) },
      $transaction: vi.fn(async (fn: (value: typeof tx) => unknown) => fn(tx)),
    };
    const record = vi.fn();
    const controller = new AdminPlacementController(prisma as unknown as PrismaService, { record } as unknown as AuditService);
    const result = await controller.setRule('owned', await parse(extra), { id: 'admin' } as AuthUser);
    return { result, findUnique, upsert, args: upsert.mock.calls[0]![0] as { create: Record<string, unknown>; update: Record<string, unknown> }, record };
  };

  it('omitted recess fields are absent from both branches (create false/null, update preserves)', async () => {
    const { args, record, result } = await run({}, { acceptsRecessed: true, defaultRecessDepth: 0.2 });
    for (const data of [args.create, args.update]) {
      expect(data).not.toHaveProperty('acceptsRecessed');
      expect(data).not.toHaveProperty('defaultRecessDepth');
    }
    expect(result).toMatchObject({ acceptsRecessed: true, defaultRecessDepth: 0.2 });
    expect(record.mock.calls[0]![0].metadata).toMatchObject({ acceptsRecessed: true, defaultRecessDepth: 0.2 });
    const created = await run({});
    expect(created.result).toMatchObject({ acceptsRecessed: false, defaultRecessDepth: null });
  });

  it('writes supplied values, null clears only the default, and the old fields keep their semantics', async () => {
    const set = await run({ acceptsRecessed: true, defaultRecessDepth: 0.2 });
    for (const data of [set.args.create, set.args.update]) expect(data).toMatchObject({ ...oldFields, acceptsRecessed: true, defaultRecessDepth: 0.2 });
    const cleared = await run({ defaultRecessDepth: null }, { acceptsRecessed: true, defaultRecessDepth: 0.2 });
    expect(cleared.args.update).toHaveProperty('defaultRecessDepth', null);
    expect(cleared.args.update).not.toHaveProperty('acceptsRecessed');
    expect(cleared.result).toMatchObject({ acceptsRecessed: true, defaultRecessDepth: null });
    expect(cleared.args.update).toMatchObject({ defaultFixture: 'SCONCE' });
    // Unchanged legacy semantics: an omitted defaultFixture still resets to NONE.
    const noFixture = await run({ defaultFixture: undefined });
    expect(noFixture.args.update).toMatchObject({ defaultFixture: 'NONE' });
  });

  it('F-04: an optional expectedUpdatedAt makes a stale rule write a 409 before any upsert', async () => {
    const stale = run({ expectedUpdatedAt: '2026-10-27T09:00:00.000Z' }, { acceptsRecessed: true, defaultRecessDepth: 0.2 });
    await expect(stale).rejects.toMatchObject({ status: 409, response: { code: 'RULE_REVISION_STALE' } });
    const fresh = await run({ expectedUpdatedAt: '2026-10-27T10:00:00.000Z' }, { acceptsRecessed: true, defaultRecessDepth: 0.2 });
    expect(fresh.upsert).toHaveBeenCalledTimes(1);
    expect(fresh.args.update).not.toHaveProperty('expectedUpdatedAt');
    expect(fresh.args.create).not.toHaveProperty('expectedUpdatedAt');
    const without = await run({});
    expect(without.findUnique).not.toHaveBeenCalled();
    for (const expectedUpdatedAt of [5, 'soon', null]) await expect(parse({ expectedUpdatedAt })).rejects.toThrow();
  });

  it('exposes both fields in the overview without touching the mismatch counts SQL', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ category_id: 'owned', products: 1, mismatched: 0 }]);
    const prisma = {
      placementType: { findMany: vi.fn().mockResolvedValue([]) },
      product: { groupBy: vi.fn().mockResolvedValue([]) },
      proxyMeshTemplate: { groupBy: vi.fn().mockResolvedValue([]) },
      categoryPlacementRule: { findMany: vi.fn().mockResolvedValue([{ categoryId: 'owned', ...oldFields, carriesItems: false, acceptsRecessed: true, defaultRecessDepth: 0.2 }]) },
      category: { findMany: vi.fn().mockResolvedValue([]) },
      $queryRaw: queryRaw,
    };
    const controller = new AdminPlacementController(prisma as unknown as PrismaService, {} as AuditService);
    expect((await controller.overview()).rules[0]).toMatchObject({ acceptsRecessed: true, defaultRecessDepth: 0.2 });
    const sql = (queryRaw.mock.calls[0]![0] as TemplateStringsArray).join('');
    expect(sql).not.toContain('recess');
  });
});

describe('task 63 soft-host fields on the admin rule DTO', () => {
  it('accepts slugs and a fraction, keeps omission absent, null clears the fraction', async () => {
    const ok = await parse({ softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 });
    expect(ok.softHostGuests).toEqual(['kirlent']);
    expect(ok.softHostSeatFraction).toBe(0.5);
    const none = await parse({});
    expect(none.softHostGuests).toBeUndefined();
    expect(none.softHostSeatFraction).toBeUndefined();
    expect((await parse({ softHostSeatFraction: null })).softHostSeatFraction).toBeNull();
    expect((await parse({ softHostGuests: [] })).softHostGuests).toEqual([]);
  });
  it.each([
    { softHostSeatFraction: 0.01 }, { softHostSeatFraction: 1 }, { softHostSeatFraction: 'x' },
    { softHostGuests: ['Kirlent'] }, { softHostGuests: ['a b'] }, { softHostGuests: 'kirlent' },
    { softHostGuests: Array.from({ length: 9 }, (_, i) => `s${i}`) },
  ])('rejects %j', async (extra) => {
    await expect(parse(extra)).rejects.toThrow();
  });
});

describe('task 63 soft-host rule PUT: leaf guests and guests + fraction together', () => {
  const put = async (extra: object, current: { softHostGuests: string[]; softHostSeatFraction: number | null } | null, leaves: string[]) => {
    const upsert = vi.fn(async ({ create, update }: { create: object; update?: object }) => ({ categoryId: 'owned', ...create, ...update }));
    const tx = {
      categoryPlacementRule: { upsert, findUnique: vi.fn().mockResolvedValue(current) },
      category: { findMany: vi.fn().mockResolvedValue(leaves.map((slug) => ({ slug }))) },
    };
    const prisma = {
      category: { findUnique: vi.fn().mockResolvedValue({ name: 'Owned', slug: 'kanepe' }) },
      $transaction: vi.fn(async (fn: (value: typeof tx) => unknown) => fn(tx)),
    };
    const controller = new AdminPlacementController(prisma as unknown as PrismaService, { record: vi.fn() } as unknown as AuditService);
    const call = async () => controller.setRule('00000000-0000-4000-8000-000000000001', await parse(extra), { id: 'admin' } as AuthUser);
    return { call, upsert };
  };
  it('accepts guests with a fraction when every guest is a leaf category', async () => {
    const { call, upsert } = await put({ softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 }, null, ['kirlent']);
    await call();
    expect(upsert.mock.calls[0]![0].create).toMatchObject({ softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 });
  });
  it('refuses an unknown or non-leaf guest slug', async () => {
    const { call } = await put({ softHostGuests: ['kirlent', 'nope'], softHostSeatFraction: 0.5 }, null, ['kirlent']);
    await expect(call()).rejects.toMatchObject({ response: { code: 'PLACEMENT_SOFT_HOST_GUEST', details: { unknown: ['nope'] } } });
  });
  it.each([
    [{ softHostGuests: ['kirlent'] }, null],
    [{ softHostSeatFraction: 0.5 }, null],
    [{ softHostSeatFraction: null }, { softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 }],
    [{ softHostGuests: [] }, { softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 }],
  ])('refuses a one-sided edit %j', async (extra, current) => {
    const { call } = await put(extra, current, ['kirlent']);
    await expect(call()).rejects.toMatchObject({ response: { code: 'PLACEMENT_SOFT_HOST' } });
  });
  it('clears both together', async () => {
    const { call, upsert } = await put({ softHostGuests: [], softHostSeatFraction: null }, { softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 }, []);
    await call();
    expect(upsert.mock.calls[0]![0].update).toMatchObject({ softHostGuests: [], softHostSeatFraction: null });
  });
});
