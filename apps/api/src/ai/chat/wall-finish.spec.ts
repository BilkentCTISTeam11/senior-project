import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { colourToHex, deltaE, LIBRARY_PAINTS, nearestPaint, parseHex, resolveWalls, type CataloguePaint } from './wall-finish';

const room = (extra: Record<string, unknown> = {}) => RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7, ...extra });
const item = (id: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({ id, productId: id, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra } as PlacedItem);
const paint = (slug: string, hex: string): CataloguePaint => ({ id: `id-${slug}`, slug, name: slug, hex, vendor: 'V', image: null });

describe('wall colour', () => {
  it('keeps the API palette identical to the editor library (apps/web/src/editor/materials.ts)', () => {
    const source = readFileSync(resolve(__dirname, '../../../../web/src/editor/materials.ts'), 'utf8');
    const editor = [...source.matchAll(/key: '(wall\/paint-[a-z-]+)',\s*nameKey: '\w+',\s*group: 'paint',\s*color: '(#[0-9a-f]{6})'/g)].map((m) => ({ key: m[1]!, hex: m[2]! }));
    expect(editor.length).toBeGreaterThan(15);
    expect([...LIBRARY_PAINTS].sort((a, b) => a.key.localeCompare(b.key))).toEqual(editor.sort((a, b) => a.key.localeCompare(b.key)));
  });
  it('parses hex and colour words in Turkish and English', () => {
    expect(parseHex('#ABC')).toBe('#aabbcc'); expect(parseHex('1f4d2b')).toBe('#1f4d2b'); expect(parseHex('green')).toBeNull();
    for (const words of ['koyu yeşil', 'dark green', 'Koyu Yeşile', 'koyu yeşil renk']) {
      const hex = colourToHex(words)!; const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
      expect(hex).toMatch(/^#[0-9a-f]{6}$/); expect(g).toBeGreaterThan(Math.max(r, b)); expect(g).toBeLessThan(120); // a dark green
      expect(deltaE(hex, '#2f4a3a')).toBeLessThan(25);
    }
    expect(deltaE(colourToHex('açık yeşil')!, colourToHex('koyu yeşil')!)).toBeGreaterThan(30);
    expect(colourToHex('açık gri')).toMatch(/^#([0-9a-f]{2})\1\1$/); expect(colourToHex('beyaz')).toBe('#f5f5f5');
    expect(colourToHex('zeytin yeşili')).not.toBe(colourToHex('yeşil')); expect(colourToHex('quux')).toBeNull();
  });
  it('perceptual distance orders colours the way people see them', () => {
    expect(deltaE('#2f4a3a', '#2f4a3a')).toBe(0);
    expect(deltaE('#1f4d2b', '#2f4a3a')).toBeLessThan(deltaE('#1f4d2b', '#2a5f6b'));
    expect(deltaE('#1f4d2b', '#2f4a3a')).toBeLessThan(deltaE('#1f4d2b', '#d0d1d2'));
  });
  it('without catalogue paints picks the nearest library paint: dark green is the forest paint', () => {
    expect(nearestPaint(colourToHex('koyu yeşil')!, [])).toMatchObject({ source: 'library', key: 'wall/paint-forest' });
    expect(nearestPaint('#0a1f3d', [])).toMatchObject({ source: 'library', key: 'wall/paint-navy' });
  });
  it('prefers a catalogue paint when it is as near as the library one, and the nearer one otherwise', () => {
    const dark = [paint('zumrut', '#1c5546'), paint('cam', '#3a5a47'), paint('beyaz', '#f7f7f4')];
    const choice = nearestPaint('#2d4f3c', dark);
    expect(choice).toMatchObject({ source: 'product', productId: 'id-cam', key: 'wall/paint-forest' });
    // A library paint that is clearly nearer than any product wins.
    expect(nearestPaint('#c9a227', [paint('beyaz', '#f7f7f4'), paint('zumrut', '#1c5546')])).toMatchObject({ source: 'library', key: 'wall/paint-mustard' });
    // Deterministic on ties.
    expect(nearestPaint('#2d4f3c', [paint('b', '#3a5a47'), paint('a', '#3a5a47')])).toMatchObject({ productId: 'id-a' });
  });
});

describe('which walls', () => {
  const ctx = (items: PlacedItem[], categories: Record<string, string>, r = room()) => ({ room: r, items, categoryOf: (i: PlacedItem) => categories[i.id] });
  it('all walls, and 1-based wall numbers', () => {
    expect(resolveWalls(ctx([], {}), { selectors: ['all'] })).toEqual({ ok: true, wallIndexes: [0, 1, 2, 3], all: true });
    expect(resolveWalls(ctx([], {}), { wallNumbers: [2, 4] })).toEqual({ ok: true, wallIndexes: [1, 3], all: false });
    expect(resolveWalls(ctx([], {}), { wallNumbers: [1, 2, 3, 4] })).toMatchObject({ ok: true, all: true });
    expect(resolveWalls(ctx([], {}), { wallNumbers: [5] })).toMatchObject({ ok: false, error: 'WALL_NOT_FOUND', wallCount: 4 });
    expect(resolveWalls(ctx([], {}), {})).toMatchObject({ ok: false, error: 'WALL_NOT_FOUND' });
  });
  it('the wall with the TV: a floor TV unit stands against its nearest wall; a corner is ambiguous', () => {
    expect(resolveWalls(ctx([item('tv', 2, 0.3)], { tv: 'tv-unitesi' }), { selectors: ['tv_wall'] })).toEqual({ ok: true, wallIndexes: [0], all: false });
    expect(resolveWalls(ctx([item('tv', 3.8, 1.5)], { tv: 'televizyon' }), { selectors: ['tv_wall'] })).toMatchObject({ ok: true, wallIndexes: [1] });
    const corner = resolveWalls(ctx([item('tv', 0.2, 0.2)], { tv: 'tv-unitesi' }), { selectors: ['tv_wall'] });
    expect(corner).toMatchObject({ ok: false, error: 'WALL_AMBIGUOUS', walls: [{ wallNumber: 1 }, { wallNumber: 4 }] });
    expect(resolveWalls(ctx([], {}), { selectors: ['tv_wall'] })).toMatchObject({ ok: false, error: 'WALL_NOT_FOUND', selector: 'tv_wall' });
  });
  it('a wall-anchored item carries its wall; items on different walls are ambiguous', () => {
    expect(resolveWalls(ctx([item('tv', 2, 1.5, { anchor: 'WALL', wallIndex: 2 })], { tv: 'televizyon' }), { selectors: ['tv_wall'] })).toMatchObject({ ok: true, wallIndexes: [2] });
    const two = resolveWalls(ctx([item('a', 2, 0.2), item('b', 2, 2.8)], { a: 'yatak', b: 'yatak' }), { selectors: ['bed_wall'] });
    expect(two).toMatchObject({ ok: false, error: 'WALL_AMBIGUOUS' });
  });
  it('door and window walls come from the room openings', () => {
    const r = room({ openings: [{ id: 'd', wallIndex: 3, type: 'DOOR', width: 0.9, height: 2.1, offset: 1 }, { id: 'w1', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1 }, { id: 'w2', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1 }] });
    expect(resolveWalls(ctx([], {}, r), { selectors: ['door_wall'] })).toMatchObject({ ok: true, wallIndexes: [3] });
    expect(resolveWalls(ctx([], {}, r), { selectors: ['window_wall'] })).toMatchObject({ ok: true, wallIndexes: [0, 2], all: false });
    expect(resolveWalls(ctx([], {}), { selectors: ['door_wall'] })).toMatchObject({ ok: false, error: 'WALL_NOT_FOUND' });
  });
  it('longest wall: a rectangle has two equally long walls, so the answer is a question', () => {
    expect(resolveWalls(ctx([], {}), { selectors: ['longest'] })).toMatchObject({ ok: false, error: 'WALL_AMBIGUOUS', walls: expect.arrayContaining([{ wallNumber: 1, lengthM: 4 }, { wallNumber: 3, lengthM: 4 }]) });
    const lShape = room({ floorPolygon: [[0, 0], [6, 0], [6, 2], [3, 2], [3, 4], [0, 4]] });
    expect(resolveWalls(ctx([], {}, lShape), { selectors: ['longest'] })).toEqual({ ok: true, wallIndexes: [0], all: false });
    expect(resolveWalls(ctx([], {}, lShape), { selectors: ['shortest'] })).toMatchObject({ ok: false, error: 'WALL_AMBIGUOUS' }); // two 2 m walls

  });
});
