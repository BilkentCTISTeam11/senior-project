import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE, blueprintFromDraft, buildBlueprint } from '@keyif/scene-engine/blueprint';
import { describe, expect, it } from 'vitest';
import { bar, box, built, p, parallelCushion, ring, slab, stringChair } from './checks.testutil.js';
import { INTERSECT_TOLERANCE, JOINT_EMBED_MAX, checkPartsIntersect, sharedThickness } from './intersect.js';
import { BAR_RADIUS_MAX, pieceDistance, solidsOf } from './solids.js';
import { CONTACT_TOLERANCE, LYING_REACH, checkPartFloats } from './support.js';

const TABLE = { width: 1.2, depth: 0.8, height: 0.75 };
const ROOM = { width: 1, depth: 0.6, height: 1 };
/** A top on four round legs; `legTop` is where the legs end, `top` the top's underside and upper face. */
const table = (legTop: number, top: [number, number] = [710, 750], radius = 25) =>
  built({ boxes: [box('top', p(0, top[0], 0), p(1200, top[1], 800), { role: 'top' })], cylinders: [bar('leg', p(60, 0, 60), p(60, legTop, 60), radius, { mirror: 'xz', material: 'wood' })] }, TABLE);
const wardrobe = (bodyDepth = 582) => {
  const draft = { ...BLUEPRINT_EXAMPLE_DRAFT, boxes: BLUEPRINT_EXAMPLE_DRAFT.boxes.map((b) => (b.id === 'body' ? { ...b, max: { ...b.max, z: bodyDepth } } : b)) };
  const blueprint = blueprintFromDraft(draft, BLUEPRINT_EXAMPLE_SIZE).blueprint!;
  return { blueprint, ...buildBlueprint(blueprint, BLUEPRINT_EXAMPLE_SIZE) };
};

describe('solids: the built primitives as distances', () => {
  it('measures a box, a bar and a domed slab from the builder\'s own instances', () => {
    const made = built({ boxes: [box('a', p(100, 0, 100), p(300, 200, 300))], cylinders: [bar('b', p(600, 0, 300), p(600, 400, 300), 10)], panels: [slab('c', null, p(500, 700, 300), p(0, 1, 0), 200, 40, { fill: { kind: 'solid', layout: 'parallel', count: 0, cordRadius: 0, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 20, hubOpen: false } })] }, ROOM);
    const [a, b, c] = solidsOf(made.instances);
    // Engine coordinates: the floor centre is the origin, so the box spans x -0.4..-0.2.
    expect(pieceDistance(a!.pieces[0]!, [-0.3, 0.1, -0.1]).d).toBeCloseTo(-0.1, 9);
    expect(pieceDistance(a!.pieces[0]!, [-0.15, 0.1, -0.1])).toEqual({ d: expect.closeTo(0.05, 9), flat: true });
    expect(pieceDistance(b!.pieces[0]!, [0.13, 0.2, 0]).d).toBeCloseTo(0.02, 9);
    expect(pieceDistance(b!.pieces[0]!, [0.1, 0.45, 0])).toEqual({ d: expect.closeTo(0.05, 9), flat: true });
    // The slab is 20 mm either side of its plane and bulges 20 mm more at the centre, nothing at the rim.
    expect(pieceDistance(c!.pieces[0]!, [0, 0.75, 0]).d).toBeCloseTo(0.01, 9);
    expect(pieceDistance(c!.pieces[0]!, [0.2, 0.73, 0]).d).toBeCloseTo(0.01, 6);
    expect(b!.bar).toBe(true);
    expect([a!.bar, c!.bar]).toEqual([false, false]);
    expect(BAR_RADIUS_MAX).toBe(0.015);
  });

  it('finds how thick the shared volume of a slanted slab and a box is', () => {
    const made = built({ boxes: [box('a', p(0, 0, 0), p(1000, 300, 600))], panels: [slab('c', null, p(500, 310, 300), p(0, 1, 0), 200, 40)] }, ROOM);
    const [a, c] = solidsOf(made.instances);
    // The slab's lower face is 10 mm under the box's top.
    const shared = sharedThickness(a!.pieces[0]!, c!.pieces[0]!);
    expect(shared.thickness).toBeCloseTo(0.01, 4);
    expect(shared.at[1]).toBeCloseTo(0.295, 3);
  });
});

describe('PARTS_INTERSECT', () => {
  it('passes a wardrobe, a table and a string chair whose parts only touch', () => {
    const closet = wardrobe();
    expect(closet.issues).toEqual([]);
    expect(checkPartsIntersect(closet.instances, closet.blueprint)).toMatchObject({ count: 0, pairs: [], toleranceMm: 3 });
    const desk = table(710);
    expect(checkPartsIntersect(desk.instances, desk.blueprint).count).toBe(0);
    const chair = stringChair(0, 'seat');
    expect(checkPartsIntersect(chair.instances, chair.blueprint)).toMatchObject({ count: 0 });
  });

  it('excludes by rule what is made to meet: a weld, an end let in, a front set in, a ring\'s panel, a resting cushion', () => {
    // A weld: two thin bars through each other.
    const welded = built({ cylinders: [bar('a', p(100, 0, 300), p(900, 600, 300), 10), bar('b', p(900, 0, 300), p(100, 600, 300), 10)] }, ROOM);
    expect(checkPartsIntersect(welded.instances, welded.blueprint).count).toBe(0);
    // An end let in: the legs end 20 mm inside the top, then at its upper face.
    for (const legTop of [730, 750]) expect(checkPartsIntersect(table(legTop).instances, table(legTop).blueprint).count).toBe(0);
    // A splayed leg that ends on the top's underside: its tilted cap has an edge a few millimetres in the top.
    const splayed = built({ boxes: [box('top', p(0, 710, 0), p(1200, 750, 800), { role: 'top' })], cylinders: [bar('leg', p(15, 0, 15), p(140, 710, 110), 22, { mirror: 'xz', material: 'wood', radiusFrom: 14 })] }, TABLE);
    expect(checkPartsIntersect(splayed.instances, splayed.blueprint)).toMatchObject({ count: 0, measured: 4 });
    // A board let 8 mm into a board (a housed shelf).
    const housed = built({ boxes: [box('side', p(100, 0, 0), p(118, 900, 500)), box('shelf', p(110, 400, 0), p(800, 418, 500), { role: 'shelf' })] }, ROOM);
    expect(checkPartsIntersect(housed.instances, housed.blueprint).count).toBe(0);
    // Fronts set flush into a carcass drawn to its full depth: wholly inside it and at its face.
    const flush = wardrobe(600);
    expect(checkPartsIntersect(flush.instances, flush.blueprint).count).toBe(0);
    // A ring's panel (cords that end in the hoop's tube, a cushion in its rounded edge) and a cushion on the cords.
    const chair = stringChair(80, 'seat');
    const cords = chair.instances.filter((i) => i.kind === 'frustum' && i.part === 'seat');
    expect(cords.length).toBe(48);
    expect(checkPartsIntersect(chair.instances, chair.blueprint).count).toBe(0);
  });

  it('reports the pair, the depth and the place of parts that pass through each other', () => {
    // A shelf through a side panel and out the other side.
    const crossed = built({ boxes: [box('side', p(100, 0, 0), p(118, 900, 500)), box('shelf', p(50, 400, 0), p(800, 418, 500), { role: 'shelf' })] }, ROOM);
    expect(checkPartsIntersect(crossed.instances, crossed.blueprint)).toMatchObject({ count: 1, pairs: [{ a: 'side', b: 'shelf', kind: 'CROSSES', depthMm: 18, at: [-391, 409, -50], primitives: 1 }] });
    // A leg that goes up through a shelf and stands out above it.
    const pierced = built({ boxes: [box('shelf', p(0, 600, 0), p(1200, 640, 800), { role: 'shelf' }), box('foot', p(0, 0, 0), p(1200, 30, 800))], cylinders: [bar('post', p(600, 30, 400), p(600, 750, 400), 12)] }, TABLE);
    const found = checkPartsIntersect(pierced.instances, pierced.blueprint);
    expect(found.pairs).toMatchObject([{ a: 'shelf', b: 'post', kind: 'PIERCES', primitives: 1 }]);
    // The post's side lies up to half the shelf's 40 mm under its faces, at the shelf's height.
    expect(found.pairs[0]!.depthMm).toBeGreaterThan(18.5);
    expect(found.pairs[0]!.depthMm).toBeLessThanOrEqual(20);
    expect(Math.abs(found.pairs[0]!.at[1] - 620)).toBeLessThan(3);
    // A cushion drawn 120 mm down in the bowl with nothing that lays it on the cords: the cords go through it.
    const sunk = stringChair(-120, null);
    const cut = checkPartsIntersect(sunk.instances, sunk.blueprint);
    expect(cut.count).toBeGreaterThanOrEqual(1);
    expect(cut.pairs.every((pair) => pair.a === 'seat' || pair.b === 'seat')).toBe(true);
    expect(cut.pairs[0]!.depthMm).toBeGreaterThan(10);
    expect(cut.pairs[0]!.primitives).toBeGreaterThan(10);
    // A hoop that runs through a post, and a thick ring (a cushion's edge, no bar) through the same post.
    for (const tube of [12, 25]) {
      const hooped = built({ boxes: [box('post', p(470, 0, 20), p(530, 900, 80))], rings: [ring('hoop', p(500, 500, 300), p(0, 1, 0), 250, tube)] }, ROOM);
      const through = checkPartsIntersect(hooped.instances, hooped.blueprint);
      expect(through.pairs).toMatchObject([{ a: 'post', b: 'hoop', kind: 'PIERCES' }]);
      expect(through.pairs[0]!.depthMm).toBeGreaterThan(tube - 1);
      expect(Math.abs(through.pairs[0]!.at[1] - 500)).toBeLessThanOrEqual(tube);
    }
    // A small box wholly inside a solid one, nowhere near its surface: it cannot be seen.
    const hidden = built({ boxes: [box('body', p(0, 0, 0), p(1000, 900, 600)), box('lost', p(400, 400, 200), p(600, 500, 400))] }, ROOM);
    expect(checkPartsIntersect(hidden.instances, hidden.blueprint).pairs).toMatchObject([{ a: 'body', b: 'lost', kind: 'SWALLOWED', depthMm: 100 }]);
  });

  it('measures oriented volumes, not their bounding boxes', () => {
    // A slab tilted 45° and a bar that runs along it: 60 mm off its middle plane the two are 43 mm apart although the
    // bar lies inside the slab's bounding box; 12 mm off, the bar's side is 5 mm in the slab.
    const tilted = (off: number) => {
      const k = off * Math.SQRT1_2;
      return built({ cylinders: [bar('rod', p(400 + k + 177, 400 + k - 177, 300), p(400 + k - 177, 400 + k + 177, 300), 7)], panels: [slab('board', null, p(400, 400, 300), p(1, 1, 0), 200, 20)] }, ROOM);
    };
    const clear = tilted(60);
    expect(checkPartsIntersect(clear.instances, clear.blueprint)).toMatchObject({ count: 0, measured: 1 });
    const cutting = tilted(12);
    const found = checkPartsIntersect(cutting.instances, cutting.blueprint);
    expect(found.pairs).toMatchObject([{ a: 'rod', b: 'board', kind: 'CUTS' }]);
    expect(found.pairs[0]!.depthMm).toBeGreaterThan(4);
    expect(found.pairs[0]!.depthMm).toBeLessThan(6);
  });

  it('holds its tolerances at the boundary: 3 mm of overlap touches, a joint is 60 mm deep at most', () => {
    expect([INTERSECT_TOLERANCE, JOINT_EMBED_MAX]).toEqual([0.003, 0.06]);
    const overlapping = (by: number) => built({ boxes: [box('a', p(100, 100, 100), p(500, 400, 500)), box('b', p(300, 400 - by, 200), p(800, 800, 300))] }, ROOM);
    expect(checkPartsIntersect(overlapping(3).instances, overlapping(3).blueprint).count).toBe(0);
    expect(checkPartsIntersect(overlapping(4).instances, overlapping(4).blueprint).pairs).toMatchObject([{ a: 'a', b: 'b', kind: 'CROSSES', depthMm: 4 }]);
    // A board let into a board: 60 mm is a joint, 61 mm is not.
    const let_in = (by: number) => built({ boxes: [box('side', p(100, 0, 0), p(200, 900, 500)), box('shelf', p(200 - by, 400, 0), p(800, 418, 500), { role: 'shelf' })] }, ROOM);
    expect(checkPartsIntersect(let_in(60).instances, let_in(60).blueprint).count).toBe(0);
    expect(checkPartsIntersect(let_in(61).instances, let_in(61).blueprint).pairs).toMatchObject([{ kind: 'CROSSES', depthMm: 18 }]);
    // A leg in a thick top: 55 mm in is a joint, 65 mm in is the leg through the top.
    expect(checkPartsIntersect(table(705, [650, 750]).instances, table(705, [650, 750]).blueprint).count).toBe(0);
    expect(checkPartsIntersect(table(715, [650, 750]).instances, table(715, [650, 750]).blueprint).pairs).toMatchObject([{ a: 'top', b: 'leg', kind: 'PIERCES', primitives: 4 }]);
  });

  it('has nothing to say about a model with no parts or one part', () => {
    expect(checkPartsIntersect([], { panels: [] })).toEqual({ measured: 0, pairs: [], count: 0, toleranceMm: 3 });
    const one = built({ boxes: [box('a', p(0, 0, 0), p(500, 500, 500))] }, ROOM);
    expect(checkPartsIntersect(one.instances, one.blueprint)).toMatchObject({ measured: 0, count: 0 });
  });
});

describe('PART_FLOATS', () => {
  it('passes a wardrobe and a table: every part touches the floor or a part that does', () => {
    const closet = wardrobe();
    expect(checkPartFloats(closet.instances, closet.blueprint)).toMatchObject({ count: 0, floating: [], lying: [], toleranceMm: 5, lyingReachMm: 30 });
    const desk = table(710);
    expect(checkPartFloats(desk.instances, desk.blueprint)).toMatchObject({ bodies: 2, count: 0, lying: [] });
  });

  it('the floating cushion: fails as the old builder laid it, passes as the builder lays it now', () => {
    // Now (`restsOn`, turned onto the cords under its rim): it lies on the cords all round its centre.
    const now = stringChair(80, 'seat');
    const resting = checkPartFloats(now.instances, now.blueprint);
    expect(resting.floating).toEqual([]);
    expect(resting.lying).toEqual([{ parts: ['rim', 'cushion'], on: 'seat', offMm: expect.any(Number), hoverMm: expect.any(Number) }]);
    expect(resting.lying[0]!.hoverMm).toBeLessThan(LYING_REACH * 1000);
    // Before 5cafebb6: parallel to the hoop and lowered until it touched. It touches the steep side of the lopsided
    // bowl and hangs free over the rest: its centre stands far outside what it lies on.
    const before = checkPartFloats(parallelCushion(now), now.blueprint);
    expect(before.count).toBe(1);
    expect(before.floating[0]).toMatchObject({ parts: ['rim', 'cushion'], kind: 'ONE_SIDED', nearest: 'seat' });
    // Its far side hangs clear of the cords by more than a rigid cushion's fit can explain.
    expect(before.floating[0]!.gapMm).toBeGreaterThan(50);
    expect(before.lying[0]!.hoverMm).toBe(before.floating[0]!.gapMm);
    // Before `restsOn` at all: where the draft put it, 80 mm above the hoop. Nothing holds it.
    const drawn = stringChair(80, null);
    const loose = checkPartFloats(drawn.instances, drawn.blueprint);
    expect(loose.floating).toMatchObject([{ parts: ['rim', 'cushion'], kind: 'NO_SUPPORT', contacts: 0 }]);
    expect(loose.floating[0]!.gapMm).toBeGreaterThan(20);
  });

  it('a part with nothing under it or touching it floats, and says how far from what', () => {
    const hovering = built({ boxes: [box('base', p(0, 0, 0), p(1000, 300, 600)), box('shelf', p(200, 340, 100), p(800, 360, 500), { role: 'shelf' })] }, ROOM);
    expect(checkPartFloats(hovering.instances, hovering.blueprint)).toMatchObject({ bodies: 2, count: 1, floating: [{ parts: ['shelf'], kind: 'NO_SUPPORT', gapMm: 40, nearest: 'base', contacts: 0 }] });
    // Two parts that touch each other and nothing else float together.
    const pair = built({ boxes: [box('base', p(0, 0, 0), p(1000, 300, 600)), box('a', p(200, 500, 100), p(500, 600, 500)), box('b', p(500, 500, 100), p(800, 600, 500))] }, ROOM);
    expect(checkPartFloats(pair.instances, pair.blueprint).floating.map((f) => [f.parts[0], f.kind, f.gapMm])).toEqual([['a', 'NO_SUPPORT', 200], ['b', 'NO_SUPPORT', 200]]);
  });

  it('a shelf that lies on a rail at each end is balanced: held, though nothing is under its middle', () => {
    // A board between two upright round posts, 25 mm thick (no bars, so no weld): it only lies against them.
    const SHELF = { width: 0.636, depth: 0.341, height: 1.779 };
    const between = (rails: Record<string, unknown>, z = 125) => built({ boxes: [box('shelf', p(50, 500, 0), p(586, 520, 250), { role: 'shelf' })], cylinders: [bar('rail', p(25, 0, z), p(25, 1779, z), 25, { material: 'wood', ...rails })] }, SHELF);
    const found = checkPartFloats(between({ mirror: 'x' }).instances, between({ mirror: 'x' }).blueprint);
    expect(found).toMatchObject({ count: 0, floating: [], lying: [{ parts: ['shelf'], on: 'rail', offMm: 0 }] });
    // Its middle is far from anything: cradled it is not, balanced it is.
    expect(found.lying[0]!.hoverMm).toBeGreaterThan(150);
    // With one post it lies on one end only.
    const one = between({});
    expect(checkPartFloats(one.instances, one.blueprint).floating).toMatchObject([{ parts: ['shelf'], kind: 'ONE_SIDED', nearest: 'rail' }]);
    // With both posts at its front corners its centre stands 100 mm behind what it touches: it would tip.
    const front = between({ mirror: 'x' }, 235);
    const tipping = checkPartFloats(front.instances, front.blueprint);
    expect(tipping.floating).toMatchObject([{ parts: ['shelf'], kind: 'ONE_SIDED' }]);
    expect(tipping.lying[0]!.offMm).toBeGreaterThan(80);
  });

  it('a round thing that lies half off what carries it is one-sided; over it, it is held', () => {
    // A domed pad on a box: its lowest point, the middle of its underside, lies on the box's top.
    const on = (x: number) => built({ boxes: [box('base', p(0, 0, 0), p(500, 300, 600))], panels: [slab('pad', null, p(x, 345, 300), p(0, 1, 0), 150, 40, { fill: { kind: 'solid', layout: 'parallel', count: 0, cordRadius: 0, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 25, hubOpen: false } })] }, ROOM);
    expect(checkPartFloats(on(250).instances, on(250).blueprint)).toMatchObject({ count: 0, lying: [{ parts: ['pad'], on: 'base', offMm: 0 }] });
    // Its centre 60 mm past the box's edge: it still touches the edge (4 mm under its dome there), but its far side has nothing near.
    const off = checkPartFloats(on(560).instances, on(560).blueprint);
    expect(off.floating).toMatchObject([{ parts: ['pad'], kind: 'ONE_SIDED', nearest: 'base' }]);
    // 60 mm from its centre to the edge, and one step of the surface sampling at most on top.
    expect(off.floating[0]!.gapMm).toBeGreaterThan(55);
    expect(off.floating[0]!.gapMm).toBeLessThan(75);
    // 10 mm past the edge every side of it still has the box within reach: held.
    expect(checkPartFloats(on(510).instances, on(510).blueprint).count).toBe(0);
    // Wholly beside the box, with its rim 25 mm above it: it touches nothing.
    expect(checkPartFloats(on(640).instances, on(640).blueprint).floating).toMatchObject([{ parts: ['pad'], kind: 'NO_SUPPORT' }]);
  });

  it('holds its tolerance at the boundary: 5 mm apart touches, 6 mm does not', () => {
    expect([CONTACT_TOLERANCE, LYING_REACH]).toEqual([0.005, 0.03]);
    const gap = (by: number) => built({ boxes: [box('base', p(0, 0, 0), p(1000, 300, 600)), box('shelf', p(200, 300 + by, 100), p(800, 340 + by, 500), { role: 'shelf' })] }, ROOM);
    expect(checkPartFloats(gap(5).instances, gap(5).blueprint).count).toBe(0);
    expect(checkPartFloats(gap(6).instances, gap(6).blueprint).floating).toMatchObject([{ parts: ['shelf'], kind: 'NO_SUPPORT', gapMm: 6, nearest: 'base' }]);
    // The floor counts the same way.
    const apart = (by: number) => built({ boxes: [box('base', p(0, 0, 0), p(1000, 300, 500)), box('block', p(200, by, 600), p(800, 100, 700))] }, { ...ROOM, depth: 1.2 });
    expect(checkPartFloats(apart(5).instances, apart(5).blueprint).count).toBe(0);
    expect(checkPartFloats(apart(6).instances, apart(6).blueprint).floating).toMatchObject([{ parts: ['block'], kind: 'NO_SUPPORT', gapMm: 6, nearest: 'FLOOR' }]);
  });

  it('has nothing to say about a model with no parts', () => {
    expect(checkPartFloats([], { panels: [] })).toEqual({ bodies: 0, floating: [], count: 0, lying: [], toleranceMm: 5, lyingReachMm: 30 });
  });
});
