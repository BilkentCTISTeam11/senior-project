import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { softHostMigrationPath, softHostRules } from '../scripts/genCategorySoftHost';
import {
  SOFT_HOST_V2_MIGRATION,
  generateCategorySoftHostV2,
  softHostV2,
  softHostV2MigrationPath,
  softHostRulesV2To,
} from '../scripts/genCategorySoftHostV2';
import { carsafSoftHostTo } from '../scripts/genCatalogCarsaf';
import { cv222Tree } from '../scripts/genCatalogCv222Tree';
import { seedPlacementRules, softHostRulesMerged } from './catalog';

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const v2Tree = JSON.parse(readFileSync(resolve(__dirname, 'catalog-v2-tree.json'), 'utf8')) as { slug: string; parentSlug: string | null }[];
const cv222 = cv222Tree().categories;
const allCategories = [...v2Tree.map((c) => ({ slug: c.slug, parentSlug: c.parentSlug })), ...cv222.map((c) => ({ slug: c.slug, parentSlug: c.parentSlug }))];
const parents = new Set(allCategories.map((c) => c.parentSlug));
const leaves = new Set(allCategories.filter((c) => !parents.has(c.slug)).map((c) => c.slug));
// `kirlent` predates both trees: it is a leaf of the legacy catalogue file (the v1 test pins it there too).
const legacy = JSON.parse(readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8')).categories as { slug: string; parentSlug: string | null }[];
const legacyParents = new Set(legacy.map((c) => c.parentSlug));
if (legacy.some((c) => c.slug === 'kirlent' && !legacyParents.has(c.slug))) leaves.add('kirlent');
const BEDDING = ['yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye'];
const sql = () => readFileSync(softHostV2MigrationPath, 'utf8');
const code = () => sql().replace(/^--.*$/gm, '');

describe('CV2-24 soft-host v2 migration (pure, no database)', () => {
  it('regenerates the committed SQL byte for byte from its frozen snapshot', () => {
    expect(generateCategorySoftHostV2()).toBe(sql());
  });
  it('leaves v1 byte-identical (snapshot, generator, migration; sha256 pins)', () => {
    expect(sha(softHostMigrationPath)).toBe('e00f31ae6ace69708b147eb29aa88e8dfd02f961fb46366b2c8a433091094647');
    expect(sha(resolve(__dirname, 'category-soft-host-v1.json'))).toBe('fdc798dce023a14e994d6737b9f7d3a3ef1316b8bc956d934b22f60dc89db3d5');
    expect(sha(resolve(__dirname, '../scripts/genCategorySoftHost.ts'))).toBe('f038ee458970d475524696aa7dbd23f8c9b38da385fc835960a3395930225d32');
  });
  // OC-05 added a later migration (capture evidence, unrelated to categories). What this migration needs is to run after
  // the ones it builds on, not to be the last one for ever.
  it('sorts after the migrations it builds on (main\'s latest when it was written)', () => {
    const names = readdirSync(resolve(__dirname, '../migrations'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    const at = names.indexOf(SOFT_HOST_V2_MIGRATION);
    expect(at).toBeGreaterThan(names.indexOf('20261111120000_search_prefix'));
    expect(at).toBeGreaterThan(names.indexOf('20261110120200_catalog_cv222_widening'));
    expect(names.indexOf('20261111120000_search_prefix')).toBeGreaterThanOrEqual(0);
    expect(names).toContain('20261110120200_catalog_cv222_widening');
  });
  it('has the guard SQL: lock timeout, equals-from UPDATE only, no other DDL/DML', () => {
    const c = code();
    expect(c).toContain("SET LOCAL lock_timeout = '10s';");
    expect(c).toContain('r.soft_host_guests = frozen.from_guests AND r.soft_host_seat_fraction IS NOT DISTINCT FROM frozen.from_fraction');
    expect(c.match(/\bUPDATE category_placement_rules\b/g)).toHaveLength(1);
    expect(c).not.toMatch(/\b(?:DELETE|TRUNCATE|INSERT|ALTER|DROP|CREATE)\b|carries_items|allowed_anchors|default_anchor|products/);
  });
  it('fails closed: preflight strings for a missing guest leaf, a missing host leaf and a missing rule row', () => {
    const c = code();
    expect(c).toContain("RAISE EXCEPTION 'catalog_soft_host_v2: guest leaf % missing', guest;");
    expect(c).toContain("RAISE EXCEPTION 'catalog_soft_host_v2: host leaf % missing', frozen.slug;");
    expect(c).toContain("RAISE EXCEPTION 'catalog_soft_host_v2: host % has no placement rule', frozen.slug;");
    expect(c).toContain("RAISE NOTICE 'catalog_soft_host_v2: % already', frozen.slug;");
    expect(c).toContain("RAISE NOTICE 'catalog_soft_host_v2: written %, already %, kept %', wrote, already, kept;");
    expect(c).toContain('ELSE\n      kept := kept + 1;');
  });
  it('has one inverse line per host, guarded by the post value, with cocuk-karyolasi restoring empty', () => {
    const inv = sql().split('\n').filter((l) => l.startsWith('--| '));
    expect(inv).toHaveLength(6);
    for (const l of inv) expect(l).toMatch(/AND r\.soft_host_guests = ARRAY\[.*\]::text\[\] AND r\.soft_host_seat_fraction = [0-9.]+::float8;$/);
    expect(inv.find((l) => l.includes("'cocuk-karyolasi'"))).toContain("SET soft_host_guests = '{}', soft_host_seat_fraction = NULL");
    expect(sql()).toContain('BEFORE\n-- the CV2-22 M2 inverse');
  });
  it('is frozen as reviewed: six hosts, at most 8 guests, unchanged fractions, froms equal v1', () => {
    const v2 = softHostV2();
    expect(Object.keys(v2.hosts).sort()).toEqual(['berjer', 'cocuk-karyolasi', 'kanepe', 'koltuk', 'moduler-kanepe', 'yatak']);
    const v1 = softHostRules();
    for (const [slug, h] of Object.entries(v2.hosts)) {
      expect(h.to.guests.length, slug).toBeLessThanOrEqual(8);
      if (h.from) expect(h.to.seatFraction, slug).toBe(v1[slug]!.seatFraction);
      else expect(slug in v1).toBe(false);
    }
    expect(v2.hosts.yatak!.to.guests).toEqual(['kirlent', ...BEDDING]);
    expect(v2.hosts['cocuk-karyolasi']!.to.guests).toEqual(['kirlent', ...BEDDING]);
    for (const s of ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']) expect(v2.hosts[s]!.to.guests).toEqual(['kirlent', 'battaniye']);
    for (const s of ['ranza', 'besik']) expect(v2.hosts[s]).toBeUndefined();
  });
  it('every host and every guest is a leaf of the frozen trees (kirlent included)', () => {
    for (const [slug, h] of Object.entries(softHostV2().hosts)) {
      expect(leaves.has(slug), slug).toBe(true);
      for (const g of h.to.guests) expect(leaves.has(g), g).toBe(true);
    }
  });
  it('rejects malformed snapshots', () => {
    const ok = structuredClone(softHostV2());
    expect(() => softHostV2({ ...ok, schemaVersion: 1 })).toThrow();
    expect(() => softHostV2({ ...ok, hosts: {} })).toThrow('no hosts');
    const bad = (mutate: (h: typeof ok.hosts) => void) => {
      const c = structuredClone(ok);
      mutate(c.hosts);
      return () => softHostV2(c);
    };
    expect(bad((h) => (h.yatak!.to.guests = ['kirlent', 'kirlent']))).toThrow('duplicate_guest');
    expect(bad((h) => (h.yatak!.to.seatFraction = 1.2))).toThrow();
    expect(bad((h) => (h.yatak!.to = { ...h.yatak!.from! }))).toThrow('noop');
    expect(bad((h) => (h.yatak!.from!.seatFraction = 0.4))).toThrow('from_not_v1');
    expect(bad((h) => (h['cocuk-karyolasi']!.from = { guests: ['kirlent'], seatFraction: 0.45 }))).toThrow('from_not_v1');
    expect(bad((h) => (h.kanepe!.to.guests = Array.from({ length: 9 }, (_, i) => `g${i}`)))).toThrow();
  });
});

describe('CV2-24 the dev seed equals the migrated state', () => {
  it('softHostRulesMerged is v1 with the v2 `to` rows winning, then the 4i0 carsaf rows of the two bed hosts', () => {
    const merged = softHostRulesMerged();
    expect(Object.keys(merged).sort()).toEqual(['berjer', 'cocuk-karyolasi', 'kanepe', 'koltuk', 'moduler-kanepe', 'yatak']);
    expect(merged).toEqual({ ...softHostRules(), ...softHostRulesV2To(), ...carsafSoftHostTo() });
    expect(merged.yatak).toEqual({ guests: ['kirlent', ...BEDDING, 'carsaf'], seatFraction: 0.45 });
    expect(merged['cocuk-karyolasi']).toEqual({ guests: ['kirlent', ...BEDDING, 'carsaf'], seatFraction: 0.45 });
    expect(merged.berjer).toEqual({ guests: ['kirlent', 'battaniye'], seatFraction: 0.44 });
  });
  it('seedPlacementRules writes the merged rules, and the migration VALUES list the same `to` rows', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 0 });
    const prisma = { categoryPlacementRule: { createMany } } as unknown as Parameters<typeof seedPlacementRules>[0];
    const slugs = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'yatak', 'cocuk-karyolasi', 'ranza', 'sehpa'];
    const role = { role: 'object', mounts: ['floor'], defaultMount: 'floor', originRules: {} };
    await seedPlacementRules(
      prisma,
      slugs.map((slug) => ({ slug, parentSlug: null, name: slug, nameEn: slug, sortOrder: 0, roomTypes: [] })),
      new Map(slugs.map((s) => [s, s])),
      Object.fromEntries(slugs.map((s) => [s, role])),
    );
    const rows = createMany.mock.calls[0]![0].data as { categoryId: string; softHostGuests?: string[]; softHostSeatFraction?: number }[];
    const fromSeed = Object.fromEntries(rows.filter((r) => r.softHostGuests).map((r) => [r.categoryId, [r.softHostGuests, r.softHostSeatFraction]]));
    const fromSql = Object.fromEntries(
      [...sql().matchAll(/^ {6}\('([a-z-]+)', .*?::text\[\], (?:NULL|[0-9.]+)::float8, ARRAY\[([^\]]*)\]::text\[\], ([0-9.]+)::float8\)/gm)].map((m) => [
        m[1]!,
        [m[2]!.split(',').map((g) => g.trim().replaceAll("'", '')), Number(m[3])],
      ]),
    );
    // the two bed hosts also hold the 4i0 guest `carsaf` in the seed (migration 20261119120000_catalog_carsaf_leaf widens them after v2)
    const widened = Object.fromEntries(Object.entries(fromSql).map(([slug, [guests, fraction]]) => [slug, slug === 'yatak' || slug === 'cocuk-karyolasi' ? [[...(guests as string[]), 'carsaf'], fraction] : [guests, fraction]]));
    expect(fromSeed).toEqual(widened);
    expect(Object.keys(fromSeed)).toHaveLength(6);
    expect(rows.find((r) => r.categoryId === 'ranza')).not.toHaveProperty('softHostGuests');
  });
});

describe('CV2-24 cross-check with the CV2-22 tree (the four bedding leaves)', () => {
  const roles = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/catalog-manifest/data/category-roles-cv222.json'), 'utf8')) as Record<string, unknown>;
  it.each(BEDDING)('%s: parent dekorasyon, sort 10-13, SURFACE only, carries false, no soft host, roles row', (slug) => {
    const c = cv222.find((x) => x.slug === slug)!;
    expect(c.parentSlug).toBe('dekorasyon');
    expect(c.sortOrder).toBeGreaterThanOrEqual(10);
    expect(c.sortOrder).toBeLessThanOrEqual(13);
    expect(c.leaf).toMatchObject({ role: 'object', anchors: ['SURFACE'], carriesItems: false, softHost: null });
    expect(roles[slug]).toMatchObject({ role: 'object', mounts: ['surface'], defaultMount: 'surface', carriesItems: false });
    expect(c.leaf!.originRules).toEqual({ surface: { 'renoda-fixture': 'bottom-centre' } });
  });
  it('the four sort orders are 10, 11, 12, 13 in the spec order', () => {
    expect(BEDDING.map((s) => cv222.find((x) => x.slug === s)!.sortOrder)).toEqual([10, 11, 12, 13]);
  });
});
