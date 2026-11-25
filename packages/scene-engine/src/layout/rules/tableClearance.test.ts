import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ProductDims } from '../../validation';
import { evaluateRules } from './evaluate';
import { REGISTRY } from './registry';
import { ctxOf as kitCtx, diningSet, item, PRODUCTS } from './servingTestKit';
import { FLUSH_END_COST, isTableEnd, pinchCost, sideClearance, tableClearanceRule } from './tableClearance';

const products = new Map(PRODUCTS);
products.set('board', { productId: 'board', categorySlug: 'tv-unitesi', width: 0.4, depth: 1.2, height: 0.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] } as unknown as ProductDims);
const L_ROOM: Vec2[] = [[0, 0], [4.8, 0], [4.8, 2.4], [2.8, 2.4], [2.8, 4.8], [0, 4.8]];
const ctxOf = (items: PlacedItem[], polygon: Vec2[]) => {
  const ctx = kitCtx(items, { polygon });
  ctx.input.products = products;
  return ctx;
};
const MODES = { 'dining.tableClearance': 'shadow' } as const;
const run = (items: PlacedItem[], polygon: Vec2[], locale?: 'en' | 'tr') => evaluateRules(ctxOf(items, polygon), MODES, [tableClearanceRule], locale)[0]!;
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const FRAME = { halfW: 0.8, halfD: 0.45 };
const by = (list: ReturnType<typeof sideClearance>, side: string) => list.find((s) => s.side === side)!;

/** h31-2: the L room, table (1.6 x 0.9) at (x, 2.25), a chair pair on each long side. */
const h312 = (x: number): PlacedItem[] => [
  item('table', 'table', x, 2.25, 0),
  item('c1', 'chair', x - 0.4, 1.475, 0), item('c2', 'chair', x + 0.4, 1.475, 0),
  item('c3', 'chair', x - 0.4, 3.025, Math.PI), item('c4', 'chair', x + 0.4, 3.025, Math.PI),
];

describe('dining.tableClearance (AI-31 C4)', () => {
  it('is registered as a shadow rule that needs a dining table', () => {
    expect(REGISTRY.map((r) => r.id)).toContain('dining.tableClearance');
    expect(tableClearanceRule).toMatchObject({ defaultMode: 'active', needs: ['diningTable'], rooms: ['ANY'] });
  });

  it('h31-2: the east end against the inner corner is pinched with lane 0 and contact about a third', () => {
    const r = run(h312(2.0), L_ROOM);
    expect(r.status).toBe('penalty');
    expect(r.metrics).toMatchObject({ pinchedSides: 1, minLaneM: 0, worstLaneM: 0, worstIsEnd: 1 });
    expect(r.cost).toBeCloseTo(pinchCost(0), 9);
    expect(r.cost).toBeCloseTo(2.2, 9);
    const side = by(sideClearance({ centre: [2, 2.25], theta: 0, ...FRAME }, L_ROOM, []), 'EB');
    expect(side).toMatchObject({ laneM: 0, cls: 'pinched' });
    expect(side.contact).toBeGreaterThan(0.3);
    expect(side.contact).toBeLessThan(0.45);
  });

  it('a lane of exactly 0.6 m (centre x 1.4) is open; 0.55 m is pinched; both ends are judged', () => {
    const open = sideClearance({ centre: [1.4, 2.25], theta: 0, ...FRAME }, L_ROOM, []);
    expect(open.map((s) => s.cls)).toEqual(['open', 'open', 'open', 'open']);
    expect(by(open, 'EB').laneM).toBe(0.6);
    expect(run(h312(1.4), L_ROOM)).toMatchObject({ status: 'pass', cost: 0, metrics: { pinchedSides: 0 } });
    const tight = run(h312(1.45), L_ROOM);
    expect(tight.metrics).toMatchObject({ pinchedSides: 1, minLaneM: 0.55 });
    expect(tight.cost).toBeCloseTo(pinchCost(0.55), 9);
  });

  it('a table along a wall is flush (no cost), also when it stands 3 cm off it', () => {
    const room = rect(4, 3);
    for (const z of [0.45, 0.48]) {
      const r = run([item('table', 'table', 2, z, 0), item('c3', 'chair', 1.6, z + 0.76, Math.PI), item('c4', 'chair', 2.4, z + 0.76, Math.PI)], room);
      expect(r).toMatchObject({ status: 'pass', cost: 0, metrics: { pinchedSides: 0 } });
    }
    expect(by(sideClearance({ centre: [2, 0.48], theta: 0, ...FRAME }, room, []), 'A')).toMatchObject({ laneM: 0, contact: 1, cls: 'flush' });
  });

  it('h31-2 escape: the east end pushed 0.4 m south against the inner wall (0.85 contact, 0.2 m past the corner) is still pinched', () => {
    const side = by(sideClearance({ centre: [2.0, 2.65], theta: 0, ...FRAME }, L_ROOM, []), 'EB');
    expect(side.contact).toBeGreaterThan(0.8);
    expect(side).toMatchObject({ laneM: 0, cls: 'pinched' });
  });

  it('a flush empty end costs FLUSH_END_COST and explains it; a flush long side is free', () => {
    const end = run([item('table', 'table', 0.8, 1.5, 0)], rect(4, 3), 'en');
    expect(end.metrics).toMatchObject({ pinchedSides: 0, flushEnds: 1 });
    expect(end.cost).toBeCloseTo(FLUSH_END_COST, 9);
    expect(end.explain).toBe("The table's end stands against the wall; 60 cm free there would let people walk round it.");
    expect(run([item('table', 'table', 0.8, 1.5, 0)], rect(4, 3), 'tr').explain).toBe('Masanın ucu duvara dayalı; orada 60 cm boşluk bırakılırsa etrafından dolaşılabilir.');
    const side = run([item('table', 'table', 2, 0.45, 0)], rect(4, 3));
    expect(side.metrics).toMatchObject({ pinchedSides: 0, flushEnds: 0 });
    expect(side.cost).toBe(0);
  });

  it('ends follow the longer axis: a table turned 90 deg or with width < depth has its ends on A/B; a square one has none', () => {
    expect(isTableEnd('EA', 0.8, 0.45)).toBe(true);
    expect(isTableEnd('A', 0.8, 0.45)).toBe(false);
    expect(isTableEnd('A', 0.45, 0.8)).toBe(true);
    expect(isTableEnd('EB', 0.45, 0.8)).toBe(false);
    expect(['A', 'B', 'EA', 'EB'].some((x) => isTableEnd(x, 0.5, 0.5))).toBe(false);
  });

  it('a table end against a sideboard stays flush (a stationary solid counts as contact)', () => {
    const room = rect(6, 4);
    const r = run([item('table', 'table', 2, 2, 0), item('board', 'board', 3.0, 2, 0), item('c1', 'chair', 1.6, 1.24, 0), item('c3', 'chair', 1.6, 2.76, Math.PI)], room);
    expect(r.metrics.pinchedSides).toBe(0);
    const solid = [[2.8, 1.4], [3.2, 1.4], [3.2, 2.6], [2.8, 2.6]] as Vec2[];
    expect(by(sideClearance({ centre: [2, 2], theta: 0, ...FRAME }, room, [solid]), 'EB')).toMatchObject({ laneM: 0, contact: 1, cls: 'flush' });
    // the same sideboard 0.3 m away is a pinch (a gap, not contact)
    const gap = [[3.1, 1.4], [3.5, 1.4], [3.5, 2.6], [3.1, 2.6]] as Vec2[];
    expect(by(sideClearance({ centre: [2, 2], theta: 0, ...FRAME }, room, [gap]), 'EB')).toMatchObject({ laneM: 0.3, cls: 'pinched' });
  });

  it('works in the table frame: a table turned a quarter, and a room turned off the axes', () => {
    const turned = run([item('table', 'table', 2, 2, Math.PI / 2)], rect(4, 3));
    expect(turned.metrics).toMatchObject({ pinchedSides: 1, worstIsEnd: 1 });
    expect(turned.metrics.worstLaneM).toBeCloseTo(0.2, 9);
    // a rectangle turned by 0.5 rad, built through the generator's own frame so the sign convention cannot matter
    const theta = 0.5, o: Vec2 = [5, 5];
    const w = (u: number, v: number): Vec2 => [o[0] + u * Math.cos(theta) + v * Math.sin(theta), o[1] - u * Math.sin(theta) + v * Math.cos(theta)];
    const room = [w(-3, -2), w(3, -2), w(3, 2), w(-3, 2)];
    const near = sideClearance({ centre: w(1.9, 0), theta, ...FRAME }, room, []);
    expect(by(near, 'EB')).toMatchObject({ laneM: 0.3, cls: 'pinched' });
    expect(by(near, 'EA').cls).toBe('open');
    expect(sideClearance({ centre: w(1.0, 0), theta, ...FRAME }, room, []).every((s) => s.cls === 'open')).toBe(true);
    // against the slanted wall: flush
    expect(by(sideClearance({ centre: w(2.2, 0), theta, ...FRAME }, room, []), 'EB').cls).toBe('flush');
  });

  it('a round table at a wall is pinched, never flush', () => {
    const room = rect(4, 3);
    const frame = { centre: [2, 0.48] as Vec2, theta: 0, ...FRAME };
    expect(by(sideClearance(frame, room, []), 'A').cls).toBe('flush');
    expect(by(sideClearance({ ...frame, round: true }, room, []), 'A')).toMatchObject({ laneM: 0, cls: 'pinched' });
    expect(by(sideClearance({ ...frame, round: true }, room, []), 'B').cls).toBe('open');
  });

  it('a chaired side is measured from the chair backs (a bare table has 0.75 m to each wall, chairs take 0.56 m of it)', () => {
    const room = rect(4, 2.4);
    const set = diningSet(2, 1.2, 2, 0, 0);
    expect(run([set[0]!], room)).toMatchObject({ status: 'pass', metrics: { pinchedSides: 0 } });
    const chaired = run(set, room);
    expect(chaired.metrics).toMatchObject({ pinchedSides: 2, worstIsEnd: 0 });
    expect(chaired.metrics.minLaneM).toBeCloseTo(0.15, 9);
    expect(chaired.cost).toBeCloseTo(2 * pinchCost(0.15), 9);
  });

  it('a chaired side whose chair backs touch the wall is pinched, never flush (no pull-out room)', () => {
    // chairs reach 0.6 m past the table edge (lane 0.15 in a 2.4 m room), so a 2.1 m room puts the backs on both walls
    const chaired = run(diningSet(2, 1.05, 2, 0, 0), rect(4, 2.1));
    expect(chaired.metrics).toMatchObject({ pinchedSides: 2, worstIsEnd: 0 });
    expect(chaired.metrics.worstLaneM).toBeCloseTo(0, 9);
    expect(chaired.cost).toBeCloseTo(2 * pinchCost(0), 9);
  });

  it('minLaneM ignores flush sides (a table set along a wall reports the open lanes)', () => {
    const m = run([item('table', 'table', 2, 0.45, 0)], rect(4, 3)).metrics;
    expect(m).toMatchObject({ pinchedSides: 0 });
    expect(m.minLaneM).toBeCloseTo(0.6, 9);
  });

  it('explains in English and Turkish, with the lane in cm and end or side', () => {
    const en = run(h312(2.0), L_ROOM, 'en'), tr = run(h312(2.0), L_ROOM, 'tr');
    expect(en.explain).toBe("The table's end leaves 0 cm to the wall; 60 cm is needed to walk round it.");
    expect(tr.explain).toBe('Masanın uç tarafında duvara 0 cm kalıyor; etrafından geçmek için 60 cm gerekir.');
    const side = tableClearanceRule.explain!({ pinchedSides: 1, minLaneM: 0.35, laneDeficitM: 0.25, worstLaneM: 0.35, worstIsEnd: 0, flushEnds: 0 }, 'en');
    expect(side).toBe("The table's side leaves 35 cm to the wall; 60 cm is needed to walk round it.");
    expect(tableClearanceRule.explain!({ pinchedSides: 1, minLaneM: 0.35, laneDeficitM: 0.25, worstLaneM: 0.35, worstIsEnd: 0, flushEnds: 0 }, 'tr')).toBe('Masanın yan tarafında duvara 35 cm kalıyor; etrafından geçmek için 60 cm gerekir.');
  });

  it('is skipped without a dining table', () => {
    expect(evaluateRules(ctxOf([item('c1', 'chair', 1, 1)], rect(4, 3)), MODES, [tableClearanceRule])[0]).toMatchObject({ status: 'skipped', missing: ['diningTable'] });
  });
});
