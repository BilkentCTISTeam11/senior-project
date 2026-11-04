/** CV3-04b §7 — run cost lines: slab attribution, joints and corner joints, cutouts, inquiry exclusion (M4). */
import { describe, expect, it } from 'vitest';
import type { KitchenRun, PlacedItem, RoomDocument, Vec2 } from '@keyif/scene-schema';
import { summarizeCost, type PricedProduct } from '../cost';
import { sinkDims } from '../recessTestKit';
import type { ProductDims } from '../validation';
import { applyRunPoses, deriveRuns } from './layout';
import { CATALOG, lineDims, lineMember as m, partsOf, randomKitchen } from './parts.testkit';
import { runCostLines, runCostLinesOf } from './runCost';
import { runParts, type RunPart } from './parts';
import { validateScene } from '../validation';
import { cornerRoom, faced, item, rectRoom, rng, run, sceneOf } from './runs.testkit';

const lines = (room: RoomDocument, items: PlacedItem[], runs: KitchenRun[], dims?: ReadonlyMap<string, ProductDims>) =>
  runCostLines(room, faced(room, sceneOf(items, runs)), CATALOG, dims ?? lineDims);
const byRun = (l: ReturnType<typeof lines>) => Object.fromEntries(l.map((x) => [x.runId, x]));
const L = (q: PlacedItem[], p: PlacedItem[]) =>
  byRun(lines(cornerRoom(90), [...q, ...p], [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })]));

describe('CV3-04b run cost lines', () => {
  it('a straight run: one slab, no joint; the plinth with its return; quantities only', () => {
    const [line] = lines(rectRoom(4, 3), [m('a', 'r', 0), m('b', 'r', 0.6, 'sink'), m('c', 'r', 1.4, 'drawer')], [
      run('r', 'w0', { worktop: { finish: 'oak' }, plinth: { height: 0.1, recess: 0.05, finish: 'anthracite-matt' } }),
    ]);
    expect(line).toEqual({
      runId: 'r', kind: 'BASE', lineId: 'renoda',
      worktop: { finish: 'oak', lengthM: 2, areaM2: 1.24, slabs: 1, joints: 0, cornerJoints: 0, cutouts: [] },
      plinth: { finish: 'anthracite-matt', lengthM: 2, returns: 1, returnsLengthM: 0.532 },
    });
  });

  it('slabs, joints = abutting slab pairs (a tall unit between two slabs is no joint)', () => {
    const room = rectRoom(6, 3);
    const long = lines(room, [0, 0.9, 1.8, 2.7, 3.6].map((t, i) => m(`m${i}`, 'r', t, 'base', { size: { width: 0.9 } })), [run('r', 'w0')])[0]!;
    expect(long.worktop).toMatchObject({ lengthM: 4.5, slabs: 2, joints: 1, cornerJoints: 0 });
    const tall = lines(room, [m('a', 'r', 0), m('t', 'r', 0.6, 'tall'), m('b', 'r', 1.2)], [run('r', 'w0')])[0]!;
    expect(tall.worktop).toMatchObject({ lengthM: 1.2, slabs: 2, joints: 0 });
  });

  it('an L corner: the leg-B slab shared with the joiner is attributed to the joiner, with one corner joint', () => {
    const r = L([m('l', 'q', 0, 'cornerL'), m('q2', 'q', 0.9)], [m('p1', 'p', 0.9), m('p2', 'p', 1.5)]);
    expect(r.q!.worktop).toMatchObject({ lengthM: 1.5, slabs: 1, joints: 0, cornerJoints: 0 });
    expect(r.p!.worktop).toMatchObject({ lengthM: 1.48, slabs: 1, joints: 0, cornerJoints: 1 });
    expect(r.q!.plinth!.returns + r.p!.plinth!.returns).toBe(2);
  });

  it('a plain butt corner: one corner joint on the joiner', () => {
    const r = L([m('q1', 'q', 0)], [m('p1', 'p', 0.62)]);
    expect([r.q!.worktop!.cornerJoints, r.p!.worktop!.cornerJoints]).toEqual([0, 1]);
  });

  it('cutouts name the guest category (dims); a wall run has its cornice', () => {
    const room = rectRoom(4, 3);
    const dims = new Map<string, ProductDims>([...lineDims, ['basin', sinkDims({ productId: 'basin', width: 0.5, depth: 0.4, categorySlug: 'evye' })]]);
    dims.set('sink', { ...dims.get('sink')!, acceptsRecessed: true, carriesItems: true, categorySlug: 'mutfak-modulu' });
    const runs = [run('r', 'w0'), run('w', 'w0', { kind: 'WALL', cornice: { height: 0.06, finish: 'white-matt' } })];
    const derived = applyRunPoses(room, faced(room, sceneOf([m('a', 'r', 0), m('b', 'r', 0.6, 'sink', { size: { width: 0.8 } }), m('u', 'w', 0, 'wall')], runs)), dims, CATALOG);
    const guest = item('g', 'basin', { anchor: 'SURFACE', parentItemId: 'b', position: { x: 1.0, y: 0.86, z: 0.3 } });
    const r = byRun(runCostLines(room, { ...derived, items: [...derived.items, guest] }, CATALOG, dims));
    expect(r.r!.worktop!.cutouts).toEqual([{ guestId: 'g', categorySlug: 'evye' }]);
    expect(r.w).toEqual({ runId: 'w', kind: 'WALL', lineId: 'renoda', cornice: { finish: 'white-matt', lengthM: 0.6, heightM: 0.06, returns: 1, returnsLengthM: 0.332 } });
  });

  it('summarizeCost: run lines never reach the total or vendors; none without templates (inquiries) or a room', () => {
    const room = rectRoom(4, 3);
    const scene = faced(room, sceneOf([m('a', 'r', 0)], [run('r', 'w0')]));
    const products = new Map<string, PricedProduct>();
    const full = summarizeCost(scene, products, room, CATALOG, lineDims);
    expect(full.runLines).toHaveLength(1);
    expect([full.total, full.vendors, full.lines]).toEqual([0, [], []]);
    expect(summarizeCost(scene, products, room).runLines).toEqual([]);
    expect(summarizeCost(scene, products, undefined, CATALOG).runLines).toEqual([]);
    // A detached run gives no line.
    expect(summarizeCost(faced(room, sceneOf([m('a', 'r', 0)], [run('r', 'gone')])), products, room, CATALOG).runLines).toEqual([]);
  });

  it('mn-1: a hole on an L leg B is listed with the joiner, whose slab it is', () => {
    const room = cornerRoom(90);
    const dims = new Map<string, ProductDims>([...lineDims, ['hob', sinkDims({ productId: 'hob', width: 0.2, depth: 0.2, categorySlug: 'ocak' })]]);
    dims.set('cornerL', { ...dims.get('cornerL')!, acceptsRecessed: true, carriesItems: true, categorySlug: 'mutfak-modulu' });
    const runs = [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })];
    const derived = applyRunPoses(room, faced(room, sceneOf([m('l', 'q', 0, 'cornerL'), m('p1', 'p', 0.9)], runs)), dims, CATALOG);
    const hob = item('h', 'hob', { anchor: 'SURFACE', parentItemId: 'l', position: { x: 0.3, y: 0.86, z: 0.76 } });
    const r = byRun(runCostLines(room, { ...derived, items: [...derived.items, hob] }, CATALOG, dims));
    expect(r.p!.worktop!.cutouts).toEqual([{ guestId: 'h', categorySlug: 'ocak' }]);
    expect(r.q!.worktop!.cutouts).toEqual([]);
  });

  it('MJ-1: a member whose template is missing from the catalogue never throws; a run of only such members has no line', () => {
    const room = rectRoom(4, 3);
    const noBase = new Map([...CATALOG].filter(([id]) => id !== 'base'));
    const scene = faced(room, sceneOf([m('a', 'r', 0), m('d', 'r', 0.6, 'drawer'), m('b', 'k', 0, 'base')], [run('r', 'w0'), run('k', 'w2')]));
    const out = runCostLines(room, scene, noBase, lineDims);
    expect(out.map((l) => l.runId)).toEqual(['r']);
    expect(out[0]!.worktop).toMatchObject({ lengthM: 0.6, slabs: 1 });
  });

  it('the share: lines from the poses it shows, with the published catalogue only (no hidden cutout, no hidden-only run)', () => {
    const room = rectRoom(4, 3);
    const dims = new Map<string, ProductDims>([...lineDims, ['basin', sinkDims({ productId: 'basin', width: 0.5, depth: 0.4, categorySlug: 'evye' })]]);
    dims.set('sink', { ...dims.get('sink')!, acceptsRecessed: true, carriesItems: true, categorySlug: 'mutfak-modulu' });
    const runs = [run('r', 'w0'), run('w', 'w0', { kind: 'WALL', cornice: { height: 0.06, finish: 'white-matt' } })];
    const placed = applyRunPoses(room, faced(room, sceneOf([m('a', 'r', 0), m('b', 'r', 0.6, 'sink', { size: { width: 0.8 } }), m('u', 'w', 0, 'wall')], runs)), dims, CATALOG);
    const guest = item('g', 'basin', { anchor: 'SURFACE', parentItemId: 'b', position: { x: 1.0, y: 0.86, z: 0.3 } });
    const scene = { ...placed, items: [...placed.items, guest] };
    // As the server's shareView: derive with the full catalogue, compute with the published one.
    const { scene: derived, layout } = deriveRuns(room, scene, dims, CATALOG);
    const published = new Set(['base', 'sink']);
    const templates = new Map([...CATALOG].filter(([id]) => published.has(id)));
    const pubDims = new Map([...dims].filter(([id]) => published.has(id)));
    const lines = runCostLinesOf(derived, layout, runParts(room, derived, layout, templates, pubDims), templates, pubDims);
    expect(lines.map((l) => l.runId)).toEqual(['r']);
    expect(lines[0]!.worktop).toMatchObject({ lengthM: 1.4, cutouts: [] });
  });

  it('M4, hand-counted: a U of three runs has two corner joints and no internal joint', () => {
    const r = byRun(lines(rectRoom(2.4, 3), [m('a1', 'a', 0), m('b1', 'b', 0.62, 'base', { size: { width: 1.16 } }), m('c1', 'c', 0)], [
      run('a', 'w3', { fixedEnd: 'END', corners: { end: 'b' } }), run('b', 'w0', { corners: { start: 'a', end: 'c' } }), run('c', 'w1', { corners: { start: 'b' } }),
    ]));
    expect(Object.values(r).map((l) => [l.runId, l.worktop!.joints, l.worktop!.cornerJoints])).toEqual([['a', 0, 0], ['b', 0, 2], ['c', 0, 0]]);
  });

  it('property (M4): Σ(joints + cornerJoints) equals an independent count of shared edges between slabs', () => {
    // The oracle: sample points just outside each edge of either piece (interior fractions only, 0.5 mm out) and count
    // pairs where at least 0.1 m of an edge lies on the other piece, found without the engine's edge test.
    const insideQuad = (p: Vec2, quad: readonly Vec2[]) => {
      let sign = 0;
      for (let i = 0; i < 4; i++) {
        const a = quad[i]!, b = quad[(i + 1) % 4]!;
        const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        if (sign === 0) sign = Math.sign(cross);
        else if (Math.sign(cross) !== sign) return false;
      }
      return true;
    };
    const sharedEdge = (a: RunPart, b: RunPart) => {
      const c: Vec2 = [a.quad.reduce((n, q) => n + q[0], 0) / 4, a.quad.reduce((n, q) => n + q[1], 0) / 4];
      for (let i = 0; i < 4; i++) {
        const p0 = a.quad[i]!, p1 = a.quad[(i + 1) % 4]!;
        const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        let nx = (p1[1] - p0[1]) / len, nz = -(p1[0] - p0[0]) / len;
        const mid: Vec2 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
        if ((c[0] - mid[0]) * nx + (c[1] - mid[1]) * nz > 0) [nx, nz] = [-nx, -nz];
        // The contact length, measured by 200 samples along the edge: a joint is at least 0.1 m of it.
        let hits = 0;
        for (let k = 0; k < 200; k++) {
          const f = (k + 0.5) / 200;
          const q: Vec2 = [p0[0] + (p1[0] - p0[0]) * f + nx * 5e-4, p0[1] + (p1[1] - p0[1]) * f + nz * 5e-4];
          if (insideQuad(q, b.quad)) hits++;
        }
        if ((hits * len) / 200 >= 0.1) return true;
      }
      return false;
    };
    const r = rng(77);
    let checked = 0;
    for (let k = 0; k < 160; k++) {
      const { room, items, runs, label } = randomKitchen(r);
      const scene = faced(room, sceneOf(items, runs));
      if (validateScene(room, scene, lineDims, { skipWalkway: true, templates: CATALOG }).issues.some((i) => i.severity === 'BLOCK' || i.code === 'ITEM_OVERLAP')) continue;
      checked++;
      const res = partsOf(room, scene);
      const pieces = [...res.runs.values()].flatMap((x) => x.parts.filter((p) => p.role === 'WORKTOP'));
      let physical = 0;
      for (let i = 0; i < pieces.length; i++)
        for (let j = i + 1; j < pieces.length; j++) {
          const a = pieces[i]!, b = pieces[j]!;
          if (a.slab !== b.slab && Math.min(a.y[1], b.y[1]) - Math.max(a.y[0], b.y[0]) > 1e-4 && (sharedEdge(a, b) || sharedEdge(b, a))) physical++;
        }
      const out = runCostLines(room, scene, CATALOG, lineDims);
      expect(out.reduce((n, l) => n + (l.worktop ? l.worktop.joints + l.worktop.cornerJoints : 0), 0), label).toBe(physical);
      // Each slab is attributed to exactly one run.
      expect(out.reduce((n, l) => n + (l.worktop?.slabs ?? 0), 0), label).toBe(new Set(pieces.map((p) => p.slab)).size);
    }
    expect(checked).toBeGreaterThan(60);
  });
});
