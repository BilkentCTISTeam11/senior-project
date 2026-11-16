import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  generateCategorySoftHost,
  softHostMigrationPath,
  softHostRules,
} from '../scripts/genCategorySoftHost';
import { seedPlacementRules } from './catalog';

const catalogue = JSON.parse(readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8')).categories as { slug: string; parentSlug: string | null }[];
const parents = new Set(catalogue.map((c) => c.parentSlug));
const leaves = new Set(catalogue.filter((c) => !parents.has(c.slug)).map((c) => c.slug));

describe('task 63 soft-host migration (pure, no database)', () => {
  it('regenerates the committed SQL byte for byte from its own snapshot', () => {
    expect(generateCategorySoftHost()).toBe(readFileSync(softHostMigrationPath, 'utf8'));
  });
  it('is additive and admin-safe: IF NOT EXISTS columns, guarded UPDATE, no other DDL/DML', () => {
    const sql = generateCategorySoftHost().replace(/^--.*$/gm, '');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS soft_host_guests TEXT[] NOT NULL DEFAULT');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS soft_host_seat_fraction DOUBLE PRECISION');
    expect(sql).toContain("WHERE category_id = leaf_id AND soft_host_guests = '{}' AND soft_host_seat_fraction IS NULL");
    expect(sql).not.toMatch(/\b(?:DELETE|TRUNCATE|INSERT)\b|carries_items|allowed_anchors|default_anchor/);
    expect(sql.match(/DROP CONSTRAINT/g)).toHaveLength(1);
  });
  it('targets existing canonical leaves; guests exist; fractions are the reviewed values', () => {
    const rules = softHostRules();
    expect(Object.keys(rules).sort()).toEqual(['berjer', 'kanepe', 'koltuk', 'moduler-kanepe', 'yatak']);
    for (const [slug, r] of Object.entries(rules)) {
      expect(leaves.has(slug), slug).toBe(true);
      for (const g of r.guests) expect(leaves.has(g), g).toBe(true);
    }
    expect(Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.seatFraction]))).toEqual({
      kanepe: 0.5, 'moduler-kanepe': 0.5, koltuk: 0.5, berjer: 0.44, yatak: 0.45,
    });
    expect(Object.values(rules).every((r) => r.guests.join() === 'kirlent')).toBe(true);
  });
  it('rejects a malformed snapshot', () => {
    expect(() => softHostRules({ schemaVersion: 1, hosts: {} })).toThrow();
    expect(() => softHostRules({ schemaVersion: 1, hosts: { a: { guests: ['x'], seatFraction: 1.2 } } })).toThrow();
    expect(() => softHostRules({ schemaVersion: 2, hosts: {} })).toThrow();
  });
  it('the seed equals the migration: same hosts, guests and fractions', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 0 });
    const prisma = { categoryPlacementRule: { createMany } } as unknown as Parameters<typeof seedPlacementRules>[0];
    const slugs = ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'yatak', 'sehpa'];
    const role = { role: 'object', mounts: ['floor'], defaultMount: 'floor', originRules: {} };
    await seedPlacementRules(
      prisma,
      slugs.map((slug) => ({ slug, parentSlug: null, name: slug, nameEn: slug, sortOrder: 0, roomTypes: [] })),
      new Map(slugs.map((s) => [s, s])),
      Object.fromEntries(slugs.map((s) => [s, role])),
      undefined,
      softHostRules(), // this file keeps pinning v1; the merged v1+v2 seed is category-soft-host-v2.test.ts
    );
    const rows = createMany.mock.calls[0]![0].data as { categoryId: string; softHostGuests?: string[]; softHostSeatFraction?: number }[];
    const fromSeed = Object.fromEntries(rows.filter((r) => r.softHostGuests).map((r) => [r.categoryId, [r.softHostGuests, r.softHostSeatFraction]]));
    const sql = readFileSync(softHostMigrationPath, 'utf8');
    const fromSql = Object.fromEntries(
      [...sql.matchAll(/^ {6}\('([a-z-]+)', ARRAY\[([^\]]*)\]::text\[\], ([0-9.]+)::float8\)/gm)].map((m) => [
        m[1]!,
        [m[2]!.split(',').map((g) => g.trim().replaceAll("'", "")), Number(m[3])],
      ]),
    );
    expect(fromSeed).toEqual(fromSql);
    expect(Object.keys(fromSeed)).toHaveLength(5);
    expect(rows.find((r) => r.categoryId === 'sehpa')).not.toHaveProperty('softHostGuests');
  });
});

describe('task 63 pinned slugs used by the placement rules (architect #10)', () => {
  const ENGINE_SLUGS = ['tablo', 'ayna', 'duvar-aplik', 'duvar-saati', 'duvar-rafi', 'yatak-basligi', 'yatak', 'petek', 'perde', 'kornis', 'stor', 'kapi', 'pencere', 'lambader', 'bitki', 'hali', 'kirlent'];
  it('every slug the engine rules name is a real catalogue category', () => {
    for (const slug of ENGINE_SLUGS) expect(leaves.has(slug), slug).toBe(true);
  });
  it('slugs the owner/interior review named but that do not exist stay absent (add a rule when one appears)', () => {
    const all = new Set(catalogue.map((c) => c.slug));
    for (const slug of ['tul', 'battaniye', 'pike', 'yastik', 'vestiyer', 'askilik', 'tv-paneli']) expect(all.has(slug), slug).toBe(false);
  });
});
