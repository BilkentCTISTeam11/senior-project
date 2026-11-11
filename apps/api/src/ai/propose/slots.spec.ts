import { describe, expect, it } from 'vitest';
import { roomOpenings, wallsOf } from '@keyif/scene-engine';
import { emptyScene, type SceneDocument } from '@keyif/scene-schema';
import { curtainedWindowIds, curtainWindows } from './code-placed';
import { World } from './__fixtures__/world';
import { AI_MAX_NEW_ITEMS, MAX_BRIEF_SLOTS, MAX_SLOT_COUNT, namesCurtains, namesSofa, normaliseShare, planSlots } from './slots';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CATEGORY_SLUGS, SURFACE_CATEGORIES, isOpeningCategory } from './vocabulary';
import { unitBudgets } from './budget';
import { SLOT_COUNTS, type Brief } from './stages/brief';

const room = new World().room;
const slot = (category: string, over: Record<string, unknown> = {}) => ({ category, surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] as string[], ...over });
const brief = (slots: ReturnType<typeof slot>[], over: Partial<Brief> = {}): Brief => ({
  onTopic: true, roomType: 'LIVING', style: ['modern'], palette: { tone: 'LIGHT', warmth: 'NEUTRAL', accents: [] }, lighting: 'DAYLIGHT', baseboard: true,
  budgetShare: { floor: 1, wall: 1, ceiling: 1, openings: 1, lighting: 1, furniture: 1, appliance: 1, textile: 1 }, summary: 's', unmet: [],
  slots: slots as Brief['slots'], ...over,
});
const plan = (b: Brief, over: { pinned?: string[]; max?: number | null } = {}) =>
  planSlots({ brief: b, room, pinnedCategories: new Set(over.pinned ?? []), maxNewItems: over.max === undefined ? 20 : over.max });

describe('planSlots', () => {
  it('mints s1..sN in the model order and derives layers from the category tree', () => {
    const p = plan(brief([slot('kanepe'), slot('parke', { surfaceTarget: 'FLOOR' }), slot('lambader'), slot('hali')]));
    expect(p.slots.map((s) => [s.slotId, s.layer])).toEqual([['s1', 'FURNITURE'], ['s2', 'FLOOR'], ['s3', 'LIGHTING'], ['s4', 'TEXTILE']]);
    expect(p.slots.find((s) => s.category === 'parke')).toMatchObject({ kind: 'SURFACE', surfaceTarget: 'FLOOR', count: 1 });
  });
  it('resolves surface targets by what the category can serve, and binds an accent wall to the longest wall without an opening', () => {
    const p = plan(brief([slot('parke', { surfaceTarget: 'WALL' }), slot('boya', { surfaceTarget: 'ACCENT_WALL' }), slot('boya', { surfaceTarget: 'CEILING' }), slot('boya', { surfaceTarget: 'NONE' })]));
    expect(p.slots.map((s) => [s.category, s.surfaceTarget, s.accentWallIndex])).toEqual([
      ['parke', 'FLOOR', undefined], ['boya', 'WALL', 1], ['boya', 'CEILING', undefined], ['boya', 'WALL', undefined],
    ]);
  });
  it('merges duplicate slots, drops pinned categories, and drops curtains without a window', () => {
    const p = plan(brief([slot('kanepe', { priority: 2 }), slot('kanepe', { priority: 5, mustHave: true, count: 2 }), slot('hali')]), { pinned: ['hali'] });
    expect(p.slots).toHaveLength(1);
    expect(p.slots[0]).toMatchObject({ category: 'kanepe', count: 3, priority: 5, mustHave: true });
    const noWindow = { ...room, openings: room.openings.filter((o) => o.type !== 'WINDOW') };
    const q = planSlots({ brief: brief([slot('perde'), slot('kanepe')]), room: noWindow, pinnedCategories: new Set(), maxNewItems: 10 });
    expect(q.dropped.map((d) => [d.category, d.reason])).toEqual([['perde', 'NO_WINDOW']]);
    expect(q.slots.map((s) => s.slotId)).toEqual(['s1']);
    expect(q.dropped[0]!.slotId).toBe('s2');
  });
  it('AI-07 E6c: a room whose only window is in an interior wall drops curtains with NO_WINDOW (one window set, curtainWindows)', () => {
    const interior = {
      ...room, openings: room.openings.filter((o) => o.type !== 'WINDOW'), structures: [],
      structureOpenings: [{ id: 'int-win', structureId: 'w', type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.2, swing: 'NONE' }],
    } as unknown as typeof room;
    expect(roomOpenings(interior).some((o) => o.type === 'WINDOW')).toBe(true);
    expect(curtainWindows(interior)).toEqual([]);
    const q = planSlots({ brief: brief([slot('perde'), slot('kanepe')]), room: interior, pinnedCategories: new Set(), maxNewItems: 10 });
    expect(q.dropped.map((d) => [d.category, d.reason])).toEqual([['perde', 'NO_WINDOW']]);
  });
  it('AI-14 F10a (D3): clamps the curtain count to the window count before selection; each extra is ONE_CURTAIN_PER_WINDOW', () => {
    const windows = curtainWindows(room).length;
    expect(windows).toBeGreaterThan(0);
    const p = plan(brief([slot('perde', { count: windows + 2 }), slot('kanepe')]));
    expect(p.slots.find((s) => s.category === 'perde')).toMatchObject({ count: windows });
    expect(p.dropped.map((d) => [d.category, d.reason])).toEqual([['perde', 'ONE_CURTAIN_PER_WINDOW'], ['perde', 'ONE_CURTAIN_PER_WINDOW']]);
    expect(new Set(p.dropped.map((d) => d.slotId)).size).toBe(2);
    const exact = plan(brief([slot('perde', { count: windows })]));
    expect(exact.slots[0]).toMatchObject({ count: windows });
    expect(exact.dropped).toEqual([]);
  });
  it('AI-14 F10a: the owner room (2 windows) plans 2 curtains for a brief asking 3', () => {
    const owner = { ...room, openings: [
      { id: 'w1', type: 'WINDOW', wallIndex: 1, offset: 0.94, width: 1.45, height: 1.4, sillHeight: 0.9 },
      { id: 'w2', type: 'WINDOW', wallIndex: 3, offset: 0.9, width: 1.2, height: 1.4, sillHeight: 0.9 },
      { id: 'd1', type: 'DOOR', wallIndex: 1, offset: 3.15, width: 1.2, height: 2.1, sillHeight: 0 },
    ] } as unknown as typeof room;
    const p = planSlots({ brief: brief([slot('perde', { count: 3 })]), room: owner, pinnedCategories: new Set(), maxNewItems: 20 });
    expect(p.slots[0]).toMatchObject({ category: 'perde', count: 2 });
    expect(p.dropped.map((d) => d.reason)).toEqual(['ONE_CURTAIN_PER_WINDOW']);
  });
  it('AI-14 follow-up 2: a brief that names curtains makes the planned curtain slot named + mustHave, so the item quota keeps it', () => {
    const many = [slot('kanepe', { priority: 5, count: 3 }), slot('sehpa', { priority: 4, count: 4 }), slot('berjer', { priority: 4, count: 4 }), slot('perde', { priority: 1, count: 1 })];
    const text = 'Perdeler bütün pencerelerde, tavana yakın kornişten tül ve fon perde.';
    const named = planSlots({ brief: brief(many), room, pinnedCategories: new Set(), maxNewItems: 8, briefText: text });
    expect(named.slots.find((s) => s.category === 'perde')).toMatchObject({ named: true, mustHave: true, count: curtainWindows(room).length });
    expect(named.dropped.filter((d) => d.category === 'perde')).toEqual([]);
    // Unnamed: the model's flag only; the low-priority curtain is the first the quota removes.
    const plain = planSlots({ brief: brief(many), room, pinnedCategories: new Set(), maxNewItems: 8, briefText: 'Sade bir salon, rahat koltuklar.' });
    expect(plain.slots.some((s) => s.category === 'perde')).toBe(false);
    expect(plain.dropped.find((d) => d.category === 'perde')).toMatchObject({ reason: 'QUOTA_ITEMS' });
    // No text (eval re-plans of old captures): unchanged.
    expect(planSlots({ brief: brief(many), room, pinnedCategories: new Set(), maxNewItems: 8 }).slots.some((s) => s.category === 'perde')).toBe(false);
  });
  it('AI-14 follow-up 2 (h4 brief): every slot mustHave and over the quota: the named curtains (one per window) are taken last', () => {
    // The live h4 brief: 21 slots, all mustHave, the curtain (count 1) late in the list; maxNewItems 15.
    const h4 = ['koltuk', 'berjer', 'sehpa', 'hali', 'tv-unitesi', 'yemek-masasi', 'sandalye', 'tabure', 'mutfak-dolabi', 'buzdolabi', 'firin', 'ocak', 'davlumbaz', 'bulasik-makinesi', 'avize-sarkit', 'lambader', 'perde', 'ayakkabilik-portmanto', 'led-serit']
      .map((c) => slot(c, { mustHave: true, named: true, count: c === 'sandalye' ? 6 : c === 'tabure' ? 2 : 1, priority: 4 }));
    const text = 'Perdeler bütün pencerelerde, tavana yakın kornişten tül ve fon perde.';
    const p = planSlots({ brief: brief(h4), room, pinnedCategories: new Set(), maxNewItems: 15, briefText: text });
    // Review B1: one curtain is protected; extra ones (more windows) are trimmed like any count before a mustHave slot is removed.
    expect(p.slots.find((s) => s.category === 'perde')).toMatchObject({ count: 1 });
    expect(p.dropped.filter((d) => d.category === 'perde').map((d) => d.reason)).toEqual(Array(curtainWindows(room).length - 1).fill('QUOTA_ITEMS'));
    expect(p.slots.filter((s) => s.kind === 'OBJECT' && !s.openingId).reduce((n, s) => n + s.count, 0)).toBeLessThanOrEqual(15);
    // Without the text the curtain is one of the slots the quota removes from the end of the list (the live h4 result).
    const before = planSlots({ brief: brief(h4), room, pinnedCategories: new Set(), maxNewItems: 15 });
    expect(before.dropped.find((d) => d.category === 'perde')).toMatchObject({ reason: 'QUOTA_ITEMS' });
  });
  it('AI-14 follow-up 2 + review S4: namesCurtains (Turkish lower-casing, tül forms, English, negation nearby)', () => {
    const table: [string, boolean][] = [
      ['perde', true], ['Perdeler', true], ['perdeleri açık', true], ['tül perde', true], ['TÜL', true], ['linen curtains', true], ['heavy drapes', true],
      ['salon, perde olsun', true], ['PERDELER', true], ['CURTAINS', true], ['LINEN DRAPERIES', true], ['a curtained bay', true], ['velvet drapery', true],
      ['tülle kaplı', true], ['tülden bir perde', true], ['tüle benzer', true], ['tüllü pencere', true], ['tüller beyaz', true], ['tülü açık', true],
      ['perde olsun, tül olmasın', true], ['no rug, curtains yes', true],
      ['perdesiz bir oda', false], ['PERDESİZ bir oda', false], ['PERDESIZ', false], ['tülay', false], ['tulumba', false], ['kapı ve pencere', false],
      ['curtainwall-free', false], ['perde olmasın', false], ['PERDE OLMASIN', false], ['perde istemiyorum', false], ['tül istemem', false],
      ['perde yok', false], ['perde kesinlikle olmasın', false], ['hayır perde', false], ['no curtains', false], ['NO CURTAINS', false],
      ['without curtains please', false], ['WITHOUT CURTAIN', false], ['without heavy drapes', false],
    ];
    for (const [t, want] of table) expect(namesCurtains(t), t).toBe(want);
  });
  describe('AI-14 review B1: a named curtain is protected for one instance only', () => {
    const threeWindows = { ...room, openings: [
      ...room.openings.filter((o) => o.type !== 'WINDOW'),
      ...[0, 1, 2].map((k) => ({ id: `w${k + 1}`, type: 'WINDOW', wallIndex: k, offset: 0.5, width: 1.2 - k * 0.1, height: 1.4, sillHeight: 0.9 })),
    ] } as unknown as typeof room;
    const two = brief([slot('kanepe', { mustHave: true, priority: 5 }), slot('perde', { priority: 2 })]);
    const run = (max: number) => planSlots({ brief: two, room: threeWindows, pinnedCategories: new Set(), maxNewItems: max, briefText: 'salon, perde olsun' });
    it('the quota trims the extra curtains before it removes the mustHave sofa', () => {
      expect(curtainWindows(threeWindows)).toHaveLength(3);
      expect(run(4).slots.map((s) => [s.category, s.count])).toEqual([['kanepe', 1], ['perde', 3]]);
      // AI-16 E (review B1, budget side): the budget keeps one of them; a single curtain needs no protected count.
      expect(run(4).slots.find((s) => s.category === 'perde')!.protectedCount).toBe(1);
      expect(run(4).slots.find((s) => s.category === 'kanepe')!.protectedCount).toBeUndefined();
      expect(run(2).slots.find((s) => s.category === 'perde')!.protectedCount).toBeUndefined();
      const at3 = run(3);
      expect(at3.slots.map((s) => [s.category, s.count])).toEqual([['kanepe', 1], ['perde', 2]]);
      expect(at3.dropped.map((d) => [d.category, d.reason])).toEqual([['perde', 'QUOTA_ITEMS']]);
      const at2 = run(2);
      expect(at2.slots.map((s) => [s.category, s.count])).toEqual([['kanepe', 1], ['perde', 1]]);
      expect(at2.dropped.map((d) => [d.category, d.reason])).toEqual([['perde', 'QUOTA_ITEMS'], ['perde', 'QUOTA_ITEMS']]);
      expect(new Set(at2.dropped.map((d) => d.slotId)).size).toBe(2);
    });
    it('below two items the single protected curtain is the one kept; at zero nothing is left', () => {
      const at1 = run(1);
      expect(at1.slots.map((s) => [s.category, s.count])).toEqual([['perde', 1]]);
      expect(at1.dropped.map((d) => [d.category, d.reason])).toEqual([['perde', 'QUOTA_ITEMS'], ['perde', 'QUOTA_ITEMS'], ['kanepe', 'QUOTA_ITEMS']]);
      const at0 = run(0);
      expect(at0.slots).toEqual([]);
      expect(at0.dropped.filter((d) => d.category === 'perde')).toHaveLength(3);
    });
    it('review S3: windows that already carry a curtain are not asked again (at least one is)', () => {
      const one = planSlots({ brief: two, room: threeWindows, pinnedCategories: new Set(), maxNewItems: 10, briefText: 'perde olsun', curtainedWindowIds: new Set(['w1', 'w3']) });
      expect(one.slots.find((s) => s.category === 'perde')).toMatchObject({ count: 1, mustHave: true });
      expect(one.dropped).toEqual([]);
      const all = planSlots({ brief: two, room: threeWindows, pinnedCategories: new Set(), maxNewItems: 10, briefText: 'perde olsun', curtainedWindowIds: new Set(['w1', 'w2', 'w3']) });
      expect(all.slots.find((s) => s.category === 'perde')).toMatchObject({ count: 1 });
    });
  });
  it('AI-14 review S3: curtainedWindowIds finds a window with a scene curtain over its span (the codeRelations test)', () => {
    const win = curtainWindows(room)[0]!;
    const wall = wallsOf(room.floorPolygon)[win.wallIndex]!;
    const along = win.offset + win.width / 2;
    const at = { x: wall.start[0]! + wall.dir[0]! * along, y: 1.2, z: wall.start[1]! + wall.dir[1]! * along };
    const curtain = { id: 'c1', productId: 'curtain-1', variantId: null, assetVersion: 1, position: at, rotationY: 0, anchor: 'WALL' as const, wallIndex: win.wallIndex, origin: 'MANUAL' as const };
    const scene: SceneDocument = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [curtain] };
    const width = (id: string) => (id === 'curtain-1' ? 1.4 : null);
    expect([...curtainedWindowIds(room, scene, width)]).toEqual([win.id]);
    expect([...curtainedWindowIds(room, scene, () => null)]).toEqual([]);
    expect([...curtainedWindowIds(room, { ...scene, items: [] }, width)]).toEqual([]);
  });
  it('CV2-21: over a layered rail a window is curtained only when no layer is free (a dangling slot is free)', () => {
    const win = curtainWindows(room)[0]!;
    const wall = wallsOf(room.floorPolygon)[win.wallIndex]!;
    const along = win.offset + win.width / 2;
    const at = { x: wall.start[0]! + wall.dir[0]! * along, y: 1.2, z: wall.start[1]! + wall.dir[1]! * along };
    const curtain = (id: string) => ({ id, productId: 'curtain-1', variantId: null, assetVersion: 1, position: at, rotationY: 0, anchor: 'WALL' as const, wallIndex: win.wallIndex, origin: 'MANUAL' as const });
    const rail = (layers: { itemId?: string }[]) => ({ id: 'r', wallIndex: win.wallIndex, offset: win.offset - 0.15, length: win.width + 0.3, height: 2.4, layers });
    const width = (id: string) => (id === 'curtain-1' ? 1.4 : null);
    const scene = (layers: { itemId?: string }[], items: ReturnType<typeof curtain>[]): SceneDocument =>
      ({ ...emptyScene('00000000-0000-4000-8000-000000000001'), curtainRails: [rail(layers)], items });
    // One curtain on a 2-layer rail: a free layer is left, so the window still takes one.
    expect([...curtainedWindowIds(room, scene([{ itemId: 'a' }, {}], [curtain('a')]), width)]).toEqual([]);
    // Both layers hold a curtain: full.
    expect([...curtainedWindowIds(room, scene([{ itemId: 'a' }, { itemId: 'b' }], [curtain('a'), curtain('b')]), width)]).toEqual([win.id]);
    // A slot naming a missing item is free; a legacy rail (no layers) keeps the one-curtain rule.
    expect([...curtainedWindowIds(room, scene([{ itemId: 'a' }, { itemId: 'gone' }], [curtain('a')]), width)]).toEqual([]);
    // Flag off: a layered rail is full whatever is free.
    expect([...curtainedWindowIds(room, scene([{ itemId: 'a' }, {}], [curtain('a')]), width, false)]).toEqual([win.id]);
    expect([...curtainedWindowIds(room, { ...scene([], [curtain('a')]), curtainRails: [{ id: 'r', wallIndex: win.wallIndex, offset: win.offset - 0.15, length: win.width + 0.3, height: 2.4 }] }, width)]).toEqual([win.id]);
  });
  it('expands door and window slots to one slot per matching opening, ids follow the base', () => {
    const p = plan(brief([slot('kanepe'), slot('kapi', { named: true }), slot('pencere', { named: true }), slot('hali')]));
    expect(p.slots.map((s) => s.slotId)).toEqual(['s1', 's2-o1', 's3-o1', 's4']);
    expect(p.slots[1]).toMatchObject({ openingId: 'door-main', openingKind: 'DOOR', count: 1 });
    expect(p.slots[2]).toMatchObject({ openingId: 'window-main', openingKind: 'WINDOW' });
  });
  describe('AI-07 E8: slot cap (TOO_MANY_SLOTS)', () => {
    const objects = CATEGORY_SLUGS.filter((c) => !(c in SURFACE_CATEGORIES) && !['kapi', 'pencere', 'perde'].includes(c));
    it('AI-17: the cap is 30 slots', () => { expect(MAX_BRIEF_SLOTS).toBe(30); });
    it('keeps 30 slots (mustHave, then priority, then order) in the model order; the cut ones are unplaced after the kept ids', () => {
      expect(objects.length).toBeGreaterThanOrEqual(34);
      const cats = objects.slice(0, 34);
      // Priority 1 at 0, 5, 10, ..., 30; index 5 is mustHave, and so is 33. Of the six priority-1 non-mustHave slots the last four go.
      const p = plan(brief(cats.map((c, i) => slot(c, { priority: (i % 5) + 1, mustHave: i === 5 || i === 33 }))), { max: null });
      const cut = [15, 20, 25, 30].map((i) => cats[i]!); // ties among priority 1 go from the end of the list
      expect(p.slots.map((s) => s.category)).toEqual(cats.filter((c) => !cut.includes(c)));
      expect(p.slots.map((s) => s.slotId)).toEqual(Array.from({ length: MAX_BRIEF_SLOTS }, (_, i) => `s${i + 1}`));
      expect(p.dropped.map((d) => [d.category, d.reason])).toEqual(cut.map((c) => [c, 'TOO_MANY_SLOTS']));
      expect(p.dropped.map((d) => d.slotId)).toEqual(['s31', 's32', 's33', 's34']);
    });
    it('counts places after the pinned filter and the duplicate merge (review S1)', () => {
      const cats = objects.slice(0, 30);
      const p = plan(brief([...cats.map((c) => slot(c)), slot(cats[0]!), slot(objects[30]!)]), { pinned: [objects[30]!], max: null });
      expect(p.slots).toHaveLength(30);
      expect(p.slots[0]).toMatchObject({ category: cats[0], count: 2 });
      expect(p.dropped).toEqual([]);
    });
    it('more than 30 mustHave slots: the cap still holds and the lowest-priority mustHave slots go', () => {
      const cats = objects.slice(0, 32);
      const p = plan(brief(cats.map((c, i) => slot(c, { mustHave: true, priority: i < 2 ? 1 : 4 }))), { max: null });
      expect(p.slots).toHaveLength(30);
      expect(p.dropped.map((d) => [d.category, d.reason])).toEqual([[cats[0], 'TOO_MANY_SLOTS'], [cats[1], 'TOO_MANY_SLOTS']]);
    });
  });
  it('cuts to the item quota lowest priority non-mustHave first (QUOTA_ITEMS), then trims mustHave counts', () => {
    const b = brief([slot('kanepe', { priority: 5, mustHave: true }), slot('hali', { priority: 1 }), slot('sehpa', { priority: 2 }), slot('lambader', { priority: 4 })]);
    const p = plan(b, { max: 2 });
    expect(p.slots.map((s) => s.category)).toEqual(['kanepe', 'lambader']);
    expect(p.dropped.map((d) => [d.category, d.reason]).sort()).toEqual([['hali', 'QUOTA_ITEMS'], ['sehpa', 'QUOTA_ITEMS']]);
    const must = plan(brief([slot('kanepe', { count: 4, mustHave: true }), slot('sehpa', { mustHave: true })]), { max: 3 });
    expect(must.slots.reduce((n, s) => n + s.count, 0)).toBe(3);
  });
  it('AI-17: the item ceiling is 50 (unlimited plan too); a smaller plan remainder wins', () => {
    expect(AI_MAX_NEW_ITEMS).toBe(50);
    const objects = CATEGORY_SLUGS.filter((c) => !(c in SURFACE_CATEGORIES) && !isOpeningCategory(c) && c !== 'perde');
    // 6 x 8 mustHave + 3 optional = 51 object items: the optional slot is the one QUOTA_ITEMS.
    const b = brief([...objects.slice(0, 6).map((c) => slot(c, { count: 8, mustHave: true, priority: 4 })), slot(objects[6]!, { count: 3, priority: 1 })]);
    const items = (p: ReturnType<typeof plan>) => p.slots.reduce((n, x) => n + x.count, 0);
    for (const max of [null, 50, 100]) {
      const p = plan(b, { max });
      expect(items(p)).toBe(48);
      expect(p.dropped.map((d) => [d.category, d.reason])).toEqual([[objects[6], 'QUOTA_ITEMS']]);
    }
    const fits = plan(brief([...objects.slice(0, 6).map((c) => slot(c, { count: 8, mustHave: true })), slot(objects[6]!, { count: 2, priority: 1 })]), { max: null });
    expect(items(fits)).toBe(50);
    expect(fits.dropped).toEqual([]);
    expect(items(plan(b, { max: 12 }))).toBe(12);
  });
  it('AI-20a0: a slot holds up to 16 identical items; merged instances over 16 are QUOTA_ITEMS rows, never cut silently', () => {
    expect(MAX_SLOT_COUNT).toBe(16);
    expect([...SLOT_COUNTS]).toEqual(Array.from({ length: MAX_SLOT_COUNT }, (_, i) => i + 1));
    const twelve = plan(brief([slot('yemek-masasi', { mustHave: true }), slot('sandalye', { count: 12, mustHave: true })]), { max: null });
    expect(twelve.slots.find((s) => s.category === 'sandalye')).toMatchObject({ count: 12 });
    expect(twelve.dropped).toEqual([]);
    const merged = plan(brief([slot('sandalye', { count: 10 }), slot('sandalye', { count: 10 })]), { max: null });
    expect(merged.slots).toHaveLength(1);
    expect(merged.slots[0]).toMatchObject({ category: 'sandalye', count: 16 });
    expect(merged.dropped.map((d) => [d.category, d.reason])).toEqual(Array.from({ length: 4 }, () => ['sandalye', 'QUOTA_ITEMS']));
    expect(new Set(merged.dropped.map((d) => d.slotId)).size).toBe(4);
    // Order (review 2): room-check rejects in draft order, then the overflow rows, ids after the kept slots.
    const noWindow = { ...room, openings: room.openings.filter((o) => o.type !== 'WINDOW') };
    const ordered = planSlots({ brief: brief([slot('perde'), slot('sandalye', { count: 9 }), slot('sandalye', { count: 9 })]), room: noWindow, pinnedCategories: new Set(), maxNewItems: null });
    expect(ordered.dropped.map((d) => [d.slotId, d.category, d.reason])).toEqual([['s2', 'perde', 'NO_WINDOW'], ['s3', 'sandalye', 'QUOTA_ITEMS'], ['s4', 'sandalye', 'QUOTA_ITEMS']]);
  });
  it('AI-20a0 (review 1): curtains and doors/windows over 16 get no QUOTA_ITEMS rows (their counts are re-derived per window / opening)', () => {
    const windows = curtainWindows(room).length;
    const curtains = plan(brief([slot('perde', { count: 10 }), slot('perde', { count: 10 })]), { max: null });
    expect(curtains.dropped.every((d) => d.reason === 'ONE_CURTAIN_PER_WINDOW')).toBe(true);
    expect(curtains.dropped).toHaveLength(16 - windows);
    const doors = plan(brief([slot('kapi', { count: 10, named: true }), slot('kapi', { count: 10, named: true })]), { max: null });
    expect(doors.dropped.filter((d) => d.reason === 'QUOTA_ITEMS')).toEqual([]);
    const silent = plan(brief([slot('kapi', { count: 10 }), slot('kapi', { count: 10 })]), { max: null });
    expect(silent.dropped).toEqual([]);
  });
  it('AI-20a0: several tables are one slot with a count (two coffee-table slots merge to count 2); the item budget still trims large counts', () => {
    const p = plan(brief([slot('kanepe', { count: 2, mustHave: true }), slot('sehpa'), slot('sehpa'), slot('yemek-masasi', { count: 2 })]), { max: null });
    expect(p.slots.map((s) => [s.category, s.count])).toEqual([['kanepe', 2], ['sehpa', 2], ['yemek-masasi', 2]]);
    const trimmed = plan(brief([slot('sandalye', { count: 14, mustHave: true }), slot('yemek-masasi', { mustHave: true })]), { max: 10 });
    expect(trimmed.slots.reduce((n, s) => n + s.count, 0)).toBe(10);
    expect(trimmed.slots.find((s) => s.category === 'sandalye')!.count).toBe(9);
  });
  it('surfaces and openings do not count against the item quota', () => {
    const p = plan(brief([slot('parke', { surfaceTarget: 'FLOOR' }), slot('kapi', { named: true }), slot('kanepe', { mustHave: true })]), { max: 1 });
    expect(p.slots).toHaveLength(3);
  });
  it('AI-07 E6d: a surface slot keeps the first two wish colours; objects and colour-less surfaces carry none; merged slots unite them', () => {
    const p = plan(brief([
      slot('boya', { surfaceTarget: 'WALL', colours: ['yeşil', 'krem', 'gri'] }), slot('parke', { surfaceTarget: 'FLOOR' }), slot('kanepe', { colours: ['gri'] }),
    ]));
    expect(p.slots.find((s) => s.category === 'boya')!.wishColours).toEqual(['yeşil', 'krem']);
    expect(p.slots.find((s) => s.category === 'parke')).not.toHaveProperty('wishColours');
    expect(p.slots.find((s) => s.category === 'kanepe')).not.toHaveProperty('wishColours');
    const merged = plan(brief([
      slot('boya', { surfaceTarget: 'WALL', colours: ['yeşil'] }), slot('boya', { surfaceTarget: 'WALL', colours: ['yeşil', 'krem', 'gri'] }),
    ]));
    expect(merged.slots).toHaveLength(1);
    expect(merged.slots[0]!.wishColours).toEqual(['yeşil', 'krem']);
    const later = plan(brief([slot('boya', { surfaceTarget: 'WALL' }), slot('boya', { surfaceTarget: 'WALL', colours: ['gri'] })]));
    expect(later.slots[0]!.wishColours).toEqual(['gri']);
  });
});

describe('normaliseShare', () => {
  it('clamps, rescales to 1 and falls back for an all-zero or invalid input', () => {
    const s = normaliseShare({ floor: 2, wall: -1, furniture: 1 });
    expect(s.floor).toBeCloseTo(0.5);
    expect(s.furniture).toBeCloseTo(0.5);
    expect(s.wall).toBe(0);
    expect(Object.values(normaliseShare({ floor: 3, wall: 1, ceiling: 1, openings: 1, lighting: 1, furniture: 1, appliance: 1, textile: 1 })).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    const d = normaliseShare({});
    expect(Object.values(d).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(normaliseShare({ floor: Number.NaN }).furniture).toBeGreaterThan(0);
  });
});

describe('AI-07 E10e-b named slots', () => {
  it('named merges by OR and implies mustHave in code, whatever the model wrote', () => {
    const p = plan(brief([slot('koltuk', { named: false, priority: 2 }), slot('koltuk', { named: true, priority: 1 }), slot('sehpa', { named: true, mustHave: false })]));
    expect(p.slots.map((s) => [s.category, s.count, s.named, s.mustHave])).toEqual([['koltuk', 2, true, true], ['sehpa', 1, true, true]]);
  });
  it('review F2: named is for objects only; a surface marked named is neither named nor forced must-have', () => {
    const p = plan(brief([slot('parke', { surfaceTarget: 'FLOOR', named: true, mustHave: false }), slot('kanepe', { named: true })]));
    expect(p.slots.map((s) => [s.category, s.named, s.mustHave])).toEqual([['parke', false, false], ['kanepe', true, true]]);
  });
  it('a cached brief without the field reads named: false; mustHave stays as written', () => {
    const { named: _n, ...old } = slot('kanepe', { mustHave: true });
    const p = plan(brief([old as ReturnType<typeof slot>, slot('hali')]));
    expect(p.slots.map((s) => [s.category, s.named, s.mustHave])).toEqual([['kanepe', false, true], ['hali', false, false]]);
  });
  it('a pinned product slot is named and must-have', async () => {
    const { pinnedPick } = await import('./pinned');
    const pick = pinnedPick({ id: 'p-1', categorySlug: 'kanepe', candidate: {} as never }, 0);
    expect(pick.slot).toMatchObject({ slotId: 'p1', named: true, mustHave: true });
  });
});

describe('AI-07 E10e-w: door and window slots only when named', () => {
  it('isOpeningCategory: kapi and pencere (DOOR/WINDOW layers) only; curtains and blinds are not openings', () => {
    expect(['kapi', 'pencere'].every(isOpeningCategory)).toBe(true);
    expect(['perde', 'stor', 'kanepe', 'boya', 'parke'].some(isOpeningCategory)).toBe(false);
    expect(CATEGORY_SLUGS.filter(isOpeningCategory).sort()).toEqual(['kapi', 'pencere']);
  });
  it('an unnamed door or window is left out silently (no slot, no dropped row, no expansion) and counted', () => {
    const p = plan(brief([slot('kanepe'), slot('kapi'), slot('pencere', { mustHave: true, priority: 5 }), slot('hali')]));
    expect(p.slots.map((s) => [s.slotId, s.category])).toEqual([['s1', 'kanepe'], ['s2', 'hali']]);
    expect(p.dropped).toEqual([]);
    expect(p.omittedOpenings).toBe(2);
  });
  it('a named window is expanded per opening as before; the count stays 0', () => {
    const p = plan(brief([slot('pencere', { named: true })]));
    expect(p.slots).toEqual([expect.objectContaining({ slotId: 's1-o1', openingId: 'window-main', openingKind: 'WINDOW', named: true, mustHave: true })]);
    expect(p.omittedOpenings).toBe(0);
  });
  it('the merge ORs named first: an unnamed duplicate of a named window is kept (one slot)', () => {
    const p = plan(brief([slot('pencere'), slot('kanepe'), slot('pencere', { named: true })]));
    expect(p.slots.map((s) => s.category)).toEqual(['pencere', 'kanepe']);
    expect(p.omittedOpenings).toBe(0);
  });
  it('runs before the slot cap: an unasked window never pushes a real item out as TOO_MANY_SLOTS', () => {
    const objects = CATEGORY_SLUGS.filter((c) => !(c in SURFACE_CATEGORIES) && !isOpeningCategory(c) && c !== 'perde').slice(0, MAX_BRIEF_SLOTS);
    const p = plan(brief([slot('pencere', { priority: 5 }), ...objects.map((c) => slot(c, { priority: 1 }))]), { max: null });
    expect(p.dropped.filter((d) => d.reason === 'TOO_MANY_SLOTS')).toEqual([]);
    expect(p.slots).toHaveLength(MAX_BRIEF_SLOTS);
    expect(p.omittedOpenings).toBe(1);
  });
  it('curtains and blinds are untouched (perde keeps its NO_WINDOW check)', () => {
    const p = plan(brief([slot('perde'), slot('stor')]));
    expect(p.slots.map((s) => s.category)).toEqual(['perde', 'stor']);
    expect(p.omittedOpenings).toBe(0);
  });
  it('a cached brief without the named field reads false: its door is left out', () => {
    const { named: _named, ...legacy } = slot('kapi');
    const p = plan(brief([slot('kanepe'), legacy as ReturnType<typeof slot>]));
    expect(p.slots.map((s) => s.category)).toEqual(['kanepe']);
    expect(p.omittedOpenings).toBe(1);
  });
  it("openings 'ALL' is the pre-E10e-w plan (eval legacy matching only)", () => {
    const b = brief([slot('kanepe'), slot('kapi'), slot('pencere'), slot('hali')]);
    const p = planSlots({ brief: b, room, pinnedCategories: new Set(), maxNewItems: 20, openings: 'ALL' });
    expect(p.slots.map((s) => s.slotId)).toEqual(['s1', 's2-o1', 's3-o1', 's4']);
    expect(p.omittedOpenings).toBe(0);
  });
  it('the openings budget share goes to the layers that remain (no money reserved for an unasked door)', () => {
    const p = plan(brief([slot('kanepe', { mustHave: true }), slot('kapi')]));
    const budgets = unitBudgets(p.slots, p.share, 100_000);
    expect([...budgets.keys()]).toEqual(['s1']);
    expect(budgets.get('s1')!.slotBudget).toBeCloseTo(100_000, 6);
  });
});

describe('AI-16 D: a sofa named as "koltuk" becomes a kanepe slot', () => {
  const evalBriefs = (file: string): { id: string; text: string }[] =>
    (JSON.parse(readFileSync(join(__dirname, '../../../test/live/eval', file), 'utf8')) as { briefs: { id: string; text: string }[] }).briefs;
  const all = [...evalBriefs('hard-briefs.json'), ...evalBriefs('hardsuite-briefs.json')];
  const text = (id: string): string => all.find((b) => b.id === id)!.text;
  it.each([['h1', true], ['h4', true], ['c15', false], ['c18', false], ['c25', false], ['c30', false], ['c33', false]] as const)('eval brief %s: %s', (id, expected) => {
    expect(namesSofa(text(id))).toBe(expected);
  });
  it.each([
    ['Köşe ya da 3 kişilik koltuk istiyorum', true], ['büyük bir L koltuk', true], ["3'lü koltuk", true], ['üçlü koltuk ve berjer', true],
    ['iki kişilik koltuk', true], ['2li koltuk', true], ['KÖŞE KOLTUK', true], ['U koltuk', true], ['köşe gri koltuğu', true], ['dörtlü bir koltuk', true],
    ['kanepe, 2 koltuk', false], ['3 koltuk', false], ['köşeye bir koltuk', false], ['3 kişilik çalışma koltuğu', false], ['ikili oyuncu koltuğu', false],
    ['3+2+1 koltuk takımı', false], ['üçlü koltuk takımı', false], ['köşe koltuk olmasın', false], ['no l koltuk', false], ['6 kişilik yemek masası, koltuk', false],
    ['3 kişilik büyük rahat yumuşak koltuk', false], ['ergonomik koltuk', false], ['masaj koltuğu', false],
    // Review fix 1: only describing words may stand between the qualifier and koltuk; değil negates; koltuksuz is "without".
    ['3 kişilik gri koltuk', true], ['üçlü koltuk', true], ['köşe kadife koltuk', true], ['L açık gri koltuk', true], ['büyük bir L koltuk', true],
    ['4 kişilik masa ve koltuk', false], ['2 kişilik yatak ve koltuk', false], ['köşe lambası ve koltuk', false], ['köşe için bir koltuk', false],
    ['köşe koltuk değil, tekli koltuk', false], ['köşe koltuksuz bir salon', false], ['3 kişilik tekli koltuk', false], ['köşe berjer koltuk', false],
    ['KÖŞE KOLTUKSUZ', false], ['3 kişilik çalışma koltuğu', false],
  ] as const)('%s -> %s', (t, expected) => {
    expect(namesSofa(t)).toBe(expected);
  });

  const room = new World().room;
  const plan = (slots: ReturnType<typeof slot>[], briefText?: string, pinned: string[] = []) =>
    planSlots({ brief: brief(slots), room, pinnedCategories: new Set(pinned), maxNewItems: 15, ...(briefText !== undefined ? { briefText } : {}) });
  it('re-categorises the koltuk slot to a named, mustHave kanepe (h4 brief)', () => {
    const p = plan([slot('koltuk', { priority: 4 }), slot('berjer'), slot('tv-unitesi')], text('h4'));
    expect(p.slots.map((x) => x.category)).toEqual(['kanepe', 'berjer', 'tv-unitesi']);
    expect(p.slots[0]).toMatchObject({ slotId: 's1', category: 'kanepe', count: 1, named: true, mustHave: true, priority: 4, layer: 'FURNITURE' });
  });
  it('a count above one keeps the rest as armchairs: 1 kanepe + (count - 1) koltuk', () => {
    const p = plan([slot('koltuk', { count: 3 }), slot('sehpa')], 'L koltuk ve sehpa');
    expect(p.slots.map((x) => [x.category, x.count])).toEqual([['kanepe', 1], ['koltuk', 2], ['sehpa', 1]]);
  });
  it('never when the brief or the pins already have a sofa, the koltuk is pinned, or there is no text', () => {
    expect(plan([slot('kanepe'), slot('koltuk')], 'köşe koltuk').slots.map((x) => x.category)).toEqual(['kanepe', 'koltuk']);
    expect(plan([slot('moduler-kanepe'), slot('koltuk')], 'köşe koltuk').slots.map((x) => x.category)).toEqual(['moduler-kanepe', 'koltuk']);
    expect(plan([slot('koltuk'), slot('sehpa')], 'köşe koltuk', ['kanepe']).slots.map((x) => x.category)).toEqual(['koltuk', 'sehpa']);
    expect(plan([slot('koltuk'), slot('sehpa')], 'köşe koltuk', ['koltuk']).slots.map((x) => x.category)).toEqual(['sehpa']);
    expect(plan([slot('koltuk')]).slots.map((x) => x.category)).toEqual(['koltuk']);
    expect(plan([slot('koltuk')], 'kanepe, 2 koltuk').slots.map((x) => x.category)).toEqual(['koltuk']);
  });
});
