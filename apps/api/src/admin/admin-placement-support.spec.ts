import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import { AdminPlacementController, RuleDto } from './admin-placement.controller';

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
    { type: 'body', metatype: RuleDto },
  ) as Promise<RuleDto>;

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
