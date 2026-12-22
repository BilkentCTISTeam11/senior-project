import { describe, expect, it } from 'vitest';
import { CATEGORY_SLUGS, CATEGORY_TREE } from './vocabulary';
import { World } from './__fixtures__/world';
import { backfillCore, filterRugsThatFit, selectRugs, ROOM_CORE, roomRectFit, type BackfillInput } from './room-core';
import { briefMessage, briefPrefix, type Brief } from './stages/brief';
import { planSlots } from './slots';

const world = new World();
const room = world.room;
const bare = { ...room, openings: room.openings.filter((o) => o.type !== 'WINDOW') };
const slot = (category: string, over: Record<string, unknown> = {}) => ({ category, surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] as string[], ...over });
const brief = (slots: ReturnType<typeof slot>[], over: Partial<Brief> = {}): Brief => ({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: [] }, lighting: 'DAYLIGHT', baseboard: true,
  budgetShare: { floor: 1, wall: 1, ceiling: 1, openings: 1, lighting: 1, furniture: 1, appliance: 1, textile: 1 }, summary: 's', unmet: [],
  slots: slots as Brief['slots'], ...over,
});
const input = (over: Partial<BackfillInput> = {}): BackfillInput => ({
  room, existingCategories: new Set(), pinnedCategories: new Set(), maxNewItems: 30, floorItems: 9, ...over,
});
const cats = (b: Brief) => b.slots.map((s) => s.category);

describe('RD-4 core table', () => {
  it('uses only leaf categories of the catalogue vocabulary', () => {
    const leaves = new Set(CATEGORY_SLUGS);
    for (const [type, list] of Object.entries(ROOM_CORE)) {
      for (const e of list!) {
        for (const c of e.add) expect(leaves.has(c), `${type}: ${c}`).toBe(true);
        for (const c of e.also ?? []) expect(c in CATEGORY_TREE, `${type}: ${c}`).toBe(true);
      }
    }
    expect(Object.keys(ROOM_CORE)).toEqual(expect.arrayContaining(['LIVING', 'BEDROOM', 'DINING']));
  });
});

describe('RD-4 prompt', () => {
  it('flag off: the prefix is the unchanged one (same rule, no completeness text)', () => {
    expect(briefPrefix()).toBe(briefPrefix({ complete: false }));
    expect(briefPrefix()).toContain('"maxNewItems" is an upper limit, not a goal');
    expect(briefPrefix()).not.toContain('COMPLETE ROOM');
    expect(briefPrefix()).not.toContain('CORE BY ROOM TYPE');
  });
  it('flag on: replaces the "far fewer" rule and carries the static core table', () => {
    const p = briefPrefix({ complete: true });
    expect(p).toContain('COMPLETE ROOM');
    expect(p).not.toContain('most rooms need far fewer');
    expect(p).toContain('LIVING: ');
    expect(p).toBe(briefPrefix({ complete: true }));
  });
  it('the data block only carries furnishing when asked', () => {
    const base = { mode: 'FULL_ROOM', priceBand: null, maxNewItems: 10, room: {}, existing: [], pinned: [], brief: 'x' };
    const off = JSON.stringify(briefMessage(base));
    expect(off).not.toContain('furnishing');
    const on = JSON.stringify(briefMessage({ ...base, complete: { unavailableCategories: ['yan-sehpa'] } }));
    expect(on).toContain('\\"furnishing\\":\\"complete\\"');
    expect(on).toContain('yan-sehpa');
  });
});

describe('backfillCore', () => {
  const sparse = brief([slot('kanepe', { priority: 5, mustHave: true }), slot('sehpa'), slot('hali'), slot('parke', { surfaceTarget: 'FLOOR' }), slot('duvar-aplik', { count: 2 }), slot('bitki', { count: 2 })]);
  it('completes an empty living room: wall finish, tv unit, armchair, ceiling light, curtain (window), floor lamp', () => {
    const r = backfillCore(sparse, input());
    expect(cats(r.brief).slice(sparse.slots.length)).toEqual(['boya', 'tv-unitesi', 'berjer', 'plafonyer', 'perde', 'lambader']);
    expect(r.brief.slots.find((s) => s.category === 'boya')).toMatchObject({ surfaceTarget: 'WALL', named: false, mustHave: false, priority: 2, count: 1, colours: [] });
    expect(r.added.map((a) => a.category)).toEqual(['boya', 'tv-unitesi', 'berjer', 'plafonyer', 'perde', 'lambader']);
    expect(planSlots({ brief: r.brief, room, pinnedCategories: new Set(), maxNewItems: 30 }).slots.length).toBeGreaterThan(sparse.slots.length);
  });
  it('is a no-op for a room type without a core and returns the same brief object', () => {
    const k = brief([slot('buzdolabi')], { roomType: 'KITCHEN' });
    expect(backfillCore(k, input()).brief).toBe(k);
  });
  it('skips what exists, is pinned or already planned; a wall finish of any category counts', () => {
    const r = backfillCore(sparse, input({
      existingCategories: new Set(['tv-unitesi', 'koltuk']), pinnedCategories: new Set(['plafonyer', 'lambader']),
    }));
    expect(r.added.map((a) => a.category)).toEqual(['boya', 'perde']);
    const papered = backfillCore(brief([slot('duvar-kagidi', { surfaceTarget: 'ACCENT_WALL' })]), input());
    expect(cats(papered.brief)).not.toContain('boya');
  });
  it('adds no curtain without a window', () => {
    const r = backfillCore(sparse, input({ room: bare }));
    expect(cats(r.brief)).not.toContain('perde');
    expect(r.skipped.noWindow).toBe(1);
  });
  it('never exceeds maxNewItems, the floor capacity or the slot cap', () => {
    const tight = backfillCore(sparse, input({ maxNewItems: 8 })); // planned objects: 1+1+1+2+2 = 7, one more fits
    expect(tight.added.map((a) => a.category)).toEqual(['boya', 'tv-unitesi']);
    expect(tight.skipped.itemsFull).toBeGreaterThan(0);
    const floorFull = backfillCore(sparse, input({ floorItems: 4 })); // kanepe, sehpa, bitki x2 already 4
    expect(floorFull.added.map((a) => a.category)).not.toContain('tv-unitesi');
    expect(floorFull.added.map((a) => a.category)).not.toContain('berjer');
    expect(floorFull.added.map((a) => a.category)).toContain('plafonyer');
    const many = brief(Array.from({ length: 30 }, () => slot('kanepe')));
    expect(backfillCore(many, input()).brief).toBe(many);
  });
  it('skips or substitutes categories without a live product', () => {
    const r = backfillCore(sparse, input({ availableCategories: ['kanepe', 'boya', 'koltuk', 'plafonyer', 'perde'] }));
    const added = r.added.map((a) => a.category);
    expect(added).toContain('koltuk'); // berjer is empty, koltuk stands in
    expect(added).not.toContain('tv-unitesi');
    expect(added).not.toContain('lambader');
    expect(r.skipped.unavailable).toBe(2);
  });
  it('plans dining chairs as a group and reduces them to what the floor still holds', () => {
    const d = brief([slot('yemek-masasi')], { roomType: 'DINING' });
    expect(backfillCore(d, input()).brief.slots.find((s) => s.category === 'sandalye')!.count).toBe(4);
    expect(backfillCore(d, input({ floorItems: 4 })).brief.slots.find((s) => s.category === 'sandalye')!.count).toBe(3);
    expect(cats(backfillCore(d, input({ floorItems: 2 })).brief)).not.toContain('sandalye');
  });
});

describe('rug fit filter', () => {
  // T-shaped room: a 6 x 2.6 bar on top of a 2.6 x 3 stem (arms 2.6 m deep).
  const tee = { ...room, floorPolygon: [[0, 0], [6, 0], [6, 2.6], [4.2, 2.6], [4.2, 5.6], [1.8, 5.6], [1.8, 2.6], [0, 2.6]] } as typeof room;
  const fits = roomRectFit(tee);
  const rug = (w: number, d: number) => ({ kind: 'OBJECT', dimsM: [w, d, 0.02] as [number, number, number] });
  it('answers rectangle fit on a concave room in either orientation', () => {
    expect(fits(4, 2.2)).toBe(true);
    expect(fits(2.2, 4)).toBe(true);
    expect(fits(4, 2.8)).toBe(false);
    expect(fits(7, 1)).toBe(false);
  });
  it('keeps fitting rugs (with a 0.3 m margin per side) and drops the others', () => {
    const pool = [rug(2, 1.4), rug(4, 2.8), rug(2.3, 1.6), rug(2.2, 2.2)];
    expect(filterRugsThatFit('hali', pool, fits)).toEqual([pool[0], pool[2]]);
  });
  it('falls back to the whole pool when no rug fits, and leaves other categories alone', () => {
    const big = [rug(4, 2.8), rug(5, 3.5)];
    expect(filterRugsThatFit('hali', big, fits)).toEqual(big);
    expect(filterRugsThatFit('kanepe', big, fits)).toEqual(big);
  });
});

describe('RD-4 rug size (living room)', () => {
  const fitsAll = () => true;
  const rug = (w: number, d: number) => ({ kind: 'OBJECT', dimsM: [w, d, 0.02] as [number, number, number] });
  const pool = [rug(1.2, 1.8), rug(2, 3), rug(1.5, 1.5), rug(2.4, 3.4)];
  it('drops doormat-sized rugs (long side < 1.9 m or short side < 1.4 m)', () => {
    expect(selectRugs('hali', pool, fitsAll, {})).toEqual([pool[1], pool[3]]);
  });
  it('scales the long-side minimum with the known sofa width (0.8 x 2.4 = 1.92 m, 0.8 x 4.0 = 3.2 m)', () => {
    expect(selectRugs('hali', pool, fitsAll, { sofaWidthM: 2.4 })).toEqual([pool[1], pool[3]]);
    expect(selectRugs('hali', pool, fitsAll, { sofaWidthM: 4 })).toEqual([pool[3]]);
  });
  it('keeps the fitting pool when no rug is big enough, the original pool when none fits, and skips the size rule when not sized', () => {
    const small = [rug(1.2, 1.8), rug(1.5, 1.5)];
    expect(selectRugs('hali', small, fitsAll, {})).toEqual(small);
    expect(selectRugs('hali', pool, () => false, {})).toEqual(pool);
    expect(selectRugs('hali', pool, fitsAll)).toEqual(pool);
  });
  it('size only applies among rugs that fit the room', () => {
    const fits = (w: number, d: number) => Math.max(w, d) <= 3.7;
    expect(selectRugs('hali', pool, fits, {})).toEqual([pool[1]]);
  });
});
