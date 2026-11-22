import { RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { AMBIGUITY_M, doorCentres, nearestDoorM, openingCentres, resolveReference, resolveTargets, type ResolveContext } from './target-resolver';

/** The owner's live-test room (capture eb3d3170): 4.8 x 5.6, door on wall 0 (z = 0) offset 0.3 width 0.95, window on wall 1. */
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [4.8, 0], [4.8, 5.6], [0, 5.6]], ceilingHeight: 2.7,
  openings: [
    { id: '0d4f191d-d68b-437a-b91b-b08b40e1aba9', wallIndex: 0, type: 'DOOR', width: 0.95, height: 2.1, sillHeight: 0, offset: 0.3, swing: 'INWARD_RIGHT' },
    { id: '271af07f-8c4f-4ee6-9014-d578f48ed036', wallIndex: 1, type: 'WINDOW', width: 2, height: 1.3, sillHeight: 0.9, offset: 1.7, swing: 'NONE' },
  ],
});
const item = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'AI', ...extra }) as PlacedItem;
const CATEGORY: Record<string, string> = { arm: 'berjer', sofa: 'kanepe', tv: 'televizyon', unit: 'tv-unitesi', coffee: 'sehpa' };
const NEAR = item('s2-1', 'arm', 1.77, 1.354);
const FAR = item('s2-2', 'arm', 1.6706, 4.3419);
const items = [item('s4', 'unit', 0.21, 2.8), item('s5', 'tv', 0.21, 2.8, { parentItemId: 's4', anchor: 'SURFACE' }), item('s1', 'sofa', 3.19, 2.827), NEAR, FAR, item('s6', 'coffee', 2.3, 2.86)];
const ctx = (over: Partial<ResolveContext> = {}): ResolveContext => ({ room, items, categoryOf: (i) => CATEGORY[i.productId], ...over });

describe('opening geometry of the owner room', () => {
  it('puts the door on wall 0 and measures the armchairs from it (what get_my_design shows as nearestDoorM)', () => {
    const [door] = doorCentres(room);
    expect(door!.z).toBeLessThan(0.3);
    expect(door!.x).toBeCloseTo(0.775, 1);
    expect(nearestDoorM(NEAR, [door!])).toBeCloseTo(1.7, 0);
    expect(nearestDoorM(FAR, [door!])).toBeCloseTo(4.4, 0);
    expect(nearestDoorM(NEAR, [])).toBeNull();
    expect(openingCentres(room, 'WINDOW')).toHaveLength(1);
  });
});

describe('resolveTargets (server-side referent resolution)', () => {
  it('"the armchair near the door" is s2-1, "the other one / the far one" is s2-2', () => {
    expect(resolveTargets(ctx(), [{ category: 'berjer', selector: 'nearest_door' }])).toEqual({ ok: true, itemIds: ['s2-1'] });
    expect(resolveTargets(ctx(), [{ category: 'berjer', selector: 'farthest_door' }])).toEqual({ ok: true, itemIds: ['s2-2'] });
  });
  it('is independent of item order and of the category case', () => {
    expect(resolveTargets(ctx({ items: [...items].reverse() }), [{ category: 'Berjer', selector: 'nearest_door' }])).toEqual({ ok: true, itemIds: ['s2-1'] });
  });
  it('nearest window picks by the window centre; nearest tv by the TV', () => {
    // window centre is on wall 1 (x = 4.8, z = 2.7): both armchairs are about 3 m away, the room does not tell them apart
    expect(resolveTargets(ctx(), [{ category: 'berjer', selector: 'nearest_window' }])).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS', reason: 'TOO_CLOSE' });
    const moved = ctx({ items: [...items.filter((i) => i.id !== 's2-2'), item('s2-2', 'arm', 4.2, 2.7)] });
    expect(resolveTargets(moved, [{ category: 'berjer', selector: 'nearest_window' }])).toEqual({ ok: true, itemIds: ['s2-2'] });
    expect(resolveTargets(moved, [{ category: 'berjer', selector: 'farthest_window' }])).toEqual({ ok: true, itemIds: ['s2-1'] });
    // TV at (0.21, 2.8): s2-1 is 2.4 away, s2-2 is 2.2 away -> closer than AMBIGUITY_M apart, so the room cannot tell them apart
    expect(resolveTargets(ctx(), [{ category: 'berjer', selector: 'nearest_tv' }])).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS', reason: 'TOO_CLOSE' });
  });
  it('returns ITEM_AMBIGUOUS (with the candidates) when two candidates are within 0.3 m of each other', () => {
    const twins = [item('a', 'arm', 2, 2), item('b', 'arm', 2, 2.2)];
    const result = resolveTargets(ctx({ items: twins }), [{ category: 'berjer', selector: 'nearest_door' }]);
    expect(AMBIGUITY_M).toBe(0.3);
    expect(result).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS', reason: 'TOO_CLOSE' });
    if (!result.ok && result.error === 'ITEM_AMBIGUOUS') expect(result.candidates.map((c) => c.itemId).sort()).toEqual(['a', 'b']);
    // just beyond the threshold it resolves
    expect(resolveTargets(ctx({ items: [item('a', 'arm', 2, 2), item('b', 'arm', 2, 2.5)] }), [{ category: 'berjer', selector: 'nearest_door' }])).toEqual({ ok: true, itemIds: ['a'] });
  });
  it('"only" and a bare category are ambiguous with two identical items and resolve with one', () => {
    expect(resolveTargets(ctx(), [{ category: 'berjer', selector: 'only' }])).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL' });
    expect(resolveTargets(ctx(), [{ category: 'kanepe', selector: 'only' }])).toEqual({ ok: true, itemIds: ['s1'] });
    expect(resolveTargets(ctx(), [{ category: 'kanepe', selector: 'nearest_door' }])).toEqual({ ok: true, itemIds: ['s1'] });
  });
  it('"all" takes every item of the category; targets are deduplicated and bounded', () => {
    expect(resolveTargets(ctx(), [{ category: 'berjer', selector: 'all' }, { category: 'berjer', selector: 'nearest_door' }])).toEqual({ ok: true, itemIds: ['s2-1', 's2-2'] });
    const many = Array.from({ length: 9 }, (_, n) => item(`c${n}`, 'arm', n * 0.5, 1));
    expect(resolveTargets(ctx({ items: many }), [{ category: 'berjer', selector: 'all' }])).toEqual({ ok: false, error: 'TOO_MANY_TARGETS' });
  });
  it('says so when the category is absent or the room has no door / window / tv to measure from', () => {
    expect(resolveTargets(ctx(), [{ category: 'yatak', selector: 'only' }])).toMatchObject({ ok: false, error: 'TARGET_NOT_FOUND', categories: expect.arrayContaining(['berjer', 'kanepe']) });
    const noDoor = RoomDocumentSchema.parse({ ...room, openings: [] });
    expect(resolveTargets(ctx({ room: noDoor }), [{ category: 'berjer', selector: 'nearest_door' }])).toMatchObject({ ok: false, error: 'SELECTOR_UNAVAILABLE', missing: 'DOOR' });
    expect(resolveTargets(ctx({ room: noDoor }), [{ category: 'berjer', selector: 'nearest_window' }])).toMatchObject({ ok: false, error: 'SELECTOR_UNAVAILABLE', missing: 'WINDOW' });
    expect(resolveTargets(ctx({ items: [NEAR, FAR] }), [{ category: 'berjer', selector: 'nearest_tv' }])).toMatchObject({ ok: false, error: 'SELECTOR_UNAVAILABLE', missing: 'TV' });
  });
});

describe('resolveReference ("next to the other armchair")', () => {
  it('other = the one armchair that is not moving', () => {
    expect(resolveReference(ctx(), { category: 'berjer', selector: 'other' }, ['s2-1'])).toEqual({ ok: true, itemIds: ['s2-2'] });
    expect(resolveReference(ctx(), { category: 'berjer', selector: 'other' }, ['s2-2'])).toEqual({ ok: true, itemIds: ['s2-1'] });
  });
  it('is never one of the moving items and is ambiguous with several candidates', () => {
    expect(resolveReference(ctx(), { category: 'berjer', selector: 'other' }, ['s2-1', 's2-2'])).toMatchObject({ ok: false, error: 'TARGET_NOT_FOUND' });
    expect(resolveReference(ctx(), { category: 'berjer', selector: 'farthest_door' }, ['s2-2'])).toEqual({ ok: true, itemIds: ['s2-1'] });
    const three = [...items, item('s2-3', 'arm', 3.5, 4.5)];
    expect(resolveReference(ctx({ items: three }), { category: 'berjer', selector: 'other' }, ['s2-1'])).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
  });
});
