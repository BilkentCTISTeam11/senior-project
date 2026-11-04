/** CV3-04a §9 — run parts: cells and `inRun`, merge, gaps and ends, corners, cornice, cutouts, mesh, properties. */
import { describe, expect, it } from 'vitest';
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap } from '../geometry';
import { sinkDims } from '../recessTestKit';
import { interiorWallFromAttachment } from '../structures';
import { validateScene, type ProductDims } from '../validation';
import { customFurnitureBaselineOf } from '../customFurniture';
import { applyRunPoses, deriveRuns } from './layout';
import { runParts, type RunPart, type RunPartsResult } from './parts';
import { runPartMesh, runPartsToMeshData } from './partsMesh';
import { CATALOG, LINE, lineCatalog, lineDims, lineMember as m, partsOf, partsOfRun } from './parts.testkit';
import { cornerRoom, faced, item, rectRoom, rng, roomOf, run, sceneOf } from './runs.testkit';
import { moduleCarcassInput } from '../carcass/plan';

const kitchen = (room: RoomDocument, items: PlacedItem[], runs: KitchenRun[]) => faced(room, sceneOf(items, runs));
const parts = (room: RoomDocument, items: PlacedItem[], runs: KitchenRun[], dims: ReadonlyMap<string, ProductDims> | null = null) =>
  partsOf(room, kitchen(room, items, runs), CATALOG, dims);
const xs = (p: RunPart) => p.quad.map((q) => q[0]);
const zs = (p: RunPart) => p.quad.map((q) => q[1]);
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const codes = (r: RunPartsResult) => r.issues.map((i) => `${i.code}:${i.details?.reason}`);
const L = (deg: number, q: PlacedItem[], p: PlacedItem[], kind: 'BASE' | 'WALL' = 'BASE', extra: Partial<KitchenRun> = {}) => {
  const room = cornerRoom(deg);
  return parts(room, [...q, ...p], [
    run('p', 'w0', { kind, fixedEnd: 'END', corners: { end: 'q' }, ...extra }),
    run('q', 'w1', { kind, corners: { start: 'p' }, ...extra }),
  ]);
};

describe('CV3-04a §4.2 cells and inRun (M2)', () => {
  it('moduleCarcassInput: null for a missing revision, a rejected config, an unknown line carcass', () => {
    const entry = CATALOG.get('base')!;
    const config = { templateRev: 1, width: 0.6, height: 0.86, depth: 0.6, options: {} };
    expect(moduleCarcassInput(entry, 'base', config)).toMatchObject({ moduleType: 'BASE', width: 0.6, inRun: false, handle: 'bar', options: { hinge: 'L', shelves: 1 } });
    expect(moduleCarcassInput(entry, 'base', { ...config, templateRev: 2 })).toBeNull();
    expect(moduleCarcassInput(entry, 'base', { ...config, width: 1.25 })).toBeNull();
    expect(moduleCarcassInput({ ...entry, lineCarcassKnown: false }, 'base', config)).toBeNull();
    expect(moduleCarcassInput(undefined, 'base', config)).toBeNull();
    // A hidden finish still renders (a stored item keeps its look).
    const hidden = lineCatalog({ lineOptions: { ...LINE.options, frontFinish: LINE.options.frontFinish.map((o) => ({ ...o, hidden: true })) } }).get('base')!;
    expect(moduleCarcassInput(hidden, 'base', { ...config, frontFinish: 'walnut' })).not.toBeNull();
  });

  it('every seed zone becomes a cell: L legs, dishwasher, END_PANEL (stub only), tall (plinth only), filler', () => {
    const room = rectRoom(6, 3);
    const r = parts(room, [
      m('l', 'r', 0, 'cornerL'), m('d', 'r', 0.9, 'dishwasher'), m('f', 'r', 1.5, 'filler'), m('e', 'r', 1.55, 'endPanel'),
      m('t', 'r', 1.568, 'tall'), m('b', 'r', 2.168, 'base'),
    ], [run('r', 'w0')]);
    expect([...r.inRun].sort()).toEqual(['b', 'd', 'e', 'f', 'l', 't']);
    const worktops = partsOfRun(r, 'r', 'WORKTOP');
    // Leg A + dishwasher + filler + end panel stub merge; the tall unit splits; base after it; leg B on its own.
    expect(worktops.map((p) => [r4(Math.min(...xs(p))), r4(Math.max(...xs(p))), r4(Math.max(...zs(p)))])).toEqual([
      [0, 1.568, 0.62], [0, 0.62, 0.9], [2.168, 2.768, 0.62],
    ]);
    // The plinth breaks at the end panel (it covers its own plinth zone); the tall unit carries the plinth on.
    const plinths = partsOfRun(r, 'r', 'PLINTH');
    expect(plinths.map((p) => [r4(Math.min(...xs(p))), r4(Math.max(...xs(p)))])).toEqual([[0.532, 1.55], [0.532, 0.55], [1.568, 2.768]]);
  });

  it('a rejected config or a missing revision is a proxy: not inRun, and the run breaks there with closed ends', () => {
    const room = rectRoom(4, 3);
    for (const bad of [m('x', 'r', 0.6, 'base', { size: { width: 1.25 } }), { ...m('x', 'r', 0.6), config: { ...m('x', 'r', 0.6).config!, templateRev: 2 } }]) {
      const r = parts(room, [m('a', 'r', 0), bad, m('b', 'r', 0.6 + bad.config!.width)], [run('r', 'w0')]);
      expect(r.inRun.has('x')).toBe(false);
      const worktops = partsOfRun(r, 'r', 'WORKTOP');
      expect(worktops).toHaveLength(2);
      expect(worktops[0]!.edges).toEqual({ lengthA: true });
      expect(worktops[1]!.edges.widthB).toBeUndefined();
      expect(partsOfRun(r, 'r', 'PLINTH_RETURN')).toHaveLength(1); // only the far open end
    }
  });

  it('wall members are never inRun; without templates nothing is drawn', () => {
    const room = rectRoom(4, 3);
    const r = parts(room, [m('u', 'w', 0, 'wall')], [run('w', 'w0', { kind: 'WALL' })]);
    expect(r.inRun.size).toBe(0);
    expect(partsOfRun(r, 'w')).toEqual([]);
    const s = kitchen(room, [m('a', 'r', 0)], [run('r', 'w0')]);
    const { layout } = deriveRuns(room, s, lineDims, CATALOG);
    expect(runParts(room, s, layout, null).runs.size).toBe(0);
  });
});

describe('CV3-04a §4.3 merge, gaps, ends (M5)', () => {
  const room = rectRoom(6, 3);

  it('a straight run is one slab and one plinth: closed at the wall, open at the free end (return, banding, openEnds)', () => {
    const r = parts(room, [m('a', 'r', 0), m('b', 'r', 0.6, 'sink'), m('c', 'r', 1.4, 'drawer')], [run('r', 'w0')]);
    const [w] = partsOfRun(r, 'r', 'WORKTOP');
    expect(partsOfRun(r, 'r', 'WORKTOP')).toHaveLength(1);
    expect(w!.sizeMm).toEqual([20000, 6200, 400]);
    expect(w!.edges).toEqual({ lengthA: true, widthA: true });
    expect(partsOfRun(r, 'r', 'PLINTH')).toHaveLength(1);
    const [ret] = partsOfRun(r, 'r', 'PLINTH_RETURN');
    expect([r4(Math.min(...xs(ret!))), r4(Math.max(...xs(ret!))), r4(Math.max(...zs(ret!)))]).toEqual([1.982, 2, 0.532]);
    expect(r.runs.get('r')!.openEnds).toEqual([{ side: 'end', u: 2 }]);
  });

  it('a 0.02 m gap is bridged by the worktop and the plinth (RUN_GAP still warns); a 0.05 m gap breaks both with returns', () => {
    const bridged = parts(room, [m('a', 'r', 0), m('b', 'r', 0.62)], [run('r', 'w0')]);
    expect(partsOfRun(bridged, 'r', 'WORKTOP')).toHaveLength(1);
    expect(partsOfRun(bridged, 'r', 'PLINTH')).toHaveLength(1);
    const s = kitchen(room, [m('a', 'r', 0), m('b', 'r', 0.62)], [run('r', 'w0')]);
    expect(validateScene(room, s, lineDims, { skipWalkway: true, templates: CATALOG }).issues.map((i) => i.code)).toContain('RUN_GAP');
    const broken = parts(room, [m('a', 'r', 0), m('b', 'r', 0.65)], [run('r', 'w0')]);
    expect(partsOfRun(broken, 'r', 'WORKTOP')).toHaveLength(2);
    expect(partsOfRun(broken, 'r', 'PLINTH')).toHaveLength(2);
    expect(partsOfRun(broken, 'r', 'PLINTH_RETURN')).toHaveLength(3);
    expect(broken.runs.get('r')!.openEnds).toEqual([{ side: 'end', u: 0.6 }, { side: 'start', u: 0.65 }, { side: 'end', u: 1.25 }]);
  });

  it('a tall unit splits the worktop only; a raised area splits everything', () => {
    const tall = parts(room, [m('a', 'r', 0), m('t', 'r', 0.6, 'tall'), m('b', 'r', 1.2)], [run('r', 'w0')]);
    expect(partsOfRun(tall, 'r', 'WORKTOP')).toHaveLength(2);
    expect(partsOfRun(tall, 'r', 'WORKTOP').every((p) => !p.edges.widthA && !p.edges.widthB || p.edges.widthA)).toBe(true);
    expect(partsOfRun(tall, 'r', 'PLINTH')).toHaveLength(1);
    const raised = rectRoom(6, 3, { raisedAreas: [{ id: 'step', x: 0.6, z: 0, width: 0.6, depth: 0.7, elevation: 0.05 }] });
    const r = parts(raised, [m('a', 'r', 0), m('b', 'r', 0.6), m('c', 'r', 1.2)], [run('r', 'w0')]);
    expect(partsOfRun(r, 'r', 'WORKTOP')).toHaveLength(3);
    expect(partsOfRun(r, 'r', 'PLINTH')).toHaveLength(3);
    expect(partsOfRun(r, 'r', 'PLINTH_RETURN')).toHaveLength(1); // steps are closed ends (next to a member)
    expect(partsOfRun(r, 'r', 'WORKTOP').map((p) => r4(p.y[1]))).toEqual([0.86, 0.91, 0.86]);
  });

  it('4.5 m splits into slabs of at most 3.6 m from the fixed end, never inside a cutout band', () => {
    const items = [0, 0.9, 1.8, 2.7, 3.6].map((t, i) => m(`m${i}`, 'r', t, 'base', { size: { width: 0.9 } }));
    const lengths = (r: RunPartsResult) => partsOfRun(r, 'r', 'WORKTOP').map((p) => p.sizeMm[0]);
    expect(lengths(parts(room, items, [run('r', 'w0')]))).toEqual([36000, 9000]);
    expect(lengths(parts(room, items.map((i) => ({ ...i, runOffset: 4.5 - i.runOffset! - 0.9 })), [run('r', 'w0', { fixedEnd: 'END' })]))).toEqual([9000, 36000]);
    // A sink cut in the fourth module bans the joint at 3.6 (band ± 0.05): the joint moves back to 2.7.
    const r = withSink(room, items, [run('r', 'w0')], 'm3', 3.32);
    expect(lengths(r)).toEqual([27000, 18000]);
    expect(partsOfRun(r, 'r', 'WORKTOP')[1]!.cutouts).toHaveLength(1);
    expect(r.issues).toEqual([]);
  });

  it('a partition free end is open; its attached end is closed', () => {
    const s = interiorWallFromAttachment(rectRoom(6, 3).floorPolygon, { wallIndex: 0, offset: 3 }, { length: 1.6, thickness: 0.1 }, 's')!;
    const partition = rectRoom(6, 3, { structures: [s] });
    const r = parts(partition, [m('a', 'r', 0, 'base', { size: { width: 0.8 } }), m('b', 'r', 0.8, 'base', { size: { width: 0.8 } })], [
      { ...run('r', 'x'), wall: { structureId: 's', side: 'A' } },
    ]);
    const [w] = partsOfRun(r, 'r', 'WORKTOP');
    expect(w!.edges).toEqual({ lengthA: true, widthA: true });
    expect(r.runs.get('r')!.openEnds).toEqual([{ side: 'end', u: 1.6 }]);
    expect(partsOfRun(r, 'r', 'PLINTH_RETURN')).toHaveLength(1);
  });

  it('an end at a reflex vertex is open; at a convex vertex closed', () => {
    const lRoom = roomOf([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]);
    const r = parts(lRoom, [m('a', 'r', 0), m('b', 'k', 0)], [run('r', 'w2', { fixedEnd: 'END' }), run('k', 'w0')]);
    expect(r.runs.get('r')!.openEnds).toEqual([{ side: 'start', u: 1.4 }, { side: 'end', u: 2 }]);
    expect(r.runs.get('k')!.openEnds).toEqual([{ side: 'end', u: 0.6 }]);
  });

  it("an end against a checked corner partner's tall unit is closed", () => {
    const r = L(90, [m('t', 'q', 0, 'tall')], [m('p1', 'p', 0.6)]);
    expect(partsOfRun(r, 'p', 'WORKTOP')[0]!.edges).toEqual({ lengthA: true, widthB: true });
    expect(r.runs.get('p')!.openEnds).toEqual([{ side: 'start', u: 2.8 }]);
  });
});

describe('CV3-04a §4.4 corners (ADR-04-2: butt joints)', () => {
  const legB = (r: RunPartsResult) => partsOfRun(r, 'q', 'WORKTOP').find((p) => p.frame.lengthAxis === 'w')!;

  it('L at 90° and 87°: leg B belongs to the owner, is scribed to the joiner wall and shares the joiner slab', () => {
    const r90 = L(90, [m('l', 'q', 0, 'cornerL'), m('q2', 'q', 0.9)], [m('p1', 'p', 0.9), m('p2', 'p', 1.5)]);
    const pPiece = partsOfRun(r90, 'p', 'WORKTOP')[0]!;
    expect(legB(r90).slab).toBe(pPiece.key);
    expect(legB(r90).sizeMm).toEqual([2800, 6200, 400]);
    expect(r90.issues).toEqual([]);
    const r87 = L(87, [m('l', 'q', 0.048, 'cornerL')], [m('p1', 'p', 0.934)]);
    expect(legB(r87).slab).toBe(partsOfRun(r87, 'p', 'WORKTOP')[0]!.key);
    expect(legB(r87).sizeMm[1]).toBeGreaterThan(6200); // the scribed back edge (wedge)
    expect(legB(r87).endCutsDeci).toEqual([0, 0]);
    expect(r87.issues).toEqual([]);
  });

  it('blind corner at 90°: the owner piece covers the pull gap to the joiner wall', () => {
    const room = rectRoom(4, 3);
    const r = parts(room, [m('b1', 'b', 0.6), m('b2', 'b', 2.945, 'blind', { options: { blindSide: 'R' } }), m('c1', 'c', 0.6)], [
      run('b', 'w0', { corners: { end: 'c' } }), run('c', 'w1', { corners: { start: 'b' } }),
    ]);
    const owner = partsOfRun(r, 'b', 'WORKTOP').at(-1)!;
    expect(r4(Math.max(...xs(owner)))).toBe(4);
    const joiner = partsOfRun(r, 'c', 'WORKTOP')[0]!;
    expect(r4(Math.min(...zs(joiner)))).toBe(0.62);
    expect(r.issues).toEqual([]);
  });

  it.each([[85, 50], [90, 0], [95, 50]])('plain butt at %i°: end cuts follow the angle', (deg, cut) => {
    const r = L(deg, [m('q1', 'q', 0.07)], [m('p1', 'p', 0.7)]);
    expect(r.issues).toEqual([]);
    const ends = [...partsOfRun(r, 'q', 'WORKTOP'), ...partsOfRun(r, 'p', 'WORKTOP')].flatMap((p) => p.endCutsDeci.map(Math.abs));
    expect(Math.max(...ends)).toBe(cut);
  });

  it('acute angle corner (80°) closes; 120° and 135° stay open (WORKTOP_CORNER_OPEN angle)', () => {
    const acute = L(80, [m('q1', 'q', 0.106)], [m('p1', 'p', 0.715)]);
    expect(acute.issues).toEqual([]);
    for (const deg of [120, 135]) {
      const r = L(deg, [m('q1', 'q', 0)], [m('p1', 'p', 0.62)]);
      expect(codes(r)).toEqual(['WORKTOP_CORNER_OPEN:angle']);
      expect(r.issues[0]).toMatchObject({ severity: 'WARNING', itemIds: ['q1', 'p1'], details: { key: 'angle:1' } });
      expect(partsOfRun(r, 'p', 'WORKTOP')[0]!.endCutsDeci).toEqual([0, 0]);
    }
  });

  it('an owner-side gap beyond the reach stays open (WORKTOP_CORNER_OPEN gap), never bridged', () => {
    const r = L(90, [m('q1', 'q', 0.4)], [m('p1', 'p', 0.62)]);
    expect(codes(r)).toEqual(['WORKTOP_CORNER_OPEN:gap']);
    expect(r4(Math.min(...xs(partsOfRun(r, 'q', 'WORKTOP')[0]!)))).toBe(0.4);
    const within = L(90, [m('q1', 'q', 0.1)], [m('p1', 'p', 0.62)]);
    expect(within.issues).toEqual([]);
    expect(r4(Math.min(...xs(partsOfRun(within, 'q', 'WORKTOP')[0]!)))).toBe(0);
  });

  it('reflex and not-adjacent corners give square ends', () => {
    const lRoom = roomOf([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]);
    const reflex = parts(lRoom, [m('a', 'p', 0), m('b', 'q', 0)], [
      run('p', 'w2', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w3', { corners: { start: 'p' } }),
    ]);
    const notAdjacent = parts(rectRoom(4, 3), [m('a', 'p', 0), m('b', 'q', 0)], [
      run('p', 'w0', { corners: { end: 'q' } }), run('q', 'w2', { corners: { start: 'p' } }),
    ]);
    for (const r of [reflex, notAdjacent]) {
      expect(r.issues).toEqual([]);
      for (const [, x] of r.runs) expect(x.parts.every((p) => p.endCutsDeci.every((c) => c === 0))).toBe(true);
    }
  });

  it('a U middle run is cut at both ends', () => {
    const room = rectRoom(2.4, 3);
    const r = parts(room, [m('a1', 'a', 0), m('b1', 'b', 0.6, 'base', { size: { width: 1.2 } }), m('c1', 'c', 0)], [
      run('a', 'w3', { fixedEnd: 'END', corners: { end: 'b' } }), run('b', 'w0', { corners: { start: 'a', end: 'c' } }), run('c', 'w1', { corners: { start: 'b' } }),
    ]);
    expect(r.issues).toEqual([]);
    const [mid] = partsOfRun(r, 'b', 'WORKTOP');
    expect([r4(Math.min(...xs(mid!))), r4(Math.max(...xs(mid!)))]).toEqual([0.62, 1.78]);
    expect(r4(Math.min(...zs(partsOfRun(r, 'a', 'WORKTOP')[0]!)))).toBe(0);
  });

  it('the plinth owner strip stops at the joiner plinth front face; the joiner strip runs to the owner back face', () => {
    const r = L(90, [m('q1', 'q', 0)], [m('p1', 'p', 0.62)]);
    expect(r4(Math.min(...xs(partsOfRun(r, 'q', 'PLINTH')[0]!)))).toBe(0.55);
    expect(r4(Math.min(...zs(partsOfRun(r, 'p', 'PLINTH')[0]!)))).toBe(0.532);
    expect(partsOfRun(r, 'q', 'PLINTH_RETURN')).toHaveLength(1);
  });
});

describe('CV3-04a cornice', () => {
  const cornice = { height: 0.06, finish: 'white-matt' };
  const corner = { size: { width: 0.6, height: 0.72, depth: 0.6 } };

  it('a wall corner has an inner joint and joins its partner; no cornice without the field', () => {
    const r = L(90, [m('c', 'q', 0, 'wallCorner', corner), m('q2', 'q', 0.6, 'wall')], [m('p1', 'p', 0.6, 'wall')], 'WALL', { cornice });
    const q = partsOfRun(r, 'q', 'CORNICE');
    expect(q).toHaveLength(2);
    expect(q.map((p) => p.frame.lengthAxis).sort()).toEqual(['u', 'w']);
    expect(q.every((p) => p.materialKey === 'front.white-matt' && p.finishId === 'white-matt')).toBe(true);
    expect(r4(Math.min(...zs(partsOfRun(r, 'p', 'CORNICE')[0]!)))).toBe(0.6);
    expect(partsOfRun(r, 'q', 'CORNICE').map((p) => r4(p.y[1] - p.y[0]))).toEqual([0.06, 0.06]);
    const none = L(90, [m('c', 'q', 0, 'wallCorner', corner)], [m('p1', 'p', 0.6, 'wall')], 'WALL');
    expect(partsOfRun(none, 'q')).toEqual([]);
  });

  it('is clipped to the ceiling and dropped below 0.02 m', () => {
    const heights = (ceiling: number) =>
      partsOfRun(parts(rectRoom(4, 3, { ceilingHeight: ceiling }), [m('u', 'w', 0, 'wall')], [run('w', 'w0', { kind: 'WALL', cornice })]), 'w', 'CORNICE').map((p) => r4(p.y[1] - p.y[0]));
    expect(heights(2.7)).toEqual([0.06]);
    expect(heights(2.2)).toEqual([0.03]);
    expect(heights(2.18)).toEqual([]);
  });
});

/** A sink basin recessed into host `hostId` at `u` along wall 0 (the scene is derived first, so the guest stays put). */
function withSink(room: RoomDocument, items: PlacedItem[], runs: KitchenRun[], hostId: string, u: number, rotationY = 0, w = 0.3) {
  const dims = new Map<string, ProductDims>([...lineDims, ['basin', sinkDims({ productId: 'basin', width: 0.5, depth: 0.4 })]]);
  for (const id of ['base', 'sink']) dims.set(id, { ...dims.get(id)!, acceptsRecessed: true, carriesItems: true, categorySlug: 'mutfak-modulu' });
  const derived = applyRunPoses(room, kitchen(room, items, runs), dims, CATALOG);
  const host = derived.items.find((i) => i.id === hostId)!;
  const guest = item('g', 'basin', { anchor: 'SURFACE', parentItemId: hostId, position: { x: u, y: host.position.y + 0.86, z: w }, rotationY });
  return partsOf(room, { ...derived, items: [...derived.items, guest] }, CATALOG, dims);
}

describe('CV3-04a §4.5 cutouts (fixture recess dims)', () => {
  const room = rectRoom(4, 3);
  const items = [m('a', 'r', 0), m('b', 'r', 0.6, 'sink', { size: { width: 0.8 } }), m('c', 'r', 1.4)];

  it('cuts an aligned basin, also turned a quarter', () => {
    const straight = withSink(room, items, [run('r', 'w0')], 'b', 1.0);
    expect(partsOfRun(straight, 'r', 'WORKTOP')[0]!.cutouts).toEqual([{ guestId: 'g', uMm: [7650, 12350], wMm: [1150, 4850] }]);
    const turned = withSink(room, items, [run('r', 'w0')], 'b', 1.0, Math.PI / 2);
    expect(partsOfRun(turned, 'r', 'WORKTOP')[0]!.cutouts).toEqual([{ guestId: 'g', uMm: [8150, 11850], wMm: [650, 5350] }]);
    expect(straight.issues).toEqual([]);
  });

  it('skewed, joint and outside are WORKTOP_CUTOUT_UNCUT warnings', () => {
    expect(codes(withSink(room, items, [run('r', 'w0')], 'b', 1.0, 0.3))).toEqual(['WORKTOP_CUTOUT_UNCUT:skewed']);
    // A gap of 0.05 at 1.4 breaks the worktop: a basin over it straddles the joint.
    const split = [m('a', 'r', 0), m('b', 'r', 0.6, 'sink', { size: { width: 0.8 } }), m('c', 'r', 1.45)];
    expect(codes(withSink(room, split, [run('r', 'w0')], 'b', 1.3))).toEqual(['WORKTOP_CUTOUT_UNCUT:joint']);
    const outside = withSink(room, items, [run('r', 'w0')], 'b', 1.0, 0, 0.5);
    expect(codes(outside)).toEqual(['WORKTOP_CUTOUT_UNCUT:outside']);
    expect(outside.issues[0]).toMatchObject({ severity: 'WARNING', itemIds: ['g', 'b'], details: { runId: 'r' } });
  });

  it('the mesh has outer faces and hole walls only (m8: no internal faces)', () => {
    const [piece] = partsOfRun(withSink(room, items, [run('r', 'w0')], 'b', 1.0), 'r', 'WORKTOP');
    const tris = runPartMesh(piece!).indices.length / 3;
    // 4 top + 4 bottom quads (columns), 4 outer sides, 4 hole walls.
    expect(tris).toBe(32);
    expect(tris - 12).toBeLessThanOrEqual(32);
  });
});

describe('CV3-04a §4.6 mesh and budget', () => {
  it('one prism is 12 triangles; ≤ 2 meshes per base run, 1 per wall run; a 4 m run ≤ 400 triangles', () => {
    const room = rectRoom(5, 3);
    const items = [0, 0.8, 1.6, 2.4, 3.2].map((t, i) => m(`m${i}`, 'r', t, 'base', { size: { width: 0.8 } }));
    const r = parts(room, [...items, m('u', 'w', 0, 'wall')], [run('r', 'w0'), run('w', 'w0', { kind: 'WALL', cornice: { height: 0.06, finish: 'white-matt' } })]);
    const base = runPartsToMeshData(partsOfRun(r, 'r'));
    expect([...base.keys()]).toEqual(['worktop:worktop.white-stone', 'plinth:front.white-matt']);
    expect([...base.values()].reduce((n, mesh) => n + mesh.indices.length / 3, 0)).toBeLessThanOrEqual(400);
    expect(runPartsToMeshData(partsOfRun(r, 'w')).size).toBe(1);
    for (const p of partsOfRun(r, 'r')) expect(runPartMesh(p).indices.length / 3).toBe(12);
    for (const mesh of base.values()) expect([...mesh.positions].every(Number.isFinite)).toBe(true);
  });
});

describe('CV3-04a §6 RUN_PART_INVALID (S, M3)', () => {
  const room = rectRoom(4, 3);
  const issuesOf = (runs: KitchenRun[], stored?: SceneDocument, templates = CATALOG) => {
    const scene = kitchen(room, [m('a', 'r', 0), m('u', 'w', 0, 'wall')], runs);
    const baseline = stored ? customFurnitureBaselineOf(stored, templates) : undefined;
    return validateScene(room, scene, lineDims, { skipWalkway: true, templates, ...(baseline ? { previousCustomFurniture: baseline } : {}) })
      .issues.filter((i) => i.code === 'RUN_PART_INVALID')
      .map((i) => `${i.severity}:${i.details!.reason}:${i.details!.field}:${i.details!.id}`);
  };
  const plinth = { height: 0.1, recess: 0.05, finish: 'white-matt' };

  it('every reason, on visible ids only', () => {
    expect(issuesOf([run('r', 'w0', { plinth, worktop: { finish: 'oak' } }), run('w', 'w0', { kind: 'WALL', cornice: { height: 0.06, finish: 'walnut' } })])).toEqual([]);
    expect(issuesOf([
      run('r', 'w0', { cornice: { height: 0.06, finish: 'white-matt' }, worktop: { finish: 'marble' }, plinth: { ...plinth, finish: 'oak' } }),
      run('w', 'w0', { kind: 'WALL', plinth, worktop: { finish: 'oak' }, cornice: { height: 0.06, finish: 'gold' } }),
    ])).toEqual([
      'BLOCK:unknown-finish:plinth:oak', 'BLOCK:unknown-finish:worktop:marble', 'BLOCK:cornice-on-base:cornice:white-matt',
      'BLOCK:plinth-on-wall:plinth:white-matt', 'BLOCK:worktop-on-wall:worktop:oak', 'BLOCK:unknown-finish:cornice:gold',
    ]);
  });

  it('a stored hidden finish is a WARNING; a switch to another bad id is a BLOCK; no finish check without the line reads', () => {
    const hidden = lineCatalog({ lineOptions: { ...LINE.options, worktop: LINE.options.worktop.map((o) => (o.id === 'oak' || o.id === 'grey-concrete' ? { ...o, hidden: true } : o)) } });
    const stored = kitchen(room, [m('a', 'r', 0), m('u', 'w', 0, 'wall')], [run('r', 'w0', { worktop: { finish: 'oak' } })]);
    expect(issuesOf([run('r', 'w0', { worktop: { finish: 'oak' } })], stored, hidden)).toEqual(['WARNING:unknown-finish:worktop:oak']);
    expect(issuesOf([run('r', 'w0', { worktop: { finish: 'grey-concrete' } })], stored, hidden)).toEqual(['BLOCK:unknown-finish:worktop:grey-concrete']);
    expect(issuesOf([run('r', 'w0', { worktop: { finish: 'oak' } })], undefined, hidden)).toEqual(['BLOCK:unknown-finish:worktop:oak']);
    const unknown = lineCatalog({ lineCarcassKnown: false });
    expect(issuesOf([run('r', 'w0', { worktop: { finish: 'marble' } }), run('w', 'w0', { kind: 'WALL', plinth })], undefined, unknown)).toEqual([
      'BLOCK:plinth-on-wall:plinth:white-matt',
    ]);
  });
});

describe('CV3-04a finishes and defaults (§3)', () => {
  const room = rectRoom(4, 3);
  it('the run worktop finish; else the first visible option; plinth from the run or the first member front', () => {
    const look = (r: RunPartsResult, role: RunPart['role']) => partsOfRun(r, 'r', role).map((p) => `${p.finishId}:${p.materialKey}:${p.grainAlongLength}`)[0];
    const oak = parts(room, [m('a', 'r', 0)], [run('r', 'w0', { worktop: { finish: 'oak' }, plinth: { height: 0.1, recess: 0.05, finish: 'anthracite-matt' } })]);
    expect(look(oak, 'WORKTOP')).toBe('oak:worktop.oak:true');
    expect(look(oak, 'PLINTH')).toBe('anthracite-matt:front.anthracite-matt:null');
    const defaults = parts(room, [m('a', 'r', 0, 'base', { config: { ...m('a', 'r', 0).config!, frontFinish: 'walnut' } })], [run('r', 'w0')]);
    expect(look(defaults, 'WORKTOP')).toBe('white-stone:worktop.white-stone:null');
    expect(look(defaults, 'PLINTH')).toBe('walnut:front.walnut:true');
    const noOptions = partsOf(room, kitchen(room, [m('a', 'r', 0)], [run('r', 'w0')]), lineCatalog({ lineOptions: { ...LINE.options, worktop: [] } }));
    expect(look(noOptions, 'WORKTOP')).toBe('null:worktop.white-stone:null');
    expect(look(noOptions, 'PLINTH')).toBe('null:front.white-matt:null');
  });

  it('the plinth recess moves the plinth; its height stays the line plinthH (m5)', () => {
    const r = parts(room, [m('a', 'r', 0)], [run('r', 'w0', { plinth: { height: 0.15, recess: 0.08, finish: 'white-matt' } })]);
    const [p] = partsOfRun(r, 'r', 'PLINTH');
    expect([r4(Math.max(...zs(p!))), r4(p!.y[1])]).toEqual([0.52, 0.1]);
  });
});

describe('CV3-04a properties', () => {
  const ROLE_PIECES = (r: RunPartsResult) => [...r.runs.values()].flatMap((x) => x.parts);
  const inside = (p: Vec2, quad: readonly Vec2[]) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i]!, b = quad[(i + 1) % 4]!;
      const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
      if (Math.abs(cross) < 1e-9) continue;
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) return false;
    }
    return true;
  };

  it('random kitchens: finite, no overlap within a role, every inRun worktop zone covered once, deterministic', () => {
    const r = rng(404);
    const widths = [0.3, 0.4, 0.45, 0.5, 0.6, 0.8, 0.9];
    let valid = 0;
    for (let k = 0; k < 200; k++) {
      const deg = [80, 85, 87, 90, 90, 93, 100, 120][Math.floor(r() * 8)]!;
      const room = cornerRoom(deg);
      const items: PlacedItem[] = [];
      const lCorner = deg === 90 && r() < 0.4;
      let t = lCorner ? 0.9 : 0.05 + r() * 0.3;
      if (lCorner) items.push(m('qL', 'q', 0, 'cornerL'));
      for (let i = 0; t < 3.0 && i < 5; i++) {
        const w = widths[Math.floor(r() * widths.length)]!;
        items.push(m(`q${i}`, 'q', t, r() < 0.15 ? 'tall' : 'base', { size: { width: w } }));
        t += w + (r() < 0.3 ? Math.round(r() * 8) / 100 : 0);
      }
      t = 0.6 + Math.round(r() * 30) / 100 + (lCorner ? 0.3 : 0);
      for (let i = 0; t < 3.2 && i < 5; i++) {
        const w = widths[Math.floor(r() * widths.length)]!;
        items.push(m(`p${i}`, 'p', t, 'base', { size: { width: w } }));
        t += w;
      }
      const runs = [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })];
      const scene = kitchen(room, items, runs);
      const res = partsOf(room, scene);
      const again = partsOf(room, scene);
      expect(JSON.stringify([...again.runs], (_k, v) => (v instanceof Map ? [...v] : v))).toBe(JSON.stringify([...res.runs], (_k, v) => (v instanceof Map ? [...v] : v)));
      const all = ROLE_PIECES(res);
      for (const p of all) expect([...p.quad.flat(), ...p.y, ...p.sizeMm].every(Number.isFinite), `${deg} ${p.key}`).toBe(true);
      // Overlap and coverage hold for buildable kitchens: modules that collide (a BLOCK or ITEM_OVERLAP) are skipped.
      const checked = validateScene(room, scene, lineDims, { skipWalkway: true, templates: CATALOG }).issues;
      if (checked.some((i) => i.severity === 'BLOCK' || i.code === 'ITEM_OVERLAP')) continue;
      valid++;
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++) {
          const a = all[i]!, b = all[j]!;
          if (a.role !== b.role || Math.min(a.y[1], b.y[1]) - Math.max(a.y[0], b.y[0]) <= 1e-4) continue;
          expect(convexPolygonsOverlap(a.quad, b.quad, 1e-4), `${deg}° ${a.key} × ${b.key}`).toBe(false);
        }
      const worktops = all.filter((p) => p.role === 'WORKTOP');
      for (const id of res.inRun) {
        const it = res.scene.items.find((i) => i.id === id)!;
        if (it.productId === 'tall') continue;
        const c = it.config!;
        const s = Math.sin(it.rotationY), co = Math.cos(it.rotationY);
        // A point inside the member's worktop zone (leg A of an L).
        const lx = 0, lz = it.productId === 'cornerL' ? -c.depth / 2 + 0.3 : 0;
        const point: Vec2 = [it.position.x + lx * co + lz * s, it.position.z - lx * s + lz * co];
        expect(worktops.filter((p) => inside(point, p.quad)).length, `${deg}° ${id}`).toBe(1);
      }
    }
    expect(valid).toBeGreaterThan(60);
  });
});
