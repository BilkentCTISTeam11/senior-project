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
