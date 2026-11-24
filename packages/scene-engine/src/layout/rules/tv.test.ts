import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import type { ProductDims } from '../../validation';
import { evaluateSeatingLayout, seatingArchetypesWithReasons, seatingFamilyContains } from '../seatingArchetypes';
import type { LayoutInput } from '../types';
import { evaluateRules } from './evaluate';
import { createRuleCaches, type RuleContext, type RuleSpec } from './types';
import { glareWindowsOf, screenGlare, tvScreenOf, TV_CENTRE_HEIGHT, TV_RULES, TV_SCREEN_GLARE, TV_UNIT_WIDTH, type GlareWindow } from './tv';

// ---- pure geometry: TV on the z = 0 wall facing +z, viewer on the axis, 2.6 m from the screen -------------------------------------
const base = { screenCentre: [2.4, 0.2] as Vec2, wallNormal: [0, 1] as Vec2, wallDir: [1, 0] as Vec2, halfWidth: 0.45, eye: [2.4, 2.8] as Vec2 };
const win = (a: Vec2, b: Vec2): GlareWindow => ({ a, b, width: Math.hypot(b[0] - a[0], b[1] - a[1]) });

describe('screenGlare (spec 6.1)', () => {
  it('a window directly opposite the TV mirrors into the viewer: about 1', () => {
    const r = screenGlare({ ...base, windows: [win([1.4, 5.6], [3.4, 5.6])] });
    expect(r.hitFraction).toBeCloseTo(1, 9);
    expect(r.windowsSeen).toBe(1);
  });
  it('a window on a side wall gives about 0', () => {
    expect(screenGlare({ ...base, windows: [win([0, 2], [0, 4])] }).hitFraction).toBe(0);
    expect(screenGlare({ ...base, windows: [win([4.8, 2], [4.8, 4])] }).hitFraction).toBe(0);
  });
  it('a window on the TV wall is excluded (its samples are on the screen plane)', () => {
    const r = screenGlare({ ...base, windows: [win([1.4, 0], [3.4, 0])] });
    expect(r).toEqual({ hitFraction: 0, windowsSeen: 0 });
  });
  it('a wide window behind the viewer, mostly off-axis, is a partial hit (1 of 5 samples inside the reflection cone)', () => {
    // samples at x = 3.4, 4.2, 5.0, 5.8, 6.6 on z = 5.6; lateral reach of the mirror ray = 0.325 * (x - 2.4) <= 0.55 -> x <= 4.09
    const r = screenGlare({ ...base, windows: [win([3.0, 5.6], [7.0, 5.6])] });
    expect(r.hitFraction).toBeCloseTo(0.2, 9);
  });
  it('weights windows by width and ignores a viewer behind the screen plane', () => {
    const r = screenGlare({ ...base, windows: [win([1.4, 5.6], [3.4, 5.6]), win([0, 2], [0, 4])] });
    expect(r.hitFraction).toBeCloseTo(2 / 4, 9);
    expect(r.windowsSeen).toBe(2);
    expect(screenGlare({ ...base, eye: [2.4, -1], windows: [win([1.4, 5.6], [3.4, 5.6])] }).hitFraction).toBe(0);
  });
  it('no windows: 0 and none seen', () => {
    expect(screenGlare({ ...base, windows: [] })).toEqual({ hitFraction: 0, windowsSeen: 0 });
  });
});

// ---- rule specs on a final layout ------------------------------------------------------------------------------------------------
const POLY: Vec2[] = [[0, 0], [4.8, 0], [4.8, 5.6], [0, 5.6]];
const dims = (productId: string, categorySlug: string, width: number, depth: number, height: number) => ({ productId, categorySlug, width, depth, height });
const PRODUCTS = new Map<string, ProductDims>([
  ['unit', dims('unit', 'tv-unitesi', 1.4, 0.42, 0.31)], ['tv', dims('tv', 'televizyon', 0.906, 0.298, 0.554)],
  ['sofa', dims('sofa', 'kanepe', 1.987, 0.956, 0.847)],
] as unknown as [string, ProductDims][]);
const item = (id: string, productId: string, x: number, z: number, rotationY: number, over: Partial<PlacedItem> = {}) =>
  ({ id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'AI', ...over }) as unknown as PlacedItem;
const WINDOW_OPPOSITE = { id: 'w', type: 'WINDOW', width: 2, height: 1.3, offset: 1.4, wallIndex: 2, sillHeight: 0.9, swing: 'NONE' };
function ctxOf(items: PlacedItem[], openings: unknown[] = [WINDOW_OPPOSITE], products = PRODUCTS): RuleContext {
  return { input: { room: { floorPolygon: POLY, openings }, products } as unknown as LayoutInput, items, caches: createRuleCaches() };
}
const onUnit = [item('unit', 'unit', 2.4, 0.21, 0), item('tv', 'tv', 2.4, 0.21, 0, { parentItemId: 'unit', anchor: 'SURFACE' } as Partial<PlacedItem>), item('sofa', 'sofa', 2.4, 3.2, Math.PI)];
const modes = { 'tv.screenGlare': 'active', 'tv.centreHeight': 'shadow', 'tv.unitWidth': 'shadow' } as const;

describe('C6: screenGlare explain advises a blind or curtain from 20 %', () => {
  const EN_ADVICE = 'A blind or curtain on the window is advised.', TR_ADVICE = 'Pencereye stor veya perde önerilir.';
  const metrics = (hitFraction: number) => ({ hitFraction, windowsSeen: 1 });
  it.each([[0, false], [0.19, false], [0.19999999999999998, true], [0.2, true], [0.54, true]] as const)('hitFraction %s: advice %s in both locales', (f, advised) => {
    const en = TV_SCREEN_GLARE.explain!(metrics(f), 'en'), tr = TV_SCREEN_GLARE.explain!(metrics(f), 'tr');
    expect(en.includes(EN_ADVICE)).toBe(advised);
    expect(tr.includes(TR_ADVICE)).toBe(advised);
    if (advised) { expect(en.endsWith(EN_ADVICE)).toBe(true); expect(tr.endsWith(TR_ADVICE)).toBe(true); }
  });
  it('the percentage in the text is unchanged and evaluateRules threads the locale (default en)', () => {
    expect(TV_SCREEN_GLARE.explain!(metrics(0.54), 'en')).toBe('Window light reflects off the screen toward the main seat for 54% of the window width. ' + EN_ADVICE);
    const ctx = ctxOf(onUnit);
    expect(evaluateRules(ctx, modes, [TV_SCREEN_GLARE])[0]!.explain).toMatch(/^Window light reflects.*advised\.$/);
    expect(evaluateRules(ctxOf(onUnit), modes, [TV_SCREEN_GLARE], 'tr')[0]!.explain).toMatch(/Pencereye stor veya perde önerilir\.$/);
  });
});

describe('TV rules', () => {
  it('the three specs have the documented ids, default modes and fit the registry type', () => {
    const list: readonly RuleSpec[] = TV_RULES;
    expect(list.map((r) => [r.id, r.defaultMode])).toEqual([['tv.screenGlare', 'active'], ['tv.centreHeight', 'shadow'], ['tv.unitWidth', 'shadow']]);
  });
  it('adapter: screen from the TV, wall from the room, windows without the TV wall', () => {
    const ctx = ctxOf(onUnit, [WINDOW_OPPOSITE, { ...WINDOW_OPPOSITE, id: 'w0', wallIndex: 0, offset: 0.5 }]);
    const screen = tvScreenOf(ctx)!;
    expect(screen.normal[0]).toBeCloseTo(0, 9); expect(screen.normal[1]).toBeCloseTo(1, 9);
    expect(screen.wallIndex).toBe(0);
    expect(screen.halfWidth).toBeCloseTo(0.453, 9);
    expect(glareWindowsOf(ctx, screen)).toHaveLength(1);
  });
  it('with two TVs the lowest id is the screen, whatever the scene order', () => {
    const second = item('a-tv', 'tv', 4.0, 0.21, 0);
    const forward = tvScreenOf(ctxOf([...onUnit, second]))!, reversed = tvScreenOf(ctxOf([second, ...[...onUnit].reverse()]))!;
    expect(reversed).toEqual(forward);
    expect(forward.centre[0]).toBeCloseTo(4.0, 9);
  });
  it('TV on a unit, window opposite: glare penalty near 2.5, centre height penalty, unit width passes', () => {
    const out = evaluateRules(ctxOf(onUnit), modes, TV_RULES);
    const by = Object.fromEntries(out.map((r) => [r.id, r]));
    expect(by['tv.screenGlare']).toMatchObject({ status: 'penalty', mode: 'active' });
    expect(by['tv.screenGlare']!.cost).toBeCloseTo(2.5, 9);
    expect(by['tv.screenGlare']!.metrics).toMatchObject({ windowsSeen: 1 });
    expect(by['tv.centreHeight']!.status).toBe('penalty');
    expect(by['tv.centreHeight']!.metrics.centreM).toBeCloseTo(0.31 + 0.277, 9);
    expect(by['tv.centreHeight']!.cost).toBeCloseTo((1.0 - 0.587) * 5, 9);
    expect(by['tv.unitWidth']).toMatchObject({ status: 'pass', cost: 0 });
  });
  it('no window: glare passes; a window on a side wall passes too', () => {
    expect(evaluateRules(ctxOf(onUnit, []), modes, [TV_SCREEN_GLARE])[0]).toMatchObject({ status: 'pass', cost: 0 });
    const side = { ...WINDOW_OPPOSITE, wallIndex: 3, offset: 1.5 };
    expect(evaluateRules(ctxOf(onUnit, [side]), modes, [TV_SCREEN_GLARE])[0]).toMatchObject({ status: 'pass', cost: 0 });
  });
  it('centre height is in band when unit + half the TV lands at 1.0-1.2; out of band costs 5 per metre', () => {
    const tall = new Map(PRODUCTS); tall.set('unit', dims('unit', 'tv-unitesi', 1.4, 0.42, 0.8) as unknown as ProductDims);
    expect(evaluateRules(ctxOf(onUnit, [], tall), modes, [TV_CENTRE_HEIGHT])[0]).toMatchObject({ status: 'pass', cost: 0 }); // 0.8 + 0.277 = 1.077
    tall.set('unit', dims('unit', 'tv-unitesi', 1.4, 0.42, 1.2) as unknown as ProductDims);
    const r = evaluateRules(ctxOf(onUnit, [], tall), modes, [TV_CENTRE_HEIGHT])[0]!; // 1.477: 0.277 above the band
    expect(r.cost).toBeCloseTo(0.277 * 5, 9);
  });
  it('a wall TV (no parent unit): centreHeight and unitWidth are n/a, glare still runs', () => {
    const wallTv = [item('tv', 'tv', 2.4, 0.05, 0, { anchor: 'WALL' } as Partial<PlacedItem>), item('sofa', 'sofa', 2.4, 3.2, Math.PI)];
    const out = evaluateRules(ctxOf(wallTv), modes, TV_RULES);
    expect(out.map((r) => [r.id, r.status])).toEqual([['tv.screenGlare', 'penalty'], ['tv.centreHeight', 'n/a'], ['tv.unitWidth', 'n/a']]);
  });
  it('no TV at all: the rules are skipped on the `tv` need', () => {
    const out = evaluateRules(ctxOf([item('sofa', 'sofa', 2.4, 3.2, Math.PI)]), modes, TV_RULES);
    expect(out.every((r) => r.status === 'skipped' && r.missing?.[0] === 'tv')).toBe(true);
  });
  it('unit width: wider TV 3, ratio outside 1.3-1.8 or under TV + 0.2 m costs 1, inside 0', () => {
    const cost = (unitW: number, tvW: number) => {
      const p = new Map(PRODUCTS);
      p.set('unit', dims('unit', 'tv-unitesi', unitW, 0.42, 0.31) as unknown as ProductDims);
      p.set('tv', dims('tv', 'televizyon', tvW, 0.298, 0.554) as unknown as ProductDims);
      return evaluateRules(ctxOf(onUnit, [], p), modes, [TV_UNIT_WIDTH])[0]!.cost;
    };
    expect(cost(0.8, 1.0)).toBe(3);
    expect(cost(1.4, 0.9)).toBe(0);
    expect(cost(1.0, 0.9)).toBe(1);   // ratio 1.11 and slack 0.1
    expect(cost(2.2, 1.0)).toBe(1);   // ratio 2.2
    expect(cost(1.2, 1.0)).toBe(1);   // ratio 1.2 (slack 0.2 is fine, ratio is not)
  });
  it('a throwing adapter (no room polygon) is an error result, not an exception', () => {
    const bad = { input: { products: PRODUCTS, room: {} }, items: onUnit, caches: createRuleCaches() } as unknown as RuleContext;
    expect(evaluateRules(bad, modes, [TV_SCREEN_GLARE])[0]!.status).toBe('error');
  });
});

// ---- the seating generator term ------------------------------------------------------------------------------------------------------
const fixture = JSON.parse(readFileSync(join(__dirname, '../__fixtures__/ai-rearrange-living.json'), 'utf8'));
function seatingInput(windows: 'opposite' | 'side' | 'none' = 'opposite'): LayoutInput {
  const scene = SceneDocumentSchema.parse(fixture.scene);
  const room = RoomDocumentSchema.parse(fixture.room);
  const door = room.openings.find((o) => o.type === 'DOOR')!;
  const window = room.openings.find((o) => o.type === 'WINDOW')!;
  const openings = windows === 'none' ? [door] : windows === 'side' ? [door, window] : [door, { ...window, wallIndex: 2, offset: 1.4 }];
  return {
    room: { ...room, openings }, scene,
    products: new Map((fixture.products as ProductDims[]).map((d) => [d.productId, d])), fixtures: new Map(),
    requests: scene.items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.anchor })),
    relations: { items: scene.items.map((i) => ({ item: i.id, ...(i.parentItemId ? { onSurface: i.parentItemId } : {}) })) },
    allowMoveManual: true,
  };
}

describe('seating generator: designRules.screenGlare', () => {
  it('absent vs { screenGlare: false }: scores, costs, items and order are bit-identical, and no tvGlare key exists', () => {
    for (const w of ['opposite', 'side', 'none'] as const) {
      const input = seatingInput(w);
      const plain = seatingArchetypesWithReasons(input, { limit: 24 });
      const off = seatingArchetypesWithReasons(input, { limit: 24, designRules: { screenGlare: false } });
      expect(plain.candidates.length).toBeGreaterThan(3);
      expect(JSON.stringify(off)).toBe(JSON.stringify(plain));
      for (const c of plain.candidates) expect('tvGlare' in c.costs).toBe(false);
    }
  });
  it('with the option, every candidate reports tvGlare and the chosen one is no worse than the worst; the term is the only cost change', () => {
    const input = seatingInput('opposite');
    const opts = { limit: 24, designRules: { screenGlare: true } };
    const plain = seatingArchetypesWithReasons(input, { limit: 24 }).candidates;
    const on = seatingArchetypesWithReasons(input, opts).candidates;
    expect(on.length).toBeGreaterThan(3);
    for (const c of on) {
      expect(c.costs.tvGlare).toBeGreaterThanOrEqual(0);
      expect(c.costs.tvGlare).toBeLessThanOrEqual(2.5 + 1e-9);
      const sum = Object.values(c.costs).reduce((a, b) => a + b, 0);
      expect(c.score).toBeCloseTo(sum, 9);
    }
    const worst = Math.max(...on.map((c) => c.costs.tvGlare!));
    expect(on[0]!.costs.tvGlare!).toBeLessThanOrEqual(worst + 1e-9);
    // the window is right opposite the TV and the group is centred on it: glare is reported, and non-trivial for the plain winner
    expect(worst).toBeGreaterThan(0);
    const plainWinnerGlare = evaluateSeatingLayout(input, plain[0]!.items, opts, on)!.costs.tvGlare!;
    expect(on[0]!.costs.tvGlare!).toBeLessThanOrEqual(plainWinnerGlare + 1e-9);
  });
  it('a side-wall window or no window: tvGlare is 0 for every candidate', () => {
    for (const w of ['side', 'none'] as const) {
      const on = seatingArchetypesWithReasons(seatingInput(w), { designRules: { screenGlare: true } }).candidates;
      expect(on.every((c) => c.costs.tvGlare === 0)).toBe(true);
    }
  });
  it('gate parity: evaluateSeatingLayout with the option reproduces the candidate\'s tvGlare and score; the family contains the winner', () => {
    const input = seatingInput('opposite');
    const opts = { designRules: { screenGlare: true } };
    const on = seatingArchetypesWithReasons(input, opts).candidates;
    const ev = evaluateSeatingLayout(input, on[0]!.items, opts, on)!;
    expect(ev.costs.tvGlare).toBeCloseTo(on[0]!.costs.tvGlare!, 9);
    expect(ev.score).toBeCloseTo(on[0]!.score, 6);
    expect(ev.rank).toBe(1);
    expect(seatingFamilyContains(input, on[0]!.items, opts)).toBe(true);
    // without the option the same layout has no tvGlare term, so a gate that skipped the option would compare unlike with like
    expect('tvGlare' in evaluateSeatingLayout(input, on[0]!.items, {}, on)!.costs).toBe(false);
  });
  it('the rule adapter on the winner agrees with the generator term (same geometry up to the TV set-back)', () => {
    const input = seatingInput('opposite');
    const on = seatingArchetypesWithReasons(input, { designRules: { screenGlare: true } }).candidates[0]!;
    const items = [...input.scene.items.filter((i) => !input.requests.some((r) => r.itemId === i.id)), ...on.items];
    const [r] = evaluateRules({ input, items, caches: createRuleCaches() }, { 'tv.screenGlare': 'active' }, [TV_SCREEN_GLARE]);
    expect(Math.abs(r!.cost - on.costs.tvGlare!)).toBeLessThanOrEqual(0.5);
  });
});

// ---- AI-31 T6: glare may move the TV wall ---------------------------------------------------------------------------------------------
/** Living 4.8 x 5.6, TV unit on wall 0 (z = 0), a 4 m window on the opposite wall 2 ('opposite'), or on the east side wall 1 ('side'). */
function glareRoom(windows: 'opposite' | 'side'): LayoutInput {
  const input = seatingInput('side');
  const door = input.room.openings.find((o) => o.type === 'DOOR')!;
  const window = input.room.openings.find((o) => o.type === 'WINDOW')!;
  const placed = windows === 'opposite' ? { ...window, wallIndex: 2, offset: 0.4, width: 4 } : { ...window, wallIndex: 1, offset: 0.8, width: 4 };
  return { ...input, room: { ...input.room, openings: [door, placed] } };
}

describe('seating generator: T6 glare may move the TV wall', () => {
  const on = { designRules: { screenGlare: true } };
  /** Gate parity ignores `rugRule`: an existing layout's rug is judged with the stricter, documented gate signal (scoreGroup `existing`). */
  const comparable = (costs: Record<string, number>) => Object.entries(costs).filter(([k]) => k !== 'rugRule').reduce((a, [, v]) => a + v, 0);
  it('(a) option absent vs false is byte-identical and keeps the TV on its wall', () => {
    for (const input of [glareRoom('opposite'), glareRoom('side')]) {
      const plain = seatingArchetypesWithReasons(input);
      expect(JSON.stringify(seatingArchetypesWithReasons(input, { designRules: { screenGlare: false } }))).toBe(JSON.stringify(plain));
      expect(plain.candidates.every((c) => c.wallIndex === 0 && !c.moved && !('tvWallChange' in c.costs) && !('tvWallMoved' in (c.metrics ?? {})))).toBe(true);
    }
  });
  it('(b) window opposite the TV wall, free side walls: the winner moves the TV to a side wall, glare ~0, the trace marks it', () => {
    const input = glareRoom('opposite');
    const plain = seatingArchetypesWithReasons(input).candidates[0]!;
    expect(plain.wallIndex).toBe(0);
    expect(evaluateSeatingLayout(input, plain.items, on)!.metrics.tvGlareFraction!).toBeGreaterThanOrEqual(0.4 - 1e-9);
    const r = seatingArchetypesWithReasons(input, on);
    const win = r.candidates[0]!;
    expect(win.moved).toBe(true);
    expect([1, 3]).toContain(win.wallIndex);
    expect(win.metrics!.tvWallMoved).toBe(1);
    expect(win.costs.tvWallChange).toBe(1.5);
    expect(win.costs.tvGlare!).toBeLessThan(0.1);
    expect(win.metrics!.tvGlareFraction!).toBeLessThan(0.05);
    expect(r.reasons).toContain('TV_WALL_MOVED');
    expect(Object.values(win.costs).reduce((a, b) => a + b, 0)).toBeCloseTo(win.score, 9);
    // the TV unit itself stands on that side wall, facing into the room
    const unit = win.items.find((i) => i.id === 'tvstand')!;
    expect(win.wallIndex === 1 ? unit.position.x > 4.4 : unit.position.x < 0.4).toBe(true);
    // ranking is by total cost: every moved candidate pays the wall change, every kept one does not, and the list is sorted
    expect(r.candidates.every((c) => (c.moved ? c.costs.tvWallChange === 1.5 && c.metrics!.tvWallMoved === 1 : !('tvWallChange' in c.costs)))).toBe(true);
    expect(r.candidates.every((c, i) => i === 0 || r.candidates[i - 1]!.score <= c.score + 1e-9)).toBe(true);
    // the win is real: it beats the best candidate that keeps the wall
    const kept = r.candidates.find((c) => !c.moved);
    if (kept) expect(win.score).toBeLessThan(kept.score);
  });
  it('(c) window on a side wall: the TV stays, the other walls are not even generated', () => {
    const input = glareRoom('side');
    const r = seatingArchetypesWithReasons(input, on);
    expect(r.candidates.length).toBeGreaterThan(3);
    expect(r.candidates.every((c) => c.wallIndex === 0 && !c.moved && !('tvWallChange' in c.costs) && c.metrics!.tvWallMoved === undefined)).toBe(true);
    expect(r.candidates[0]!.metrics!.tvGlareFraction!).toBeLessThan(0.4);
    expect(r.reasons).not.toContain('TV_WALL_MOVED');
    // same enumeration as a run whose glare is low everywhere: proposals equal the plain count (no second pass)
    expect(r.proposals).toBe(seatingArchetypesWithReasons(input).proposals);
  });
  it('(d) a fixed or saved-and-not-requested TV unit stays on its wall even with glare', () => {
    const fixed = glareRoom('opposite');
    fixed.requests = fixed.requests.filter((r) => r.itemId !== 'tvstand' && r.itemId !== 'tv');
    const saved = glareRoom('opposite');
    saved.allowMoveManual = false;
    for (const i of saved.scene.items) if (i.id === 'tvstand' || i.id === 'tv') i.origin = 'MANUAL';
    saved.requests = saved.requests.filter((r) => r.itemId !== 'tvstand' && r.itemId !== 'tv');
    for (const input of [fixed, saved]) {
      const r = seatingArchetypesWithReasons(input, on);
      expect(r.candidates.length).toBeGreaterThan(0);
      expect(r.candidates.every((c) => c.wallIndex === 0 && !c.moved && !('tvWallChange' in c.costs))).toBe(true);
      expect(r.candidates[0]!.metrics!.tvGlareFraction!).toBeGreaterThanOrEqual(0.4 - 1e-9);
      expect(r.reasons).not.toContain('TV_WALL_MOVED');
    }
  });
  it('(e) gate parity: evaluateSeatingLayout reproduces each candidate\'s score and wall-change term; the family contains moved winners', () => {
    const input = glareRoom('opposite');
    const list = seatingArchetypesWithReasons(input, on).candidates;
    expect(list[0]!.moved).toBe(true);
    for (const c of list.slice(0, 8)) {
      const ev = evaluateSeatingLayout(input, c.items, on, list)!;
      expect(ev.valid).toBe(true);
      expect(comparable(ev.costs)).toBeCloseTo(comparable(c.costs), 6);
      expect(ev.costs.tvWallChange).toBe(c.costs.tvWallChange);
      expect(ev.metrics.tvWallMoved).toBe(c.metrics!.tvWallMoved);
      expect(seatingFamilyContains(input, c.items, on)).toBe(true);
    }
    // a moved candidate whose rug passes the gate signal reproduces its score exactly, and ranks where the list puts it
    const pairs = list.filter((c) => c.moved).map((c) => ({ c, ev: evaluateSeatingLayout(input, c.items, on, list)! })).filter((p) => p.ev.costs.rugRule === 0);
    expect(pairs.length).toBeGreaterThan(0);
    for (const { c, ev } of pairs) {
      expect(ev.score).toBeCloseTo(c.score, 6);
      expect(ev.rank).toBe(list.filter((o) => o.score < c.score - 1e-9).length + 1);
    }
    const w = list[0]!;
    // a kept-wall candidate pays no wall change; without the option the term does not exist
    const kept = list.find((c) => !c.moved);
    if (kept) expect('tvWallChange' in evaluateSeatingLayout(input, kept.items, on, list)!.costs).toBe(false);
    expect('tvWallChange' in evaluateSeatingLayout(input, w.items, {}, list)!.costs).toBe(false);
  });
  it('glare below the threshold costs nothing extra: no moved candidate and the same proposal count as without the option', () => {
    for (const w of ['none', 'side'] as const) {
      const input = seatingInput(w);
      const r = seatingArchetypesWithReasons(input, on);
      expect(r.candidates.every((c) => !c.moved)).toBe(true);
      expect(r.proposals).toBe(seatingArchetypesWithReasons(input).proposals);
    }
  });
});
