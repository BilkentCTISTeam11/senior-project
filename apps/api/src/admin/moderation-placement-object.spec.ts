import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SettingsService } from '../settings/settings.service';
import { AdminProductModerationService, type QueueFilter } from './admin-product-moderation.service';
import { AdminProductsController } from './admin-products.controller';
import { AdminPlacementController } from './admin-placement.controller';

const row = (id: string, kind: unknown = 'OBJECT', moderatedVersion: number | null = null, takenDownAt: Date | null = null) => ({
  id, kind, moderatedVersion, takenDownAt, deletedAt: null, status: 'ACTIVE', vendorStatus: 'APPROVED', width: 1,
});
function moderationSetup() {
  const badGeometryRead = vi.fn(() => { throw new Error('Unsupported identity reached controlled arithmetic'); });
  const rows = [row('fresh'), row('update', 'OBJECT', 1), row('down', 'OBJECT', 1, new Date()),
    { ...row('surface', 'SURFACE'), get width(): number { return badGeometryRead(); } },
    { ...row('surface-down', 'SURFACE', 1, new Date()), get width(): number { return badGeometryRead(); } }];
  const query = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = Prisma.sql(strings, ...values); const text = sql.sql;
    // A bounded SQL-predicate adapter; actual SQL execution remains the separate reviewed PG gate.
    let selected = rows.filter(p => p.deletedAt === null && (!text.includes("p.kind = 'OBJECT'") || p.kind === 'OBJECT'));
    if (text.includes('AND p.taken_down_at IS NOT NULL')) selected = selected.filter(p => p.takenDownAt !== null);
    else if (text.includes("AND p.status = 'ACTIVE'")) selected = selected.filter(p => p.status === 'ACTIVE' && p.vendorStatus === 'APPROVED' && p.takenDownAt === null);
    if (text.includes('AND p.moderated_version IS NULL')) selected = selected.filter(p => p.moderatedVersion === null);
    if (text.includes('AND p.moderated_version IS NOT NULL')) selected = selected.filter(p => p.moderatedVersion !== null);
    const idSlot = sql.strings.findIndex(part => /AND p\.id =\s*$/.test(part));
    if (idSlot >= 0) selected = selected.filter(p => p.id === sql.values[idSlot]);
    const checked = selected.map(p => ({
      id: p.id, name: p.id, slug: p.id, vendor_id: 'vendor', company_name: 'Vendor', category_id: 'category', category_name: 'Category',
      content_updated_at: new Date(), moderated_at: null, moderated_version: p.moderatedVersion, taken_down_at: p.takenDownAt, takedown_reason: null,
      images_ok: false, description_ok: false, dimensions_ok: p.width > 0, materials_ok: false, category_ok: true, placement_ok: true,
      has_model: false, failed: 3,
    }));
    return text.startsWith('SELECT count(*)::int AS n') ? [{ n: checked.length }] : checked;
  });
  const service = new AdminProductModerationService({ $queryRaw: query } as unknown as PrismaService, { get: vi.fn().mockResolvedValue(3) } as unknown as SettingsService);
  return { service, query, badGeometryRead };
}

describe('all moderation views share OBJECT eligibility before arithmetic', () => {
  it.each(['queue', 'any', 'taken_down'] as const)('keeps %s list and total object-consistent', async view => {
    const { service, badGeometryRead } = moderationSetup();
    const result = await service.list({ view }, 20, 0);
    expect(result.items.map(p => p.id)).toEqual(view === 'queue' ? ['fresh', 'update'] : view === 'taken_down' ? ['down'] : ['fresh', 'update', 'down']);
    expect(result.total).toBe(result.items.length); expect(badGeometryRead).not.toHaveBeenCalled();
  });

  it('keeps new/update review-age filters, all counters, any-view checks and next object-only', async () => {
    const { service, badGeometryRead } = moderationSetup();
    expect(await service.counts()).toEqual({ queue: 2, new: 1, update: 1, highRisk: 2, takenDown: 1 });
    const updated = await service.list({ view: 'queue', kind: 'update' }, 20, 0);
    expect(updated.items.map(p => [p.id, p.kind])).toEqual([['update', 'UPDATE']]);
    expect(await service.checks('surface')).toBeNull();
    expect(await service.checks('surface-down')).toBeNull();
    expect(await service.checks('fresh')).toMatchObject({ id: 'fresh', kind: 'NEW', risk: 'HIGH', failedChecks: ['images', 'description', 'materials'] });
    const controller = new AdminProductsController({} as never, service, {} as never, {} as never, {} as never);
    expect(await controller.next({ after: 'fresh' })).toEqual({ id: 'update' });
    expect(badGeometryRead).not.toHaveBeenCalled();
  });

  it('applies the predicate in the checked source for each view rather than only after scoring', async () => {
    const { service, query } = moderationSetup();
    for (const view of ['queue', 'any', 'taken_down'] as QueueFilter['view'][]) await service.list({ view }, 20, 0);
    // Supplemental SQL placement check; observable list/count/check/next cases above are the main proof.
    for (const [strings, ...values] of query.mock.calls) {
      expect(Prisma.sql(strings, ...values).sql).toContain("WHERE p.kind = 'OBJECT' AND p.deleted_at IS NULL");
    }
  });
});

describe('placement OBJECT counts with zero-product rules and unchanged metadata', () => {
  it('counts OBJECT metadata only, retains zero/surface-only rules and leaves proxy/type/category data intact', async () => {
    const categories = ['populated', 'empty', 'surface-only'].map(id => ({ id, name: id, depth: 0, parentId: null, status: 'ACTIVE' }));
    const rules = categories.map(c => ({ categoryId: c.id, allowedAnchors: ['FLOOR'], category: c }));
    const products = [
      { id: 'object', kind: 'OBJECT', categoryId: 'populated', anchorType: 'FLOOR', fixtureType: 'NONE', width: null },
      { id: 'surface', kind: 'SURFACE', categoryId: 'populated', anchorType: 'WALL', fixtureType: 'NONE', width: null },
      { id: 'other-surface', kind: 'SURFACE', categoryId: 'surface-only', anchorType: 'WALL', fixtureType: 'NONE', width: null },
    ];
    const productGroups = vi.fn(async ({ by, where }: { by: ('anchorType' | 'fixtureType')[]; where: { kind?: string } }) => {
      const key = by[0]!; const counts = new Map<string, number>();
      for (const p of products.filter(p => !where.kind || p.kind === where.kind)) counts.set(p[key], (counts.get(p[key]) ?? 0) + 1);
      return [...counts].map(([code, count]) => ({ [key]: code, _count: { _all: count } }));
    });
    const raw = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = Prisma.sql(strings, ...values).sql;
      const selected = products.filter(p => !text.includes("p.kind = 'OBJECT'") || p.kind === 'OBJECT');
      return rules.map(r => ({ category_id: r.categoryId, products: selected.filter(p => p.categoryId === r.categoryId).length,
        mismatched: selected.filter(p => p.categoryId === r.categoryId && !r.allowedAnchors.includes(p.anchorType)).length }));
    });
    const prisma = {
      placementType: { findMany: vi.fn().mockResolvedValue([
        { kind: 'anchor', code: 'FLOOR', label: 'Floor' }, { kind: 'anchor', code: 'WALL', label: 'Wall' }, { kind: 'fixture', code: 'NONE', label: 'None' },
      ]) }, product: { groupBy: productGroups },
      proxyMeshTemplate: { groupBy: vi.fn(async ({ by }: { by: string[] }) => [{ [by[0]!]: by[0] === 'anchorType' ? 'WALL' : 'NONE', _count: { _all: 5 } }]) },
      categoryPlacementRule: { findMany: vi.fn().mockResolvedValue(rules) }, category: { findMany: vi.fn().mockResolvedValue(categories) }, $queryRaw: raw,
    };
    const result = await new AdminPlacementController(prisma as unknown as PrismaService, {} as never).overview();
    expect(result.anchors.map(p => [p.code, p.products, p.proxyMeshes])).toEqual([['FLOOR', 1, 0], ['WALL', 0, 5]]);
    expect(result.fixtures.map(p => [p.code, p.products, p.proxyMeshes])).toEqual([['NONE', 1, 5]]);
    expect(result.rules.map(p => [p.categoryId, p.products, p.mismatched])).toEqual([['populated', 1, 0], ['empty', 0, 0], ['surface-only', 0, 0]]);
    expect(result.categories.map(p => [p.id, p.isLeaf])).toEqual(categories.map(p => [p.id, true]));
    const [strings, ...values] = raw.mock.calls[0]!; const text = Prisma.sql(strings, ...values).sql;
    expect(text).toContain("LEFT JOIN products p ON p.category_id = r.category_id AND p.kind = 'OBJECT' AND p.deleted_at IS NULL");
    expect(text).not.toMatch(/\bWHERE\s+p\.kind/);
  });
});
