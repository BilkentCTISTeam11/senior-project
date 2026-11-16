import { describe, expect, it } from 'vitest';
import type { CapturedEdit, CapturedObject, KitchenRun, PlacedItem, RoomDocument, Vec2 } from '@keyif/scene-schema';
import { rectRoom, rng, roomOf } from '../runs/runs.testkit';
import { wallsOf } from '../polygon';
import { kitchenFromScan } from './index';
import type { KitchenFromScanInput } from './types';
import { expectCleanKitchen } from './expectClean.testkit';
import { boxOnWall, lineCatalog } from './kitchenFromScan.testkit';

const catalog = lineCatalog();
const run = (room: RoomDocument, boxes: CapturedObject[], extra: Partial<KitchenFromScanInput> = {}) => {
  const input: KitchenFromScanInput = { room, boxes, catalog, ...extra };
  return { input, result: kitchenFromScan(input) };
};
const cab = (room: RoomDocument, wall: number, id: string, along: number, width = 0.6, extra: Partial<Parameters<typeof boxOnWall>[2]> = {}) =>
  boxOnWall(room, wall, { id, category: 'kitchen.base_cabinet', along, width, depth: 0.6, height: 0.86, ...extra });
const wallCab = (room: RoomDocument, wall: number, id: string, along: number, width = 1.2) =>
  boxOnWall(room, wall, { id, category: 'kitchen.wall_cabinet', along, width, depth: 0.35, height: 0.72, y: 1.45 });
const itemsOf = (r: ReturnType<typeof run>['result'], runId: string) => r.items.filter((i) => i.runId === runId);
const reasonsOf = (r: ReturnType<typeof run>['result'], id: string) => r.report.boxes.find((b) => b.objectId === id)!;
const offsetFrom = (i: PlacedItem) => i.runOffset!;

describe('straight kitchen', () => {
  const room = rectRoom(6, 5);
  const boxes = [
    ...[0, 0.6, 1.2].map((a, i) => cab(room, 0, `c${i}`, a)),
    boxOnWall(room, 0, { id: 'oven', category: 'appliances.oven', along: 1.8, width: 0.6, depth: 0.6, height: 0.85 }),
    ...[2.4, 3.0, 3.6].map((a, i) => cab(room, 0, `c${i + 3}`, a)),
    boxOnWall(room, 0, { id: 'hood', category: 'appliances.range_hood', along: 0.9, width: 0.9, depth: 0.45, height: 0.7, y: 1.6 }),
    wallCab(room, 0, 'w0', 0),
    wallCab(room, 0, 'w1', 1.2),
  ];
  const { input, result } = run(room, boxes);

  it('is one BASE run without gaps, as long as the scan, and one WALL run that leaves only the hood span free', () => {
    expectCleanKitchen(room, input, result);
    expect(result.kitchenRuns.map((r) => [r.id, r.kind])).toEqual([['kit-w0-base', 'BASE'], ['kit-w0-wall', 'WALL']]);
    const gaps = result.validation.warnings.filter((w) => w.code === 'RUN_GAP');
    expect(gaps.map((w) => w.details?.runId)).toEqual(['kit-w0-wall']);
    const base = itemsOf(result, 'kit-w0-base');
    const length = Math.max(...base.map((i) => i.runOffset! + i.config!.width)) - Math.min(...base.map(offsetFrom));
    expect(Math.abs(length - 4.2)).toBeLessThanOrEqual(0.05);
    const wall = itemsOf(result, 'kit-w0-wall');
    expect(wall.every((i) => i.config!.height === 0.72)).toBe(true);
    // The wall cabinets (scanned 0..2.4 m) stop at the hood (0.9..1.8 m) and resume behind it.
    const wallRun = result.kitchenRuns.find((r) => r.id === 'kit-w0-wall')!;
    expect(wallRun.inset).toBe(0);
    const spans = wall.map((i) => [i.runOffset!, i.runOffset! + i.config!.width]);
    for (const [a, b] of spans) expect(b <= 0.9 + 1e-6 || a >= 1.8 - 1e-6).toBe(true);
    expect(spans.some(([, b]) => b > 0.8)).toBe(true);
    expect(spans.some(([a]) => a < 1.9 && a >= 1.8 - 1e-6)).toBe(true);
    expect(reasonsOf(result, 'w0').reasons).toContain('HOOD_GAP');
  });

  it('puts the oven in firin-alti and the drawers under the hood centre', () => {
    const base = itemsOf(result, 'kit-w0-base');
    expect(base.map((i) => i.productId.replace('tpl-', ''))).toEqual([
      'alt-dolap', 'alt-dolap', 'cekmeceli-alt', 'firin-alti', 'alt-dolap', 'alt-dolap', 'alt-dolap',
    ]);
    expect(reasonsOf(result, 'oven')).toMatchObject({ status: 'partial', hidden: false });
    expect(reasonsOf(result, 'hood')).toMatchObject({ status: 'unmatched', reasons: ['NO_TEMPLATE'] });
  });

  it('survives RoomPlan-like noise of +-3 cm', () => {
    const r = rng(7);
    const noisy = boxes.map((b) => ({
      ...b,
      width: b.width + (r() - 0.5) * 0.06,
      position: { ...b.position, x: b.position.x + (r() - 0.5) * 0.06, z: b.position.z + (r() - 0.5) * 0.03 },
    }));
    const n = run(room, noisy);
    expectCleanKitchen(room, n.input, n.result);
    expect(n.result.kitchenRuns).toHaveLength(2);
  });

  it('noise at the unlinked fixed end never leaves a RUN_GAP (the first module snaps to the end)', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      const noisy = boxes.map((b) => ({ ...b, position: { ...b.position, x: b.position.x + 0.004 + r() * 0.012 } }));
      const n = run(room, noisy);
      expectCleanKitchen(room, n.input, n.result);
      expect(n.result.validation.warnings.filter((w) => w.code === 'RUN_GAP' && w.details?.t0 === 0)).toEqual([]);
      const first = itemsOf(n.result, 'kit-w0-base').sort((a, b) => a.runOffset! - b.runOffset!)[0]!;
      expect(first.runOffset).toBe(0);
    }
  });
});

describe('corners', () => {
  const room = rectRoom(6, 5);
  // Wall 3 runs from (0,5) to (0,0); vertex 0 is its end and the start of wall 0.
  const west = (offset: number, count = 3, id = 'p') =>
    Array.from({ length: count }, (_, i) => cab(room, 3, `${id}${i}`, 5 - offset - 0.6 * (i + 1)));
  const south = (count = 4, first = 0.6, id = 'q') => Array.from({ length: count }, (_, i) => cab(room, 0, `${id}${i}`, i === 0 ? 0 : first + 0.6 * (i - 1)));

  it('L: two BASE runs link reciprocally at a plain butt joint', () => {
    const { input, result } = run(room, [...south(4, 0.6), ...west(0.6)]);
    expectCleanKitchen(room, input, result);
    const byId = new Map(result.kitchenRuns.map((r) => [r.id, r]));
    expect(byId.get('kit-w0-base')!.corners).toEqual({ start: 'kit-w3-base' });
    expect(byId.get('kit-w3-base')!.corners).toEqual({ end: 'kit-w0-base' });
    expect(byId.get('kit-w0-base')).toMatchObject({ fixedEnd: 'START', inset: 0 });
    expect(byId.get('kit-w3-base')).toMatchObject({ fixedEnd: 'END', inset: 0 });
    expect(result.items.some((i) => i.productId === 'tpl-l-kose-alt')).toBe(false);
  });

  it('L with a 0.9 m corner box: BASE_CORNER_L on the run that starts at the vertex', () => {
    const boxes = [
      cab(room, 0, 'q0', 0, 0.9), cab(room, 0, 'q1', 0.9), cab(room, 0, 'q2', 1.5),
      ...Array.from({ length: 3 }, (_, i) => cab(room, 3, `p${i}`, 5 - 0.9 - 0.6 * (i + 1))),
    ];
    const { input, result } = run(room, boxes);
    expectCleanKitchen(room, input, result);
    const q = itemsOf(result, 'kit-w0-base');
    expect(q[0]!.productId).toBe('tpl-l-kose-alt');
    expect(q[0]!.config).toMatchObject({ width: 0.9, depth: 0.9 });
    expect(result.kitchenRuns.find((r) => r.id === 'kit-w0-base')!.corners).toEqual({ start: 'kit-w3-base' });
  });

  it('a joiner box that starts inside the owner depth is pushed back, not rejected (CORNER_TRIMMED)', () => {
    const { input, result } = run(room, [...south(4, 0.6), ...west(0.3)]);
    expectCleanKitchen(room, input, result);
    const p = result.kitchenRuns.find((r) => r.id === 'kit-w3-base')!;
    const first = itemsOf(result, 'kit-w3-base').sort((a, b) => a.runOffset! - b.runOffset!)[0]!;
    expect(p.inset + first.runOffset!).toBeGreaterThanOrEqual(0.6 - 1e-6);
    expect(reasonsOf(result, 'p0').reasons).toContain('CORNER_TRIMMED');
    expect(reasonsOf(result, 'p0').errCm.position).toBeGreaterThan(2);
  });

  it('U: three BASE runs give two links and no corner collision', () => {
    const boxes = [
      ...Array.from({ length: 4 }, (_, i) => cab(room, 3, `a${i}`, 5 - 0.6 * (i + 1))),
      ...Array.from({ length: 8 }, (_, i) => cab(room, 0, `b${i}`, 0.6 + 0.6 * i)),
      ...Array.from({ length: 4 }, (_, i) => cab(room, 1, `c${i}`, 0.6 * i)),
    ];
    const { input, result } = run(room, boxes);
    expectCleanKitchen(room, input, result);
    const mid = result.kitchenRuns.find((r) => r.id === 'kit-w0-base')!;
    expect(mid.corners).toEqual({ start: 'kit-w3-base', end: 'kit-w1-base' });
    expect(result.validation.warnings.filter((w) => w.code === 'CORNER_COLLISION')).toEqual([]);
    expect(result.kitchenRuns).toHaveLength(3);
  });
});

describe('negatives and edge cases', () => {
  const room = rectRoom(6, 5);
  const base = [0, 0.6, 1.2, 1.8].map((a, i) => cab(room, 0, `c${i}`, a));

  it('keeps off-wall, yawed, island, tall-ambiguous and shallow boxes out with a reason', () => {
    const odd = [
      cab(room, 0, 'off', 3.0, 0.6, { gap: 0.3 }),
      cab(room, 0, 'yaw', 3.6, 0.6, { yaw: Math.PI / 2 }),
      boxOnWall(room, 0, { id: 'isl', category: 'kitchen.island', along: 2.4, width: 0.6, depth: 0.6, height: 0.86 }),
      cab(room, 0, 'tallish', 4.2, 0.6, { height: 1.6 }),
      boxOnWall(room, 0, { id: 'thin', category: 'kitchen.base_cabinet', along: 4.8, width: 0.6, depth: 0.1, height: 0.86 }),
    ];
    const { input, result } = run(room, [...base, ...odd]);
    expectCleanKitchen(room, input, result);
    expect(reasonsOf(result, 'off')).toMatchObject({ status: 'unmatched', reasons: ['NOT_WALL_ATTACHED'] });
    expect(reasonsOf(result, 'yaw')).toMatchObject({ status: 'unmatched', reasons: ['YAW_MISMATCH'] });
    expect(reasonsOf(result, 'isl')).toMatchObject({ status: 'unmatched', reasons: ['ISLAND_NOT_IN_V1'] });
    expect(reasonsOf(result, 'tallish')).toMatchObject({ status: 'unmatched', reasons: ['BAND_AMBIGUOUS'] });
    expect(reasonsOf(result, 'thin')).toMatchObject({ status: 'unmatched' });
    expect(reasonsOf(result, 'thin').reasons).toContain('TOO_SHALLOW');
    for (const id of ['off', 'yaw', 'isl', 'tallish', 'thin']) expect(result.capturedEdits.find((e) => e.capturedId === id)).toBeUndefined();
  });

  describe('range hood gap in the wall band', () => {
    const r = rectRoom(6, 5);
    const base = [0, 0.6, 1.2, 1.8, 2.4].map((a, i) => cab(r, 0, `b${i}`, a));
    const hood = (id: string, along: number, width = 0.9) =>
      boxOnWall(r, 0, { id, category: 'appliances.range_hood', along, width, depth: 0.45, height: 0.7, y: 1.6 });
    const wallSpans = (res: ReturnType<typeof run>['result']) =>
      itemsOf(res, 'kit-w0-wall').map((i) => [i.runOffset!, i.runOffset! + i.config!.width] as const);
    const free = (spans: readonly (readonly [number, number])[], a: number, b: number) => spans.every(([x, y]) => y <= a + 1e-6 || x >= b - 1e-6);

    it('splits a wall cabinet box around the hood, with a small clearance, and has no hood template', () => {
      const { input: inp, result: res } = run(r, [...base, hood('h1', 1.0), wallCab(r, 0, 'w0', 0, 3.0)]);
      expectCleanKitchen(r, inp, res);
      const spans = wallSpans(res);
      expect(free(spans, 0.97, 1.93)).toBe(true);
      // Both sides keep cabinets, up to the clearance (3 cm) of the hood.
      expect(Math.max(...spans.filter(([, y]) => y <= 1).map(([, y]) => y))).toBeGreaterThan(0.9);
      expect(Math.min(...spans.filter(([x]) => x >= 1.9).map(([x]) => x))).toBeLessThan(2.0);
      expect(Math.max(...spans.map(([, y]) => y))).toBeGreaterThan(2.7);
      expect(res.items.every((i) => !i.productId.includes('hood'))).toBe(true);
      expect(reasonsOf(res, 'h1')).toMatchObject({ status: 'unmatched', reasons: ['NO_TEMPLATE'], moduleIds: [] });
    });

    it('treats two overlapping hood boxes as one hood: one gap, the one over the oven wins, the other is a reported duplicate', () => {
      const oven = boxOnWall(r, 0, { id: 'oven', category: 'appliances.oven', along: 1.2, width: 0.6, depth: 0.6, height: 0.85 });
      const boxes = [...[0, 0.6, 1.8, 2.4].map((a, k) => cab(r, 0, `b${k}`, a)), oven, hood('h2', 1.55), hood('h1', 0.7), wallCab(r, 0, 'w0', 0, 3.0)];
      const { input: inp, result: res } = run(r, boxes);
      expectCleanKitchen(r, inp, res);
      const spans = wallSpans(res);
      // h1 (0.7..1.6) is over the oven centre (1.5): the gap is its span only, so cabinets stand where only h2 (1.55..2.45) is.
      expect(free(spans, 0.67, 1.63)).toBe(true);
      expect(spans.some(([x, y]) => x >= 1.63 - 1e-6 && y > 2.0)).toBe(true);
      expect(reasonsOf(res, 'h1').reasons).toEqual(['NO_TEMPLATE']);
      expect(reasonsOf(res, 'h2').reasons).toEqual(['NO_TEMPLATE', 'DUPLICATE_HOOD']);
      expect(res.validation.warnings.filter((w) => w.code === 'RUN_GAP')).toHaveLength(1);
    });

    it('takes the union of overlapping hoods when no cooker supports either, in any box order', () => {
      const boxes = [...base, hood('h1', 0.9, 0.6), hood('h2', 1.4, 0.6), wallCab(r, 0, 'w0', 0, 3.0)];
      const a = run(r, boxes).result;
      const b = run(r, [...boxes].reverse()).result;
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(free(wallSpans(a), 0.87, 2.03)).toBe(true);
      expect(reasonsOf(a, 'h1').reasons).toEqual(['NO_TEMPLATE']);
      expect(reasonsOf(a, 'h2').reasons).toEqual(['NO_TEMPLATE']);
    });

    it('keeps separate hoods (not touching) as separate gaps', () => {
      const { result: res } = run(r, [...base, hood('h1', 0.5, 0.6), hood('h2', 2.0, 0.6), wallCab(r, 0, 'w0', 0, 3.0)]);
      const spans = wallSpans(res);
      expect(free(spans, 0.47, 1.13)).toBe(true);
      expect(free(spans, 1.97, 2.63)).toBe(true);
      expect(reasonsOf(res, 'h2').reasons).toEqual(['NO_TEMPLATE']);
    });

    it('leaves the gap where an existing item replaced the hood box (its position, not the scan\'s)', () => {
      const h = hood('h1', 0.5);
      const w = wallsOf(r.floorPolygon)[0]!;
      const along = 1.7;
      const item: PlacedItem = {
        id: 'hood-product', productId: 'cat-hood', variantId: null, assetVersion: 1,
        position: { x: w.start[0] + w.dir[0] * along + w.inwardNormal[0] * 0.2, y: 1.6, z: w.start[1] + w.dir[1] * along + w.inwardNormal[1] * 0.2 },
        rotationY: 0, anchor: 'WALL', origin: 'MANUAL',
      };
      const { result: res } = run(r, [...base, h, wallCab(r, 0, 'w0', 0, 3.0)], {
        existing: { items: [item], capturedEdits: [{ capturedId: 'h1', replacedByItemId: 'hood-product' }] },
      });
      expect(res.ok).toBe(true);
      const spans = wallSpans(res);
      expect(free(spans, 1.22, 2.18)).toBe(true);
      expect(spans.some(([x]) => x < 0.5)).toBe(true);
      expect(reasonsOf(res, 'h1').reasons).toEqual(['ALREADY_REPLACED']);
    });

    it('uses the replacing item\'s own width for the gap when its product is known', () => {
      const h = hood('h1', 0.5); // scanned 0.9 m wide
      const w = wallsOf(r.floorPolygon)[0]!;
      const along = 1.7;
      const item: PlacedItem = {
        id: 'hood-product', productId: 'cat-hood', variantId: null, assetVersion: 1,
        position: { x: w.start[0] + w.dir[0] * along + w.inwardNormal[0] * 0.2, y: 1.6, z: w.start[1] + w.dir[1] * along + w.inwardNormal[1] * 0.2 },
        rotationY: 0, anchor: 'WALL', origin: 'MANUAL',
      };
      const known = { ...catalog, products: new Map([...catalog.products, ['cat-hood', { productId: 'cat-hood', width: 0.6, depth: 0.4, height: 0.7, anchorType: 'WALL' as const }]]) };
      const { result: res } = run(r, [...base, h, wallCab(r, 0, 'w0', 0, 3.0)], {
        catalog: known,
        existing: { items: [item], capturedEdits: [{ capturedId: 'h1', replacedByItemId: 'hood-product' }] },
      });
      expect(res.ok).toBe(true);
      const spans = wallSpans(res);
      // the 0.6 m item at 1.7 m: gap 1.37..2.03 (not the scanned 0.9 m: 1.22..2.18)
      expect(free(spans, 1.37, 2.03)).toBe(true);
      expect(spans.some(([, y]) => y > 1.3 && y <= 1.37 + 1e-6)).toBe(true);
      expect(spans.some(([x]) => x >= 2.03 - 1e-6 && x < 2.1)).toBe(true);
    });

    describe('at either end of the run, in both fixed directions', () => {
      // sigma = +1: the kitchen at the start of the 6 m wall (fixed START). sigma = -1: at its end (fixed END).
      for (const [name, from] of [['fixed START (sigma 1)', 0], ['fixed END (sigma -1)', 3]] as const) {
        const baseAt = [0, 0.6, 1.2, 1.8, 2.4].map((a, i) => cab(r, 0, `b${i}`, from + a));

        it(`${name}: a hood at the fixed end leaves its span free and the box fits the scan`, () => {
          // the hood over the first 0.9 m of the run (from the wall start for sigma 1, from the wall end for sigma -1)
          const along = from === 0 ? 0 : 6 - 0.9;
          const { input: inp, result: res } = run(r, [...baseAt, hood('h1', along), wallCab(r, 0, 'w0', from === 0 ? 0 : 3.0, 3.0)]);
          expectCleanKitchen(r, inp, res);
          const spans = wallSpans(res);
          const wallRun = res.kitchenRuns.find((k) => k.kind === 'WALL')!;
          expect(wallRun.fixedEnd).toBe(from === 0 ? 'START' : 'END');
          // `wallSpans` are run offsets (from the fixed end): the hood sits at offsets 0..0.93 either way
          expect(spans.every(([x]) => x >= 0.93 - 1e-6)).toBe(true);
          expect(reasonsOf(res, 'w0').errCm.widthSpan).toBeLessThanOrEqual(2);
          expect(reasonsOf(res, 'w0').errCm.widthSpan).toBeGreaterThanOrEqual(-2);
        });

        it(`${name}: a hood at the free end that overhangs the box does not inflate the width error`, () => {
          // box 2.4 m long, hood over its last 0.5 m and 0.4 m beyond: gap overhangs the box end by ~0.4 m
          const hoodAlong = from === 0 ? 2.0 : 6 - 2.0 - 0.9;
          const { input: inp, result: res } = run(r, [...baseAt, hood('h1', hoodAlong), wallCab(r, 0, 'w0', from === 0 ? 0 : 3.6, 2.4)]);
          expectCleanKitchen(r, inp, res);
          const spans = wallSpans(res);
          expect(free(spans, 1.97, 2.93)).toBe(true);
          expect(Math.abs(reasonsOf(res, 'w0').errCm.widthSpan)).toBeLessThanOrEqual(2);
          expect(spans.length).toBeGreaterThan(0);
        });
      }
    });

    it('ignores a hood that is not on a wall', () => {
      const away = boxOnWall(r, 0, { id: 'h1', category: 'appliances.range_hood', along: 1, width: 0.9, depth: 0.45, height: 0.7, y: 1.6, gap: 1.5 });
      const { result: res } = run(r, [...base, away, wallCab(r, 0, 'w0', 0, 2.4)]);
      expect(wallSpans(res).map((s) => s[1] - s[0]).reduce((x, y) => x + y, 0)).toBeGreaterThan(2.3);
      expect(reasonsOf(res, 'w0').reasons).not.toContain('HOOD_GAP');
    });
  });

  it('a hood alone is no kitchen: nothing placed, still ok', () => {
    const hood = boxOnWall(room, 0, { id: 'hood', category: 'appliances.range_hood', along: 1, width: 0.9, depth: 0.45, height: 0.7, y: 1.6 });
    const { result } = run(room, [hood]);
    expect(result).toMatchObject({ ok: true, kitchenRuns: [], items: [] });
    expect(result.report.boxes).toEqual([expect.objectContaining({ objectId: 'hood', status: 'unmatched', reasons: ['NO_TEMPLATE'] })]);
  });

  it('refuses a catalogue whose pinned revision is not the current one', () => {
    const stale = { ...catalog, bySeedKey: { ...catalog.bySeedKey, 'alt-dolap': { ...catalog.bySeedKey['alt-dolap'], templateRev: 2 } } };
    expect(run(room, base, { catalog: stale }).result).toMatchObject({ ok: false, reason: 'CATALOG_STALE', items: [] });
  });

  it('refuses a room without wall ids or with a clockwise polygon', () => {
    const noWalls = { ...room };
    delete noWalls.walls;
    expect(run(noWalls, base).result).toMatchObject({ ok: false, reason: 'NO_WALL_IDS', items: [] });
    const cw: Vec2[] = [[0, 0], [0, 5], [6, 5], [6, 0]];
    expect(run(roomOf(cw), base).result).toMatchObject({ ok: false, reason: 'POLYGON_NOT_CCW', items: [] });
  });

  it('a box 4 mm past the wall end never makes the run overflow', () => {
    const full = Array.from({ length: 10 }, (_, i) => cab(room, 0, `f${i}`, 0.6 * i + (i === 9 ? 0.004 : 0)));
    const { input, result } = run(room, full);
    expectCleanKitchen(room, input, result);
    const items = itemsOf(result, 'kit-w0-base');
    expect(Math.max(...items.map((i) => i.runOffset! + i.config!.width))).toBeLessThanOrEqual(6 + 1e-6);
    expect(result.validation.warnings.some((w) => w.code === 'RUN_OVERFLOW')).toBe(false);
  });

  it('a scanned sink picks its host cabinet', () => {
    const sink = boxOnWall(room, 0, { id: 'sink', category: 'kitchen.sink', along: 1.3, width: 0.5, depth: 0.5, height: 0.2, y: 0.88 });
    const { input, result } = run(room, [...base, sink]);
    expectCleanKitchen(room, input, result);
    const host = reasonsOf(result, 'c2');
    expect(host.moduleIds.map((m) => result.items.find((i) => i.id === m)!.productId)).toContain('tpl-evye-alti');
    expect(host.reasons).not.toContain('SINK_INFERRED');
    expect(reasonsOf(result, 'sink')).toMatchObject({ status: 'partial', reasons: ['SINK_AS_HOST'], hidden: false });
  });

  it('tall units and a tall oven use boy-dolap and firin-boy', () => {
    const tall = boxOnWall(room, 0, { id: 'tall', category: 'kitchen.tall_cabinet', along: 2.4, width: 0.6, depth: 0.6, height: 2.1 });
    const ovenTall = boxOnWall(room, 0, { id: 'ovt', category: 'appliances.oven', along: 3.0, width: 0.6, depth: 0.6, height: 2.1 });
    const { input, result } = run(room, [...base, tall, ovenTall]);
    expectCleanKitchen(room, input, result);
    const byBox = (id: string) => reasonsOf(result, id).moduleIds.map((m) => result.items.find((i) => i.id === m)!);
    expect(byBox('tall')[0]).toMatchObject({ productId: 'tpl-boy-dolap', config: { height: 2.1 } });
    expect(byBox('ovt')[0]!.productId).toBe('tpl-firin-boy');
    expect(reasonsOf(result, 'ovt')).toMatchObject({ hidden: false });
  });

  it('stepped width policy allows any cm width', () => {
    const wide = [cab(room, 0, 'w', 0, 1.17)];
    const stepped = run(room, wide, { options: { widthPolicy: 'stepped' } });
    expectCleanKitchen(room, stepped.input, stepped.result);
    expect(stepped.result.items.map((i) => i.config!.width)).toEqual([1.17]);
    const standard = run(room, wide);
    expectCleanKitchen(room, standard.input, standard.result);
    // Standard widths cannot make 1.17 exactly: 0.6 + 0.5 and a 7 cm filler (cost 2.5) beats 1.2 and a 3 cm error (3.5).
    expect(standard.result.items.map((i) => i.config!.width)).toEqual([0.6, 0.5, 0.07]);
  });
});

describe('finishes', () => {
  const room = rectRoom(6, 5);

  it('cabinet colour votes by area; colour hints win over colorHex', () => {
    const boxes = [cab(room, 0, 'a', 0, 0.6, { colour: '#f1f0eb' }), cab(room, 0, 'b', 0.6, 1.2, { colour: '#f1f0eb' })];
    expect(run(room, boxes).result.report.finishes.frontFinish).toBe('white-matt');
    const hinted = run(room, boxes, { colorHints: new Map([['a', '#3a3c3f'], ['b', '#3b3d40']]) });
    expect(hinted.result.report.finishes).toMatchObject({ frontFinish: 'anthracite-matt', carcass: 'anthracite' });
    expectCleanKitchen(room, hinted.input, hinted.result);
  });

  it('no colour at all defaults to white-matt (COLOUR_DEFAULTED); a far colour is low confidence', () => {
    const none = run(room, [cab(room, 0, 'a', 0)]).result.report.finishes;
    expect(none).toMatchObject({ frontFinish: 'white-matt' });
    expect(none.notes).toContain('COLOUR_DEFAULTED');
    const far = run(room, [cab(room, 0, 'a', 0, 0.6, { colour: '#00aa00' })]);
    expect(far.result.report.finishes.notes).toContain('COLOUR_LOW_CONFIDENCE');
    expect(reasonsOf(far.result, 'a').reasons).toContain('COLOUR_LOW_CONFIDENCE');
    expect(reasonsOf(far.result, 'a').status).toBe('partial');
  });

  it('a countertop colour drives the worktop; without one the first visible worktop is flagged', () => {
    const counter = boxOnWall(room, 0, { id: 'top', category: 'kitchen.countertop', along: 0, width: 1.2, depth: 0.62, height: 0.04, y: 0.86, colour: '#1e1e20' });
    const withTop = run(room, [cab(room, 0, 'a', 0), counter]);
    expect(withTop.result.report.finishes.worktop).toBe('black-compact');
    expect(withTop.result.kitchenRuns[0]!.worktop).toEqual({ finish: 'black-compact' });
    expect(withTop.result.report.finishes.notes).not.toContain('WORKTOP_DEFAULTED');
    expect(reasonsOf(withTop.result, 'top')).toMatchObject({ status: 'partial', reasons: ['WORKTOP_FROM_COUNTERTOP'] });
    const without = run(room, [cab(room, 0, 'a', 0)]).result.report.finishes;
    expect(without).toMatchObject({ worktop: 'white-stone' });
    expect(without.notes).toContain('WORKTOP_DEFAULTED');
  });
});

describe('existing scene, limits and ids', () => {
  const room = rectRoom(6, 5);
  const base = [0, 0.6, 1.2].map((a, i) => cab(room, 0, `c${i}`, a));

  it('bumps ids that clash with existing runs and items', () => {
    const existingRun: KitchenRun = { id: 'kit-w0-base', kind: 'BASE', wall: { wallId: 'w2' }, fixedEnd: 'START', inset: 0 };
    const { input, result } = run(room, base, { existing: { kitchenRuns: [existingRun] } });
    expectCleanKitchen(room, input, result);
    expect(result.kitchenRuns[0]!.id).toBe('kit-w0-base-2');
    expect(result.items.every((i) => i.id.startsWith('kit-w0-base-2-m'))).toBe(true);
    const sofa: PlacedItem = {
      id: 'kit-w0-base-m0', productId: 'sofa', variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 3 }, rotationY: 0,
      anchor: 'FLOOR', origin: 'MANUAL',
    };
    const second = run(room, base, { existing: { items: [sofa] } });
    expect(second.result.kitchenRuns[0]!.id).toBe('kit-w0-base-2');
  });

  it('a wall that already has a run of the same kind is left alone', () => {
    const existingRun: KitchenRun = { id: 'mine', kind: 'BASE', wall: { wallId: 'w0' }, fixedEnd: 'START', inset: 0 };
    const { result } = run(room, base, { existing: { kitchenRuns: [existingRun] } });
    expect(result.kitchenRuns).toEqual([]);
    expect(reasonsOf(result, 'c0').reasons).toEqual(['WALL_OCCUPIED']);
  });

  it('stops at 8 runs and at 60 run modules, counted with the existing scene', () => {
    const runs: KitchenRun[] = Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, kind: 'WALL', wall: { wallId: 'w2' }, fixedEnd: 'START', inset: 0 }));
    const full = run(room, base, { existing: { kitchenRuns: runs } });
    expect(full.result.kitchenRuns).toEqual([]);
    expect(reasonsOf(full.result, 'c1').reasons).toEqual(['LIMIT_REACHED']);

    const filler = (n: number): PlacedItem[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `x${i}`, productId: 'tpl-alt-dolap', variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0,
        anchor: 'FLOOR', origin: 'MANUAL', runId: 'other', runOffset: i * 0.01,
      }));
    const crowded = run(room, base, { existing: { items: filler(58) } });
    const modules = crowded.result.items.length;
    expect(modules).toBeLessThanOrEqual(2);
    expect(crowded.result.report.boxes.some((b) => b.reasons.includes('LIMIT_REACHED'))).toBe(true);
  });

  it('stays within the cap of 150 capture edits', () => {
    const edits: CapturedEdit[] = Array.from({ length: 150 }, (_, i) => ({ capturedId: `old${i}`, hidden: true }));
    const { result } = run(room, base, { existing: { capturedEdits: edits } });
    expect(result.capturedEdits).toHaveLength(150);
    expect(reasonsOf(result, 'c0')).toMatchObject({ hidden: false, status: 'partial' });
    expect(reasonsOf(result, 'c0').reasons).toContain('EDIT_CAP');
  });
});

describe('repair', () => {
  it('removes the boxes that stand across a door instead of returning a scene the server would reject', () => {
    const door = { id: 'd', type: 'DOOR' as const, swing: 'NONE' as const, width: 0.9, height: 2.1, offset: 2.0, wallIndex: 0, sillHeight: 0 };
    const room = rectRoom(6, 5, { openings: [door] });
    const boxes = Array.from({ length: 7 }, (_, i) => cab(room, 0, `c${i}`, 0.6 * i));
    const { input, result } = run(room, boxes);
    expectCleanKitchen(room, input, result);
    const removed = result.report.boxes.filter((b) => b.reasons.includes('REMOVED_BY_REPAIR')).map((b) => b.objectId);
    // The door spans 2.0..2.9 (plus its margin): c3 (1.8..2.4), c4 (2.4..3.0) and c5 start inside it.
    expect(removed).toEqual(expect.arrayContaining(['c3', 'c4']));
    for (const id of removed) expect(result.capturedEdits.find((e) => e.capturedId === id)).toBeUndefined();
    expect(result.items.length).toBeGreaterThan(0);
  });

  it('removes a base module whose window sill is below the worktop', () => {
    const window = { id: 'w', type: 'WINDOW' as const, swing: 'NONE' as const, width: 1.2, height: 1.0, offset: 1.2, wallIndex: 0, sillHeight: 0.8 };
    const room = rectRoom(6, 5, { openings: [window] });
    const boxes = Array.from({ length: 5 }, (_, i) => cab(room, 0, `c${i}`, 0.6 * i));
    const { input, result } = run(room, boxes);
    expectCleanKitchen(room, input, result);
    // The window spans 1.2..2.4 along the wall: c2 (1.2..1.8) and c3 (1.8..2.4) stand under it.
    expect(result.report.boxes.filter((b) => b.reasons.includes('REMOVED_BY_REPAIR')).map((b) => b.objectId)).toEqual(expect.arrayContaining(['c2', 'c3']));
  });
});

describe('property: random straight kitchens', () => {
  it('200 seeded kitchens always satisfy the common assertion', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const width = 3 + Math.round(r() * 50) / 10;
      const room = rectRoom(width, 4);
      const boxes: CapturedObject[] = [];
      let a = r() < 0.5 ? 0 : Math.round(r() * 40) / 100;
      for (let i = 0; i < 12; i++) {
        const w = [0.3, 0.4, 0.45, 0.5, 0.6, 0.8, 0.9, 1.0, 1.2][Math.floor(r() * 9)]! + (r() - 0.5) * 0.04;
        if (a + w > width + 0.01) break;
        const pick = r();
        const category = pick < 0.1 ? 'appliances.dishwasher' : pick < 0.2 ? 'appliances.oven' : pick < 0.25 ? 'storage.cabinet' : 'kitchen.base_cabinet';
        boxes.push(boxOnWall(room, 0, { id: `b${i}`, category, along: a, width: w, depth: 0.55 + r() * 0.1, height: 0.7 + r() * 0.5 }));
        a += w + (r() < 0.2 ? Math.round(r() * 12) / 100 : 0);
      }
      if (r() < 0.6) boxes.push(wallCab(room, 0, 'wc0', Math.max(0, Math.round(r() * 100) / 100), Math.min(2.4, width - 0.2)));
      const { input, result } = run(room, boxes);
      expectCleanKitchen(room, input, result);
      const again = kitchenFromScan(input);
      expect(JSON.stringify(again)).toBe(JSON.stringify(result));
    }
  });
});

describe('repair retry (CONFIG_INVALID)', () => {
  // A catalogue whose base cabinet range reaches 1.6 m on the step grid, although the carcass cannot build above 1.2 m.
  const wide = lineCatalog((seed, payload) =>
    seed === 'alt-dolap' ? { ...payload, params: { ...payload.params, width: { ...payload.params.width, max: 1.6 } } } : payload,
  );
  const room = rectRoom(6, 5);

  it('tries the next-best decomposition of a box whose config the carcass rejects', () => {
    const { input, result } = run(room, [cab(room, 0, 'big', 0, 1.4)], { catalog: wide, options: { widthPolicy: 'stepped' } });
    expectCleanKitchen(room, input, result);
    // 1.4 m is rejected (door leaf too wide); the retry caps modules at 85 % (1.19 m) and settles on 0.7 + 0.7.
    expect(result.items.map((i) => i.config!.width)).toEqual([0.7, 0.7]);
    expect(reasonsOf(result, 'big').status).not.toBe('unmatched');
  });

  it('removes the box when the carcass rejects every retry (REMOVED_BY_REPAIR), keeping the rest', () => {
    // Every base cabinet config is infeasible under this line carcass (a 0.20 m panel leaves no room for a niche), so the
    // retries cannot help and the box goes; the dishwasher cover is another template and stays.
    const base = catalog.templates.get('tpl-alt-dolap')!;
    const broken = new Map(catalog.templates);
    broken.set('tpl-alt-dolap', { ...base, lineCarcass: { ...base.lineCarcass, panelT: 0.2 } });
    const { result } = run(room, [cab(room, 0, 'c', 0), boxOnWall(room, 0, { id: 'dw', category: 'appliances.dishwasher', along: 3.0, width: 0.6, depth: 0.6, height: 0.85 })], {
      catalog: { ...catalog, templates: broken },
    });
    expect(result.validation.cv3Blocks).toEqual([]);
    expect(reasonsOf(result, 'c')).toMatchObject({ status: 'unmatched', reasons: ['REMOVED_BY_REPAIR'] });
    expect(result.items.map((i) => i.productId)).toEqual(['tpl-bulasik-makinesi-kapagi']);
  });
});

describe('catalogue, fridge, sink and idPrefix cases', () => {
  const room = rectRoom(6, 5);
  const base = [0, 0.6, 1.2].map((a, i) => cab(room, 0, `c${i}`, a));

  it('fails with CATALOG_INCOMPLETE when any of the 17 templates is missing or unavailable', () => {
    const { 'yan-panel': _gone, ...rest } = catalog.bySeedKey;
    expect(run(room, base, { catalog: { ...catalog, bySeedKey: rest as typeof catalog.bySeedKey } }).result).toMatchObject({
      ok: false, reason: 'CATALOG_INCOMPLETE', items: [],
    });
    const off = new Map(catalog.templates);
    off.set('tpl-kor-kose-alt', { ...off.get('tpl-kor-kose-alt')!, available: false });
    expect(run(room, base, { catalog: { ...catalog, templates: off } }).result.reason).toBe('CATALOG_INCOMPLETE');
  });

  it('a long idPrefix is cut so every id stays within 64 characters', () => {
    const { input, result } = run(room, base, { idPrefix: 'x'.repeat(100) });
    expectCleanKitchen(room, input, result);
    expect(result.kitchenRuns[0]!.id).toBe(`${'x'.repeat(40)}-w0-base`);
    expect(Math.max(...result.items.map((i) => i.id.length))).toBeLessThanOrEqual(64);
  });

  it('a partly full capture-edit list takes what fits and leaves the rest visible (EDIT_CAP)', () => {
    const edits: CapturedEdit[] = Array.from({ length: 149 }, (_, i) => ({ capturedId: `old${i}`, hidden: true }));
    const { result } = run(room, base, { existing: { capturedEdits: edits } });
    expect(result.capturedEdits).toHaveLength(150);
    expect(reasonsOf(result, 'c0')).toMatchObject({ hidden: true });
    expect(reasonsOf(result, 'c1')).toMatchObject({ hidden: false, status: 'partial' });
    expect(reasonsOf(result, 'c1').reasons).toContain('EDIT_CAP');
    expect(reasonsOf(result, 'c2').reasons).toContain('EDIT_CAP');
  });

  it('a box another edit already replaced is left alone (ALREADY_REPLACED)', () => {
    const { result } = run(room, base, { existing: { capturedEdits: [{ capturedId: 'c1', replacedByItemId: 'mine' }] } });
    expect(reasonsOf(result, 'c1')).toMatchObject({ status: 'unmatched', reasons: ['ALREADY_REPLACED'], moduleIds: [] });
    expect(result.capturedEdits.find((e) => e.capturedId === 'c1')).toEqual({ capturedId: 'c1', replacedByItemId: 'mine' });
    expect(result.items.length).toBeGreaterThan(0);
  });

  it('a fridge at the end of the run keeps its slack behind a panel as tall as the fridge', () => {
    const fridge = boxOnWall(room, 0, { id: 'fr', category: 'appliances.refrigerator', along: 1.2, width: 0.8, depth: 0.7, height: 2.13 });
    const { input, result } = run(room, [...base.slice(0, 2), fridge]);
    expectCleanKitchen(room, input, result);
    const mods = itemsOf(result, 'kit-w0-base').map((i) => i);
    const panel = mods.find((i) => i.productId === 'tpl-yan-panel')!;
    const fr = mods.find((i) => i.productId === 'tpl-buzdolabi-boy')!;
    expect(panel.config!.height).toBe(fr.config!.height);
    expect(panel.runOffset!).toBeCloseTo(fr.runOffset! + 0.6, 6);
  });

  it('a fridge with a neighbour stands flush against it, the panel on the open side, no gap in the run', () => {
    const fridge = boxOnWall(room, 0, { id: 'fr', category: 'appliances.refrigerator', along: 0, width: 0.8, depth: 0.7, height: 2.13 });
    const next = [cab(room, 0, 'n0', 0.8), cab(room, 0, 'n1', 1.4)];
    const { input, result } = run(room, [fridge, ...next]);
    expectCleanKitchen(room, input, result);
    const mods = itemsOf(result, 'kit-w0-base').sort((a, b) => a.runOffset! - b.runOffset!);
    expect(mods.map((i) => i.productId.replace('tpl-', '')).slice(0, 3)).toEqual(['yan-panel', 'buzdolabi-boy', 'alt-dolap']);
    expect(mods[0]!.config!.height).toBe(mods[1]!.config!.height);
    expect(result.validation.warnings.filter((w) => w.code === 'RUN_GAP')).toEqual([]);
    expect(reasonsOf(result, 'fr').reasons).toEqual(expect.arrayContaining(['WIDTH_EXCEEDS_TEMPLATE', 'SLOT_PENDING']));
  });

  it('a scanned sink on a cabinet narrower than 0.6 m says so instead of silently placing no sink', () => {
    const narrow = [cab(room, 0, 'n0', 0, 0.45), cab(room, 0, 'n1', 0.45, 0.6)];
    const sink = boxOnWall(room, 0, { id: 'sink', category: 'kitchen.sink', along: 0, width: 0.45, depth: 0.5, height: 0.2, y: 0.88 });
    const { result } = run(room, [...narrow, sink]);
    expect(reasonsOf(result, 'n0').reasons).toContain('SINK_TOO_NARROW');
    expect(reasonsOf(result, 'n0').status).toBe('partial');
    expect(reasonsOf(result, 'sink')).toMatchObject({ status: 'unmatched', reasons: ['SINK_TOO_NARROW'] });
  });

  it('a sink that is not on a wall does not pick a host', () => {
    const sink = boxOnWall(room, 0, { id: 'sink', category: 'kitchen.sink', along: 0, width: 0.5, depth: 0.5, height: 0.2, y: 0.88, gap: 1.5 });
    const { result } = run(room, [...base, sink]);
    expect(reasonsOf(result, 'sink')).toMatchObject({ status: 'unmatched', reasons: ['NOT_WALL_ATTACHED'] });
    expect(reasonsOf(result, 'c0').reasons).not.toContain('SINK_AS_HOST');
  });

  it('three rejected tries remove the box (REMOVED_BY_REPAIR) end to end', () => {
    // Every base cabinet config is rejected by this carcass, so the box walks through its three ranked candidates.
    const baseEntry = catalog.templates.get('tpl-alt-dolap')!;
    const broken = new Map(catalog.templates);
    broken.set('tpl-alt-dolap', { ...baseEntry, lineCarcass: { ...baseEntry.lineCarcass, panelT: 0.2 } });
    const { result } = run(room, [cab(room, 0, 'wide', 0, 1.2)], { catalog: { ...catalog, templates: broken } });
    expect(result.ok).toBe(true);
    expect(reasonsOf(result, 'wide')).toMatchObject({ status: 'unmatched', reasons: ['REMOVED_BY_REPAIR'] });
  });
});
