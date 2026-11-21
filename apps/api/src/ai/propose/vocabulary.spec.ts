import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeBriefSchema, OFF_TOPIC_BRIEF } from './stages/brief';
import { CATEGORY_SLUGS, ROOM_TYPES, ROOM_TYPE_LABEL_TR, DEFAULT_STYLE_VOCABULARY, CATEGORY_TREE, PLAIN_PAINT_WALL_KEYS, SURFACE_CATEGORIES, budgetKeyOf, isSurfaceCategory, layerOf } from './vocabulary';

const seed = JSON.parse(readFileSync(resolve(__dirname, '../../../prisma/seed/catalog-v2-tree.json'), 'utf8')) as {
  slug: string; name: string; parentSlug: string | null;
}[];

describe('category vocabulary', () => {
  it('equals the seeded category tree (fails when the two drift)', () => {
    expect(Object.keys(CATEGORY_TREE).sort()).toEqual(seed.map((r) => r.slug).sort());
    for (const r of seed) expect(CATEGORY_TREE[r.slug]).toEqual([r.parentSlug, r.name]);
  });
  it('offers sorted leaf categories only, never the rail or bundle categories', () => {
    expect([...CATEGORY_SLUGS]).toEqual([...CATEGORY_SLUGS].sort());
    const parents = new Set(seed.map((r) => r.parentSlug));
    for (const slug of CATEGORY_SLUGS) expect(parents.has(slug)).toBe(false);
    expect(CATEGORY_SLUGS).not.toContain('kornis');
    expect(CATEGORY_SLUGS).not.toContain('set');
    expect(CATEGORY_SLUGS.length).toBeGreaterThan(80);
    for (const slug of Object.keys(SURFACE_CATEGORIES)) expect(CATEGORY_SLUGS).toContain(slug);
  });
  it('derives layers from the category tree', () => {
    expect(layerOf('parke')).toBe('FLOOR');
    expect(layerOf('boya')).toBe('WALL');
    expect(layerOf('boya', 'CEILING')).toBe('CEILING');
    expect(layerOf('fayans', 'FLOOR')).toBe('FLOOR');
    expect(layerOf('duvar-kagidi')).toBe('WALL');
    expect(layerOf('kapi')).toBe('DOOR');
    expect(layerOf('pencere')).toBe('WINDOW');
    expect(layerOf('lambader')).toBe('LIGHTING');
    expect(layerOf('avize-sarkit')).toBe('LIGHTING');
    expect(layerOf('buzdolabi')).toBe('APPLIANCE');
    expect(layerOf('televizyon')).toBe('APPLIANCE');
    expect(layerOf('klima')).toBe('APPLIANCE');
    for (const slug of ['hali', 'perde', 'stor', 'ayna', 'tablo', 'bitki', 'vazo-obje']) expect(layerOf(slug)).toBe('TEXTILE');
    expect(layerOf('kanepe')).toBe('FURNITURE');
    expect(layerOf('unknown-slug')).toBe('FURNITURE');
  });
  it('maps layers to budget keys', () => {
    expect(budgetKeyOf('DOOR')).toBe('openings');
    expect(budgetKeyOf('WINDOW')).toBe('openings');
    expect(budgetKeyOf('TEXTILE')).toBe('textile');
    expect(isSurfaceCategory('parke')).toBe(true);
    expect(isSurfaceCategory('kanepe')).toBe(false);
  });
  it('keeps the plain-paint wall keys equal to the paint entries of the editor material list', () => {
    const file = readFileSync(resolve(__dirname, '../../../../web/src/editor/materials.ts'), 'utf8');
    const keys = [...file.matchAll(/key: '([^']+)',\s*nameKey: '[^']+',\s*group: 'paint'/g)].map((m) => m[1]!);
    expect([...PLAIN_PAINT_WALL_KEYS].sort()).toEqual([...new Set(keys)].sort());
  });
});

describe('room type vocabulary (P3-2m review L3)', () => {
  it('has ENTRANCE, TERRACE and GARDEN with Turkish labels, and a brief for such a space is valid', () => {
    expect(ROOM_TYPE_LABEL_TR.ENTRANCE).toBe('Giriş');
    expect(ROOM_TYPE_LABEL_TR.TERRACE).toBe('Teras');
    expect(ROOM_TYPE_LABEL_TR.GARDEN).toBe('Bahçe');
    expect([...ROOM_TYPES]).toEqual([...ROOM_TYPES].sort());
    const schema = makeBriefSchema(DEFAULT_STYLE_VOCABULARY);
    for (const roomType of ['ENTRANCE', 'TERRACE', 'GARDEN']) expect(schema.safeParse({ ...OFF_TOPIC_BRIEF, onTopic: true, roomType }).success).toBe(true);
  });
});
