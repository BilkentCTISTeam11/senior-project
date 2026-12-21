import { RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { InteractionView } from './interaction-context';
import { AMBIGUITY_M, doorCentres, groupCueFor, otherTooIn, idsGroupFailure, nearestDoorM, openingCentres, resolveReference, resolveTargets, type ResolveContext } from './target-resolver';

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
  it('S4.0 groupCue (opt-in): `all` over several items needs a group word in the USER message, else ITEM_AMBIGUOUS with the candidates', () => {
    const all = [{ category: 'berjer', selector: 'all' as const }];
    const ask = resolveTargets(ctx(), all, { groupCue: { userRequest: 'Berjeri biraz sağa al.' } });
    expect(ask).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', category: 'berjer', selector: 'all' });
    expect(resolveTargets(ctx(), all, { groupCue: { userRequest: undefined } })).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
    expect(resolveTargets(ctx(), all, { groupCue: { userRequest: 'Move both armchairs right.' } })).toEqual({ ok: true, itemIds: ['s2-1', 's2-2'] });
    expect(resolveTargets(ctx(), all)).toEqual({ ok: true, itemIds: ['s2-1', 's2-2'] }); // without the option nothing changes
  });
  it('FIX-01 R3: the explicit Turkish plural on the category noun is a group cue; the singular, a prefix look-alike, ablative / genitive and "one of them" are not', () => {
    for (const [text, category] of [['lambaderleri kapının önüne taşı', 'lambader'], ['Lambaderler sağa gitsin', 'lambader'], ['berjerleri sağa al', 'berjer'], ['sandalyeleri yaklaştır', 'sandalye'], ['berjerlere bak', 'berjer'], ['berjerlerle birlikte taşı', 'berjer']] as const) {
      expect(groupCueFor(text, category), text).toBe(true);
    }
    for (const [text, category] of [['lambaderi kapının önüne taşı', 'lambader'], ['berjeri sağa al', 'berjer'], ['lambaderin yanına taşı', 'lambader'], ['Move the armchairs right', 'berjer'],
      ['berjerlerden birini kapıya taşı', 'berjer'], ['lambaderlerden birini sağa al', 'lambader'], ['sandalyelerden sadece birini yaklaştır', 'sandalye'], ['berjerlerin birini taşı', 'berjer'],
      ['berjerleri sadece birini taşı', 'berjer'], ['berjerleri tek tek taşı', 'berjer']] as const) {
      expect(groupCueFor(text, category), text).toBe(false);
    }
    expect(resolveTargets(ctx(), [{ category: 'berjer', selector: 'all' }], { groupCue: { userRequest: 'berjerleri sağa al' } })).toEqual({ ok: true, itemIds: ['s2-1', 's2-2'] });
  });
  it('FIX-01 R3: "ikisini de" borrows the previous message only as the answer to an ITEM_AMBIGUOUS of the same category', () => {
    const all = [{ category: 'berjer', selector: 'all' as const }];
    const prior = { userRequest: 'berjerleri kapının önüne taşı', ambiguousIds: ['s2-1', 's2-2'], ambiguousCategory: 'berjer' };
    expect(resolveTargets(ctx(), all, { groupCue: { userRequest: 'ikisini de taşı' } })).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
    expect(resolveTargets(ctx(), all, { groupCue: { userRequest: 'ikisini de taşı', prior } })).toEqual({ ok: true, itemIds: ['s2-1', 's2-2'] });
    // no ambiguity before it (turn 1 was simply applied): "sadece birini" must not inherit the old plural
    expect(resolveTargets(ctx(), all, { groupCue: { userRequest: 'şimdi sadece birini kapıya yaklaştır', prior: { userRequest: 'berjerleri sağa al' } } })).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
    expect(resolveTargets(ctx(), all, { groupCue: { userRequest: 'ikisini de taşı', prior: { ...prior, ambiguousCategory: 'kanepe' } } })).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
    expect(resolveTargets(ctx(), all, { groupCue: { userRequest: 'berjeri sola al', prior } })).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
  });
  it('FIX-01 R3: explicit ids equal (as a set) to the previous ITEM_AMBIGUOUS candidates are accepted only when the current message picks them all', () => {
    const c = ctx();
    const prior = { ambiguousIds: ['s2-2', 's2-1'], ambiguousCategory: 'berjer' };
    expect(idsGroupFailure(c, ['s2-1', 's2-2'], 'ikisini de taşı')).toMatchObject({ error: 'ITEM_AMBIGUOUS' });
    for (const said of ['ikisini de taşı', 'hepsini taşı', 'tümünü taşı', 'move both', 'move them all', 'berjerleri taşı']) expect(idsGroupFailure(c, ['s2-1', 's2-2'], said, prior), said).toBeUndefined();
    expect(idsGroupFailure(c, ['s2-1', 's2-2'], 'taşı', prior)).toMatchObject({ error: 'ITEM_AMBIGUOUS' });
    // partitive "one of the two / of all" never picks all
    for (const said of ['ikisinden birini taşı', 'hepsinden birini taşı', 'move one of them', 'ikisini değil sadece birini taşı']) expect(idsGroupFailure(c, ['s2-1', 's2-2'], said, prior), said).toMatchObject({ error: 'ITEM_AMBIGUOUS' });
    expect(idsGroupFailure(c, ['s2-1'], 'ikisini de taşı', prior)).toMatchObject({ error: 'ITEM_AMBIGUOUS', category: 'berjer' });
    expect(idsGroupFailure(c, ['s2-1', 's2-2', 's1'], 'ikisini de taşı', prior)).toMatchObject({ error: 'ITEM_AMBIGUOUS' });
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

describe('FIX-01 live run 2 (A7): "televizyon" with no separate TV item is the TV unit', () => {
  const noTv = items.filter((i) => i.id !== 's5');
  it('televizyon / tv resolve to the tv-unitesi when the room has no TV item; a real TV item still wins', () => {
    expect(resolveReference(ctx({ items: noTv }), { category: 'televizyon', selector: 'only' }, ['s6'])).toEqual({ ok: true, itemIds: ['s4'] });
    expect(resolveReference(ctx({ items: noTv }), { category: 'tv', selector: 'only' }, ['s6'])).toEqual({ ok: true, itemIds: ['s4'] });
    expect(resolveReference(ctx(), { category: 'televizyon', selector: 'only' }, ['s6'])).toEqual({ ok: true, itemIds: ['s5'] });
    // both a TV and a TV unit present: the model's literal "tv" means the TV (the real category), never the unit
    expect(resolveReference(ctx(), { category: 'tv', selector: 'only' }, ['s6'])).toEqual({ ok: true, itemIds: ['s5'] });
    expect(resolveReference(ctx({ items: noTv }), { category: 'sehpa2', selector: 'only' }, ['s6'])).toMatchObject({ ok: false, error: 'TARGET_NOT_FOUND' });
  });
});

describe('FIX-02 live run 3 (G5): "the other one too" means the item(s) the previous card did NOT move', () => {
  const lamp = (id: string, x: number) => item(id, 'lampp', x, 1);
  const lamps = (n: number) => Array.from({ length: n }, (_, i) => lamp(`l${i + 1}`, 1 + i));
  const withLamps = (n: number) => ctx({ items: lamps(n), categoryOf: () => 'lambader' });
  const prior = { userRequest: 'Lambaderi kapının önünden çek', movedIds: ['l1'] };
  const all = [{ category: 'lambader', selector: 'all' as const }];
  it('2 lamps, one moved last turn: only the other one', () => {
    for (const text of ['Diğerini de', 'Öbürünü de', 'the other one too', 'The other one as well'])
      expect(resolveTargets(withLamps(2), all, { groupCue: { userRequest: text, prior } }), text).toEqual({ ok: true, itemIds: ['l2'] });
  });
  it('3 lamps: two remain, so the question stands (ITEM_AMBIGUOUS); without a known moved item too', () => {
    expect(resolveTargets(withLamps(3), all, { groupCue: { userRequest: 'Diğerini de', prior } })).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
    expect(resolveTargets(withLamps(2), all, { groupCue: { userRequest: 'Diğerini de', prior: { userRequest: prior.userRequest } } })).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS' });
  });
  it('is no cue for "the other side too", other categories, a missing previous message or a missing "too"', () => {
    expect(otherTooIn('Move it to the other side too', prior, 'lambader')).toBe(false);
    expect(otherTooIn('Diğerini de', undefined, 'lambader')).toBe(false);
    expect(otherTooIn('Diğerini de', { userRequest: 'Berjeri çek' }, 'lambader')).toBe(false);
    expect(otherTooIn('Diğerini kapat', prior, 'lambader')).toBe(false);
    expect(otherTooIn('Diğer lambaderi de', prior, 'lambader')).toBe(false);
    expect(otherTooIn('the other one too', prior, 'lambader')).toBe(true);
  });
});

describe('S1.3 context selectors (last_moved, last_reference, selected, other target)', () => {
  const view = (over: Partial<InteractionView> = {}): InteractionView => ({ versionMatches: true, selected: [], lastMoved: [], lastReference: [], ...over });
  const withView = (over: Partial<InteractionView> = {}) => ctx({ interaction: view(over) });

  it('selected: the selected items of the named category; items of other categories are not silently taken', () => {
    expect(resolveTargets(withView({ selected: ['s2-2'] }), [{ category: 'berjer', selector: 'selected' }])).toEqual({ ok: true, itemIds: ['s2-2'] });
    expect(resolveTargets(withView({ selected: ['s2-2', 's6'] }), [{ category: 'berjer', selector: 'selected' }])).toEqual({ ok: true, itemIds: ['s2-2'] });
    expect(resolveTargets(withView({ selected: ['s6'] }), [{ category: 'berjer', selector: 'selected' }])).toMatchObject({ ok: false, error: 'TARGET_NOT_FOUND', categories: ['sehpa'] });
    expect(resolveTargets(withView(), [{ category: 'berjer', selector: 'selected' }])).toMatchObject({ ok: false, error: 'CONTEXT_MISSING', reason: 'NOTHING_SELECTED' });
  });

  it('last_moved and last_reference come from the last applied operation; without one they are CONTEXT_MISSING, never a guess', () => {
    const v = withView({ lastMoved: ['s6'], lastReference: ['s5'] });
    expect(resolveTargets(v, [{ category: 'sehpa', selector: 'last_moved' }])).toEqual({ ok: true, itemIds: ['s6'] });
    expect(resolveReference(v, { category: 'televizyon', selector: 'last_reference' }, ['s2-1'])).toEqual({ ok: true, itemIds: ['s5'] });
    expect(resolveTargets(withView(), [{ category: 'sehpa', selector: 'last_moved' }])).toMatchObject({ ok: false, error: 'CONTEXT_MISSING', reason: 'NO_PREVIOUS_MOVEMENT' });
    expect(resolveTargets(ctx(), [{ category: 'sehpa', selector: 'last_moved' }])).toMatchObject({ ok: false, error: 'CONTEXT_MISSING', reason: 'NO_CONTEXT' });
    expect(resolveReference(ctx(), { category: 'sehpa', selector: 'last_reference' }, [])).toMatchObject({ ok: false, error: 'CONTEXT_MISSING' });
  });

  it('a reference that is the moved item is REFERENCE_IS_TARGET; a context selector naming two items is ambiguous as a reference', () => {
    expect(resolveReference(withView({ lastMoved: ['s6'] }), { category: 'sehpa', selector: 'last_moved' }, ['s6'])).toEqual({ ok: false, error: 'REFERENCE_IS_TARGET' });
    expect(resolveReference(withView({ selected: ['s2-1', 's2-2'] }), { category: 'berjer', selector: 'selected' }, ['s6'])).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS', candidates: [{ itemId: 's2-1' }, { itemId: 's2-2' }] });
  });

  it('other (as a TARGET): the other item of the category than the last moved one, else the selected one; ambiguous unless exactly one', () => {
    expect(resolveTargets(withView({ lastMoved: ['s2-1'] }), [{ category: 'berjer', selector: 'other' }])).toEqual({ ok: true, itemIds: ['s2-2'] });
    expect(resolveTargets(withView({ selected: ['s2-2'] }), [{ category: 'berjer', selector: 'other' }])).toEqual({ ok: true, itemIds: ['s2-1'] });
    // the last moved item wins over the selection
    expect(resolveTargets(withView({ lastMoved: ['s2-1'], selected: ['s2-2'] }), [{ category: 'berjer', selector: 'other' }])).toEqual({ ok: true, itemIds: ['s2-2'] });
    const three = [...items, item('s2-3', 'arm', 3.5, 4)];
    expect(resolveTargets(ctx({ items: three, interaction: view({ lastMoved: ['s2-1'] }) }), [{ category: 'berjer', selector: 'other' }])).toMatchObject({ ok: false, error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', candidates: [{ itemId: 's2-2' }, { itemId: 's2-3' }] });
    // a category with no anchor in the context is not guessed; a lone item has no other
    expect(resolveTargets(withView({ lastMoved: ['s2-1'] }), [{ category: 'sehpa', selector: 'other' }])).toMatchObject({ ok: false, error: 'CONTEXT_MISSING', reason: 'NO_ANCHOR_OF_CATEGORY' });
    expect(resolveTargets(withView(), [{ category: 'berjer', selector: 'other' }])).toMatchObject({ ok: false, error: 'CONTEXT_MISSING' });
    expect(resolveTargets(ctx({ items: items.filter((i) => i.id !== 's2-2'), interaction: view({ lastMoved: ['s2-1'] }) }), [{ category: 'berjer', selector: 'other' }])).toMatchObject({ ok: false, error: 'TARGET_NOT_FOUND' });
  });

  it('a reference `other` keeps its old meaning (the other item of the category that is not moving), no context needed', () => {
    expect(resolveReference(ctx(), { category: 'berjer', selector: 'other' }, ['s2-1'])).toEqual({ ok: true, itemIds: ['s2-2'] });
  });

  it('stale context (another version, the item is gone or moved elsewhere) is CONTEXT_STALE; an id that is simply absent in the same version is ITEM_NOT_FOUND', () => {
    expect(resolveTargets(withView({ lastMoved: ['s6'], versionMatches: false, stale: { reason: 'POSE_CHANGED', itemId: 's6' } }), [{ category: 'sehpa', selector: 'last_moved' }]))
      .toEqual({ ok: false, error: 'CONTEXT_STALE', selector: 'last_moved', reason: 'POSE_CHANGED', itemId: 's6' });
    expect(resolveTargets(withView({ lastMoved: ['ghost'], versionMatches: false }), [{ category: 'sehpa', selector: 'last_moved' }])).toMatchObject({ ok: false, error: 'CONTEXT_STALE', reason: 'ITEM_DELETED', itemId: 'ghost' });
    expect(resolveTargets(withView({ lastMoved: ['ghost'] }), [{ category: 'sehpa', selector: 'last_moved' }])).toEqual({ ok: false, error: 'ITEM_NOT_FOUND', selector: 'last_moved', itemIds: ['ghost'] });
    expect(resolveTargets(withView({ selected: ['ghost'] }), [{ category: 'berjer', selector: 'selected' }])).toMatchObject({ ok: false, error: 'ITEM_NOT_FOUND', itemIds: ['ghost'] });
    expect(resolveReference(withView({ lastReference: ['ghost'] }), { category: 'televizyon', selector: 'last_reference' }, [])).toMatchObject({ ok: false, error: 'ITEM_NOT_FOUND' });
    // a stale last operation does not make the user's CURRENT selection unusable
    expect(resolveTargets(withView({ selected: ['s2-2'], versionMatches: false, stale: { reason: 'ITEM_DELETED', itemId: 'x' } }), [{ category: 'berjer', selector: 'selected' }])).toEqual({ ok: true, itemIds: ['s2-2'] });
  });
});
