import { describe, expect, it, vi } from 'vitest';
import { type ModularSystemRevPayload } from '@keyif/scene-schema';
import type { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import { activeRevisionPayloads } from '../modular-systems/active-revision';
import type { PrismaService } from '../prisma/prisma.service';
import { ProductSort } from './dto/product-query.dto';
import { SERIES_FINISH_LIMIT, seriesBlockOf, seriesForSystems, type SeriesMappingRow } from './modular-series';
import { collapsedCountSql, collapsedIdsSql } from './product-families.query';
import { ProductsService } from './products.service';

/** MOD-8 §2.2 + §6: a small revision: two presets, eight finishes (only some buildable). */
const payload = (finishKeys: string[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']): ModularSystemRevPayload => ({
  payloadVersion: 1,
  modules: ['arm-l', 'mid', 'arm-r', 'corner', 'ottoman'].map((key) => ({
    key, moduleType: 'ARMLESS', labelTr: key, labelEn: key, footprint: { w: 1, d: 1 }, connectors: [],
  })),
  finishes: finishKeys.map((key, i) => ({ key, labelTr: `${key}-tr`, labelEn: `${key}-en`, ...(i % 2 === 0 ? { colourHex: '#112233' } : {}) })),
  presets: [
    { key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['arm-l', 'mid', 'arm-r'] },
    { key: 'l', labelTr: 'L', shape: 'L_RIGHT', chain: ['arm-l', 'corner'] },
  ],
  rules: { maxModules: 8, openEnd: 'WARN' },
});

const REP = { price: 4242, currency: 'TRY' };

const row = (moduleKey: string, finishKey: string, price = 1000, matches = true): SeriesMappingRow => ({ moduleKey, finishKey, price, currency: 'TRY', matches });

describe('seriesBlockOf (MOD-8 §2.2/§6.3/§6.8)', () => {
  it('lists only finishes that build at least one preset, in revision order, with both labels and a null colour when absent', () => {
    const rows = [
      // b builds "straight"; d builds "l"; a misses arm-r and corner (no preset); c has only an ottoman.
      ...['arm-l', 'mid', 'arm-r'].map((m) => row(m, 'b')),
      row('arm-l', 'd'), row('corner', 'd'),
      row('arm-l', 'a'), row('mid', 'a'),
      row('ottoman', 'c'),
    ];
    const block = seriesBlockOf(payload(), rows, REP)!;
    expect(block.finishes).toEqual([
      { key: 'b', labelTr: 'b-tr', labelEn: 'b-en', colourHex: null },
      { key: 'd', labelTr: 'd-tr', labelEn: 'd-en', colourHex: null },
    ]);
    expect(block.finishCount).toBe(2);
    // Every visible mapped module key counts, also one whose only finish builds no preset (the ottoman).
    expect(block.moduleCount).toBe(5);
  });

  it(`caps the dots at ${SERIES_FINISH_LIMIT} and counts every buildable finish`, () => {
    const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const rows = keys.flatMap((f) => [row('arm-l', f), row('corner', f)]);
    const block = seriesBlockOf(payload(keys), rows, REP)!;
    expect(block.finishes.map((f) => f.key)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(block.finishCount).toBe(8);
    expect(block.finishes[0]!.colourHex).toBe('#112233');
  });

  it('takes the price over the matching rows only, and uses the representative price (never a non-matching row) when none matches', () => {
    const rows = [row('arm-l', 'a', 500, false), row('corner', 'a', 900, true), row('mid', 'a', 700, true)];
    expect(seriesBlockOf(payload(), rows, REP)!.priceMin).toBe(700);
    // Stale mapping: the matching card is a module the revision no longer lists; the cheaper non-matching row is not used.
    const stale = [...rows.map((r) => ({ ...r, matches: false })), row('retired', 'a', 4300, true)];
    expect(seriesBlockOf(payload(), stale, { price: 4300, currency: 'EUR' })).toMatchObject({ priceMin: 4300, currency: 'EUR' });
  });

  it('ignores rows of module keys no longer in the revision, and is null without any visible row', () => {
    expect(seriesBlockOf(payload(), [], REP)).toBeNull();
    expect(seriesBlockOf(payload(), [row('retired', 'a')], REP)).toBeNull();
    expect(seriesBlockOf(payload(), [row('retired', 'a', 1), row('mid', 'a', 50)], REP)).toMatchObject({ moduleCount: 1, priceMin: 50 });
  });

  it('lists no finish for a revision without presets (nothing builds)', () => {
    const block = seriesBlockOf({ ...payload(), presets: [] }, [row('mid', 'a')], REP)!;
    expect(block.finishes).toEqual([]);
    expect(block.finishCount).toBe(0);
  });
});

describe('seriesForSystems / activeRevisionPayloads (one batch per page)', () => {
  const db = (payloadValue: unknown = payload(), rows: unknown[] = []) => ({
    modularSystem: { findMany: vi.fn().mockResolvedValue([{ id: 's1', currentRevision: { payload: payloadValue } }]) },
    $queryRaw: vi.fn().mockResolvedValue(rows),
  });

  it('makes no query for an empty page', async () => {
    const d = db();
    expect((await seriesForSystems(d as never, new Map(), Prisma.sql`true`)).size).toBe(0);
    expect(d.modularSystem.findMany).not.toHaveBeenCalled();
    expect(d.$queryRaw).not.toHaveBeenCalled();
  });

  it('reads the ACTIVE revisions once and the visible mapping once for every system of the page', async () => {
    const d = db(payload(), [
      { systemId: 's1', moduleKey: 'arm-l', finishKey: 'a', price: new Prisma.Decimal(1200), currency: 'TRY', matches: true },
      { systemId: 's1', moduleKey: 'corner', finishKey: 'a', price: '800', currency: 'TRY', matches: true },
    ]);
    const out = await seriesForSystems(d as never, new Map([['s1', REP], ['s2', REP]]), Prisma.sql`p.price <= ${900}`, Prisma.sql`p.visible_test`);
    expect(d.modularSystem.findMany).toHaveBeenCalledTimes(1);
    expect(d.modularSystem.findMany.mock.calls[0]![0]).toMatchObject({ where: { id: { in: ['s1', 's2'] }, status: 'ACTIVE' } });
    expect(d.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = (d.$queryRaw.mock.calls[0]![0] as Prisma.Sql).sql;
    expect(sql).toMatch(/coalesce\(\(p\.price <= \?\), false\) AS matches/);
    expect(sql).toMatch(/AND p\.visible_test$/);
    expect(out.get('s1')).toEqual({ moduleCount: 2, finishes: [{ key: 'a', labelTr: 'a-tr', labelEn: 'a-en', colourHex: '#112233' }], finishCount: 1, priceMin: 800, currency: 'TRY' });
    expect(out.has('s2')).toBe(false);
  });

  it('drops a system whose stored payload no longer parses', async () => {
    const d = db({ payloadVersion: 99 });
    expect((await activeRevisionPayloads(d as never, ['s1'])).size).toBe(0);
  });
});

describe('collapse SQL with the series switch (MOD-8 §2.1/§6.4/§6.10)', () => {
  const where = Prisma.sql`p.status = 'ACTIVE'`;
  const base = { where, sort: ProductSort.RELEVANCE, limit: 24, offset: 0 };

  it('groups by coalesce(ACTIVE system, family, id) through one LATERAL row and keeps a series module that is a non-picker member', () => {
    for (const sql of [collapsedIdsSql({ ...base, series: true }).sql, collapsedCountSql(where, { series: true }).sql]) {
      expect(sql).toMatch(/LEFT JOIN LATERAL \(\s*SELECT ms\.system_id FROM modular_system_products ms JOIN modular_systems s ON s\.id = ms\.system_id\s*WHERE ms\.product_id = p\.id AND s\.status = 'ACTIVE' LIMIT 1\) sr ON true/);
      expect(sql).toMatch(/coalesce\(sr\.system_id, \(CASE WHEN m\.family_id IN/);
      expect(sql).toMatch(/\(sr\.system_id IS NOT NULL OR \(m\.product_id IS NULL OR m\.axis::text = ANY\(/);
    }
    expect(collapsedCountSql(where, { series: true }).sql).toMatch(/count\(DISTINCT coalesce\(sr\.system_id,/);
  });

  it('picks a popular, cheap module as the series representative and keeps the family default order', () => {
    expect(collapsedIdsSql({ ...base, series: true }).sql).toMatch(/ORDER BY gid, series_place DESC NULLS LAST, series_price ASC NULLS LAST, is_default DESC, member_order ASC, id ASC/);
    expect(collapsedIdsSql({ ...base, sort: ProductSort.PRICE_ASC, series: true }).sql).toMatch(/ORDER BY gid, price ASC, series_place DESC/);
  });

  it('dates a series by its oldest visible mapped product when sorting by newest', () => {
    expect(collapsedIdsSql({ ...base, sort: ProductSort.NEWEST, series: true }).sql).toMatch(/coalesce\(sa\.series_created_at, fa\.family_created_at, p\.created_at\)[^]*min\(p2\.created_at\) AS series_created_at/);
  });

  it('is the CV2-05v-2b SQL exactly with the switch off', () => {
    for (const sort of Object.values(ProductSort)) {
      const off = collapsedIdsSql({ ...base, sort });
      expect(collapsedIdsSql({ ...base, sort, series: false }).sql).toBe(off.sql);
      expect(off.sql).not.toMatch(/sr\.|modular_system/);
    }
    expect(collapsedCountSql(where, { series: false }).sql).toBe(collapsedCountSql(where).sql);
  });
});

describe('ProductsService.list collapseSeries (MOD-8 §6.1)', () => {
  const card = {
    id: 'm1', kind: 'OBJECT', slug: 'm1', name: 'Module', price: 1000, currency: 'TRY', width: 1, depth: 1, height: 1, anchorType: 'FLOOR',
    isBundle: false, averageScore: 0, reviewCount: 0, surface: null,
    vendor: { id: 'v', slug: 'v', companyName: 'V', catalogImportVendor: null },
    category: { id: 'c', slug: 'c', name: 'C', placementRule: null }, images: [], assets: [], _count: { bundleMembers: 0 },
  };
  const make = (modularOn: boolean, recessOn = false) => {
    const sqls: string[] = [];
    const prisma = {
      $queryRaw: vi.fn(async (sql: Prisma.Sql) => {
        sqls.push(sql.sql);
        if (/SELECT id FROM reps/.test(sql.sql)) return [{ id: 'm1' }];
        if (/count\(DISTINCT/.test(sql.sql)) return [{ count: 1n }];
        if (/AS matches/.test(sql.sql)) return [{ systemId: 's1', moduleKey: 'mid', finishKey: 'a', price: 900, currency: 'TRY', matches: true }];
        return [];
      }),
      product: { findMany: vi.fn().mockResolvedValue([card]) },
      productFamilyMember: { findMany: vi.fn().mockResolvedValue([]) },
      modularSystemProduct: { findMany: vi.fn().mockResolvedValue([{ productId: 'm1', system: { id: 's1', slug: 'elvas', name: 'Elvas' } }]) },
      modularSystem: { findMany: vi.fn().mockResolvedValue([{ id: 's1', currentRevision: { payload: { ...payload(), presets: [{ key: 'one', labelTr: 'Tek', shape: 'STRAIGHT', chain: ['mid'] }] } } }]) },
    };
    const config = { get: (key: string) => (key === 'MODULAR_ENABLED' ? modularOn : key === 'RECESS_ENABLED' ? recessOn : false) } as unknown as AppConfigService;
    return { prisma, sqls, service: new ProductsService(prisma as unknown as PrismaService, config) };
  };

  it('with the flag on: series grouping, and the card carries the series block', async () => {
    const { service, sqls, prisma } = make(true);
    const page = await service.list({ collapseSeries: true });
    expect(sqls.find((s) => /SELECT id FROM reps/.test(s))).toMatch(/sr\.system_id/);
    expect(sqls.find((s) => /count\(DISTINCT/.test(s))).toMatch(/sr\.system_id/);
    expect(page.items[0]!.modular).toEqual({
      systemId: 's1', slug: 'elvas', name: 'Elvas',
      series: { moduleCount: 1, finishes: [{ key: 'a', labelTr: 'a-tr', labelEn: 'a-en', colourHex: '#112233' }], finishCount: 1, priceMin: 900, currency: 'TRY' },
    });
    expect(prisma.modularSystem.findMany).toHaveBeenCalledTimes(1);
  });

  it('reads the series mapping with the listing visibility: recessed ceiling products hidden while RECESS_ENABLED is off', async () => {
    const off = make(true, false);
    await off.service.list({ collapseSeries: true });
    const mappingOff = off.sqls.find((s) => /AS matches/.test(s))!;
    expect(mappingOff).toMatch(/WHERE ms\.system_id = ANY\([^]*AND NOT EXISTS \(SELECT 1 FROM assets_3d ra WHERE ra\.product_id = p\.id[^]*recess_shape = 'CIRCLE'\)$/);
    const on = make(true, true);
    await on.service.list({ collapseSeries: true });
    const mappingOn = on.sqls.find((s) => /AS matches/.test(s))!;
    expect(mappingOn.slice(mappingOn.indexOf('WHERE ms.system_id'))).not.toMatch(/recess_shape/);
  });

  it('without the parameter: the plain collapse and series null (no series query)', async () => {
    const { service, sqls, prisma } = make(true);
    const page = await service.list({});
    expect(sqls.join('\n')).not.toMatch(/sr\.system_id|AS matches/);
    expect(page.items[0]!.modular).toEqual({ systemId: 's1', slug: 'elvas', name: 'Elvas', series: null });
    expect(prisma.modularSystem.findMany).not.toHaveBeenCalled();
  });

  it('with the flag off: the parameter is ignored and nothing modular is read', async () => {
    const off = make(false);
    const plain = make(false);
    const a = await off.service.list({ collapseSeries: true });
    const b = await plain.service.list({});
    expect(off.sqls).toEqual(plain.sqls);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.items[0]!.modular).toBeNull();
    expect(off.prisma.modularSystemProduct.findMany).not.toHaveBeenCalled();
    expect(off.prisma.modularSystem.findMany).not.toHaveBeenCalled();
  });

  it('cards outside the series page (favorites, home, vendor, other from vendor) keep series null', async () => {
    const { service, prisma } = make(true);
    const cards = await service.cardsByIds(['m1']);
    expect(cards[0]!.modular).toEqual({ systemId: 's1', slug: 'elvas', name: 'Elvas', series: null });
    expect(prisma.modularSystem.findMany).not.toHaveBeenCalled();
  });
});
