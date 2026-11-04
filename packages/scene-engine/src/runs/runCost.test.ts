/** CV3-04b §7 — run cost lines: slab attribution, joints and corner joints, cutouts, inquiry exclusion (M4). */
import { describe, expect, it } from 'vitest';
import type { KitchenRun, PlacedItem, RoomDocument } from '@keyif/scene-schema';
import { convexPolygonsOverlap } from '../geometry';
import { summarizeCost, type PricedProduct } from '../cost';
import { sinkDims } from '../recessTestKit';
import type { ProductDims } from '../validation';
import { applyRunPoses } from './layout';
import { CATALOG, lineDims, lineMember as m, partsOf } from './parts.testkit';
import { runCostLines } from './runCost';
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
      plinth: { finish: 'anthracite-matt', lengthM: 2, returns: 1 },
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
    expect(r.w).toEqual({ runId: 'w', kind: 'WALL', lineId: 'renoda', cornice: { finish: 'white-matt', lengthM: 0.6, heightM: 0.06 } });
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

  it('property (M4): over all runs Σ(joints + cornerJoints) equals the physical piece-to-piece worktop joints', () => {
    const r = rng(77);
    const widths = [0.4, 0.6, 0.8, 0.9, 1.2];
    for (let k = 0; k < 60; k++) {
      const deg = [85, 90, 90, 95][Math.floor(r() * 4)]!;
      const room = cornerRoom(deg);
      const items: PlacedItem[] = [];
      const lCorner = deg === 90 && r() < 0.5;
      if (lCorner) items.push(m('qL', 'q', 0, 'cornerL'));
      let t = lCorner ? 0.9 : 0.06;
      for (let i = 0; i < 6 && t < 3.6; i++) {
        const w = widths[Math.floor(r() * widths.length)]!;
        items.push(m(`q${i}`, 'q', t, r() < 0.1 ? 'tall' : 'base', { size: { width: w } }));
        t += w;
      }
      t = lCorner ? 0.9 : 0.66;
      for (let i = 0; i < 6 && t < 3.6; i++) {
        const w = widths[Math.floor(r() * widths.length)]!;
        items.push(m(`p${i}`, 'p', t, 'base', { size: { width: w } }));
        t += w;
      }
      const runs = [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })];
      const scene = faced(room, sceneOf(items, runs));
      const res = partsOf(room, scene);
      const pieces = [...res.runs.values()].flatMap((x) => x.parts.filter((p) => p.role === 'WORKTOP'));
      let physical = 0;
      for (let i = 0; i < pieces.length; i++)
        for (let j = i + 1; j < pieces.length; j++)
          if (pieces[i]!.slab !== pieces[j]!.slab && convexPolygonsOverlap(pieces[i]!.quad, pieces[j]!.quad, -1e-4)) physical++;
      const sum = runCostLines(room, scene, CATALOG, lineDims).reduce((n, l) => n + (l.worktop ? l.worktop.joints + l.worktop.cornerJoints : 0), 0);
      expect(sum, `${deg} ${items.map((i) => i.id).join(',')}`).toBe(physical);
      // Each slab is attributed to exactly one run.
      const slabs = runCostLines(room, scene, CATALOG, lineDims).reduce((n, l) => n + (l.worktop?.slabs ?? 0), 0);
      expect(slabs).toBe(new Set(pieces.map((p) => p.slab)).size);
    }
  });
});
