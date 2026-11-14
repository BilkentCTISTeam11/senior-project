import { describe, expect, it } from 'vitest';
import { barsToCylinders, checkConnections, countProblems, DEFAULT_BEND, deviationFromLine, fitArmToLine, lineToSegment, draftGeometry, fillet, frameAnswerOf, frameStyle, hoopLandmarks, hoopOf, hubLandmarks, landmarkMapSvg, rectangleCorners, replaceFrame, resolvePoint, ringGeomOf, ringPoint, scanLandmarks, statedCountsOf, type FrameBar, type Landmark, type RingGeom, type ScanMeasureJson } from './frame';
// The frame check is a spike-only task (OC-10a spec, "Stays spike-only"); its schema and text are still tested here beside the frame's.
import { FRAME_CHECK_SCHEMA, frameCheckTask } from '../../test/live/capture/spike-prompts';
import { FRAME_SCHEMA, frameFixTask, frameTask, type ProductFacts } from './prompts';

/**
 * OC-11: the frame layer of the capture spike's frame mode: landmarks, points written as a landmark plus an offset,
 * bars turned into cylinders and put in a draft in place of its frame. No network.
 */
const BOX = { width: 820, depth: 700, height: 800 };
const repeat = { count: 1, step: { x: 0, y: 0, z: 0 } };
/** The shape of the stored v3 chair: a rope hoop (role frame, but rope), a metal frame, cords and a cushion. */
const DRAFT = {
  summary: 'hoop chair',
  shapeClass: 'seating',
  materials: [
    { id: 'rope', preset: 'fabric', color: '#a39a8d', sample: null, swatch: null },
    { id: 'frame', preset: 'metal_painted', color: '#26282a', sample: null, swatch: null },
  ],
  boxes: [{ id: 'foot_plate', role: 'leg', min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 5, z: 10 }, bevel: 0, material: 'frame', mirror: 'none', repeat, photo: false }],
  cylinders: [
    { id: 'back_leg', role: 'leg', section: 'round', from: { x: 75, y: 0, z: 70 }, to: { x: 170, y: 240, z: 240 }, radiusFrom: 7, radiusTo: 7, material: 'frame', mirror: 'x', repeat },
    { id: 'side_rail', role: 'frame', section: 'round', from: { x: 123, y: 120, z: 155 }, to: { x: 138, y: 120, z: 641 }, radiusFrom: 6, radiusTo: 6, material: 'frame', mirror: 'x', repeat },
    { id: 'rope_post', role: 'frame', section: 'round', from: { x: 400, y: 300, z: 300 }, to: { x: 400, y: 400, z: 300 }, radiusFrom: 7, radiusTo: 7, material: 'rope', mirror: 'none', repeat },
  ],
  fronts: [],
  rings: [
    { id: 'hoop', role: 'frame', centre: { x: 410, y: 544, z: 340 }, normal: { x: 0, y: 766, z: 643 }, radius: 395, tube: 15, ellipse: 0.95, arcStart: 0, arcEnd: 360, material: 'rope', mirror: 'none', repeat },
    { id: 'cushion_rim', role: 'cushion', centre: { x: 410, y: 454, z: 447 }, normal: { x: 0, y: 766, z: 643 }, radius: 185, tube: 25, ellipse: 1, arcStart: 0, arcEnd: 360, material: 'rope', mirror: 'none', repeat },
  ],
  panels: [
    {
      id: 'seat_cords', role: 'panel', ring: 'hoop', centre: { x: 410, y: 544, z: 340 }, normal: { x: 0, y: 766, z: 643 }, halfWidth: 395, halfHeight: 375, thickness: 0,
      fill: { kind: 'cords', layout: 'radial', count: 56, cordRadius: 3, angle: 0, hub: 157, sag: 260, hubRadius: 35, dome: 0, hubOpen: true },
      restsOn: null, material: 'rope', mirror: 'none', repeat,
    },
  ],
  frontPhoto: null,
  uncertain: [],
};

const table = new Map([['F1', { x: 695, y: 0, z: 679 }], ['hoop.back-top', { x: 410, y: 785, z: 53 }]]);

describe('OC-11 landmarks on the hoop', () => {
  it('takes the largest ring as the hoop and names its points as the engine draws the ring', () => {
    const hoop = hoopOf(DRAFT)!;
    expect(hoop.id).toBe('hoop');
    const marks = new Map(hoopLandmarks(ringGeomOf(hoop, 15)!).map((l) => [l.name, l]));
    // Tilted back: the top is high and at the back, the bottom low and at the front, left and right at the centre's height.
    expect(marks.get('hoop.back-top')).toMatchObject({ x: 410, y: 785, z: 53 });
    expect(marks.get('hoop.front-bottom')).toMatchObject({ x: 410, y: 303, z: 627 });
    expect(marks.get('hoop.left')).toMatchObject({ x: 15, y: 544, z: 340 });
    expect(marks.get('hoop.right')).toMatchObject({ x: 805, y: 544, z: 340 });
    expect(marks.has('hoop@30') && marks.has('hoop@330') && marks.has('hoop.centre')).toBe(true);
    // The oval's half extent along its top is radius × ellipse.
    const top = ringPoint(hoop, 90);
    expect(Math.hypot(top.y - 544, top.z - 340)).toBeCloseTo(395 * 0.95, 6);
  });

  it('finds the hoop and the hub where the engine builds them', () => {
    const geometry = draftGeometry(DRAFT, BOX);
    expect(geometry.notes).toEqual([]);
    expect(geometry.hoop).toMatchObject({ radius: 395, tube: 15 });
    expect(geometry.hoop!.radiusV).toBeCloseTo(375.25, 6);
    // The cords meet 157 mm down the tilted plane from its centre and hang 260 mm below it: centre + hy·v − sag·n.
    const hub = geometry.hub!;
    expect(hub.radius).toBeCloseTo(35, 6);
    expect(hub.centre.x).toBeCloseTo(410, 6);
    expect(Math.round(hub.centre.y)).toBe(244);
    expect(Math.round(hub.centre.z)).toBe(293);
    const marks = new Map(hubLandmarks(hub).map((l) => [l.name, l]));
    expect(marks.get('hub')).toMatchObject({ x: 410, y: 244, z: 293 });
    expect(marks.get('hub')!.what).toMatch(/nothing ends here/);
    expect(marks.get('hubring@0')).toMatchObject({ x: 445, y: 244, z: 293 });
    expect(marks.get('hubring@180')).toMatchObject({ x: 375, y: 244, z: 293 });
    expect(marks.get('hubring@270')!.y).toBeLessThan(244);
    expect([...marks.keys()].filter((name) => name.startsWith('hubring@'))).toHaveLength(12);
    expect(draftGeometry({ materials: [] }, BOX)).toMatchObject({ hoop: null, hub: null });
  });
});

describe('OC-11 landmarks from the scan', () => {
  const measure: ScanMeasureJson = {
    alignment: { yawDeg: 2, symmetry: 0.5, topZmm: -274, method: '' },
    scanSize: { x: 805, y: 790, z: 728 },
    declared: { x: 820, y: 800, z: 700 },
    feet: [
      { id: 'F1', x: 702, y: 0, z: 662, sizeX: 12, sizeZ: 14, count: 82 },
      { id: 'F2', x: 399, y: 0, z: 96, sizeX: 8, sizeZ: 10, count: 74 },
      { id: 'F3', x: 133, y: 0, z: 696, sizeX: 0, sizeZ: 0, count: 0, extrapolated: true },
    ],
    slices: [
      { y: 40, clusters: [{ id: 'S40.1', x: 399, y: 40, z: 120, sizeX: 8, sizeZ: 9, count: 26 }, { id: 'S40.2', x: 145, y: 40, z: 670, sizeX: 1, sizeZ: 2, count: 24 }, { id: 'S40.3', x: 693, y: 40, z: 644, sizeX: 10, sizeZ: 7, count: 20 }] },
      { y: 80, clusters: [{ id: 'S80.1', x: 398, y: 80, z: 156, sizeX: 21, sizeZ: 28, count: 50 }, { id: 'S80.2', x: 680, y: 80, z: 619, sizeX: 8, sizeZ: 8, count: 24 }] },
      { y: 120, clusters: [{ id: 'S120.1', x: 397, y: 120, z: 230, sizeX: 126, sizeZ: 127, count: 170 }, { id: 'S120.2', x: 661, y: 120, z: 589, sizeX: 15, sizeZ: 24, count: 44 }] },
      { y: 160, clusters: [{ id: 'S160.1', x: 404, y: 160, z: 198, sizeX: 4, sizeZ: 10, count: 22 }, { id: 'S160.2', x: 600, y: 160, z: 300, sizeX: 4, sizeZ: 4, count: 6 }] },
    ],
  };

  it('puts a foot near the centre plane on it and makes mirrored pairs of the others', () => {
    const scan = scanLandmarks(measure, BOX);
    const feet = new Map(scan.feet.map((f) => [f.name, f]));
    expect(feet.get('F2')).toMatchObject({ x: 410, y: 0, z: 96 });
    expect(feet.get('F1')!.x + feet.get('F3')!.x).toBe(820);
    expect(feet.get('F1')!.z).toBe(feet.get('F3')!.z);
    expect(feet.get('F3')!.what).toMatch(/lost/);
    expect(scan.notes).toHaveLength(2);
  });

  it('traces each leg up from its foot, stepping over one wide cut, and leaves the rest loose', () => {
    const scan = scanLandmarks(measure, BOX);
    const chain = (foot: string) => scan.chains[scan.feet.findIndex((f) => f.name === foot)]!.points.map((p) => p.name.split('.')[1]);
    // The back leg: 40, 80, the wide cut at 120 stepped over, 160.
    expect(chain('F2')).toEqual(['40', '80', '160']);
    expect(chain('F1')).toEqual(['40', '80', '120']);
    expect(chain('F3')).toEqual(['40']);
    expect(scan.dropped).toBe(1);
    expect(scan.loose.map((l) => l.name)).toEqual(['S160.2']);
  });

  // OC-10a part 3a: the worker says whether its feet and slices may be used as landmarks.
  const base = { id: 'B1', x: 410, y: 0, z: 350, sizeX: 600.4, sizeZ: 420, count: 900 };
  it('a file of the older worker (no `landmarksUsable`, no `bases`) is usable and reads exactly as before', () => {
    const scan = scanLandmarks(measure, BOX);
    expect(scan).toMatchObject({ usable: true, blockedBy: [], bases: [], baseCount: 0 });
    expect([scan.feet.length, scan.chains.length, scan.loose.length, scan.dropped, scan.notes.length]).toEqual([3, 3, 1, 1, 2]);
  });
  it('a usable file of the new worker gives the same feet and chains, and its wide floor contacts as bases', () => {
    const legacy = scanLandmarks(measure, BOX);
    const scan = scanLandmarks({
      ...measure, alignment: { ...measure.alignment, trusted: true, facing: 'top-at-back' }, landmarksUsable: true, landmarksBlockedBy: [], bases: [base],
    }, BOX);
    expect({ feet: scan.feet, chains: scan.chains, loose: scan.loose, dropped: scan.dropped, notes: scan.notes })
      .toEqual({ feet: legacy.feet, chains: legacy.chains, loose: legacy.loose, dropped: legacy.dropped, notes: legacy.notes });
    expect(scan).toMatchObject({ usable: true, blockedBy: [], baseCount: 1 });
    expect(scan.bases).toEqual([{ name: 'B1', what: expect.stringMatching(/stands on a base/), x: 410, y: 0, z: 350, sizeX: 600, sizeZ: 420 }]);
  });
  it.each([
    ['YAW_UNTRUSTED', /YAW_UNTRUSTED \(its turn about the up axis cannot be trusted\)/],
    ['FACING_UNDECIDED', /FACING_UNDECIDED \(which side is its front could not be decided\)/],
    ['SIZE_MISMATCH', /SIZE_MISMATCH \(its size does not match the declared size\)/],
  ] as const)('blocked by %s: no feet, no chains, no loose points, no bases, and a note that names the reason', (block, text) => {
    const scan = scanLandmarks({ ...measure, landmarksUsable: false, landmarksBlockedBy: [block], bases: [base] }, BOX);
    expect(scan).toEqual({ feet: [], chains: [], loose: [], dropped: 0, notes: [expect.stringMatching(text)], usable: false, blockedBy: [block], bases: [], baseCount: 1 });
    expect(scan.notes[0]).toMatch(/the frame is unmeasured/);
  });
  it('blocked for several reasons names each; an unknown reason or none still blocks', () => {
    const both = scanLandmarks({ ...measure, landmarksUsable: false, landmarksBlockedBy: ['SIZE_MISMATCH', 'YAW_UNTRUSTED'] }, BOX);
    expect(both.blockedBy).toEqual(['YAW_UNTRUSTED', 'SIZE_MISMATCH']);
    expect(both.notes[0]).toMatch(/YAW_UNTRUSTED.*SIZE_MISMATCH/);
    for (const landmarksBlockedBy of [undefined, [], ['SOMETHING_NEW']]) {
      const scan = scanLandmarks({ ...measure, landmarksUsable: false, landmarksBlockedBy } as unknown as ScanMeasureJson, BOX);
      expect(scan).toMatchObject({ usable: false, blockedBy: [], feet: [], chains: [], loose: [] });
      expect(scan.notes[0]).toMatch(/no reason given/);
    }
  });
});

describe('OC-11 points written as a landmark plus an offset', () => {
  it('resolves a name, a name plus or minus an offset, and says why it cannot', () => {
    expect(resolvePoint('F1', table)).toEqual({ x: 695, y: 0, z: 679 });
    expect(resolvePoint('hoop.back-top + (0, -20, -35)', table)).toEqual({ x: 410, y: 765, z: 18 });
    expect(resolvePoint('hoop.back-top - (0, 20, 3.5)', table)).toEqual({ x: 410, y: 765, z: 49.5 });
    expect(resolvePoint('hoop.back-top-(0,20,0)', table)).toEqual({ x: 410, y: 765, z: 53 });
    expect(resolvePoint('F9', table)).toEqual({ error: expect.stringMatching(/not a landmark/) });
    expect(resolvePoint('(10, 20, 30)', table)).toEqual({ error: expect.stringMatching(/is not a landmark/) });
    expect(resolvePoint('F1 + (1, 2)', table)).toEqual({ error: expect.any(String) });
  });
});

describe('OC-11 bars to cylinders', () => {
  const landmarks: Landmark[] = [
    { name: 'F1', x: 695, y: 0, z: 679, what: '' },
    { name: 'F2', x: 405, y: 0, z: 96, what: '' },
    { name: 'hoop.back-top', x: 410, y: 785, z: 53, what: '' },
    { name: 'hoop.front-bottom', x: 410, y: 303, z: 627, what: '' },
  ];
  const style = { material: 'frame', radius: 7 };

  it('builds a bent bar as one cylinder per straight piece, sharing its bends, legs where it reaches the floor', () => {
    const built = barsToCylinders(
      {
        joints: [{ id: 'knee', at: 'F2 + (0, 230, 130)' }],
        bars: [{ id: 'back', from: 'F2', via: [{ at: 'knee', bend: 0 }], to: 'hoop.back-top - (0, 20, 30)', mirror: 'x', radius: null, photos: [2], why: '' }],
      },
      landmarks,
      BOX,
      style,
    );
    expect(built.refused).toEqual([]);
    // F2 is 5 mm off the centre plane: snapped onto it, and a mirrored bar on the plane is built once.
    expect(built.cylinders.map((c) => c.id)).toEqual(['back_1', 'back_2']);
    expect(built.cylinders[0]).toMatchObject({ role: 'leg', from: { x: 410, y: 0, z: 96 }, to: { x: 410, y: 230, z: 226 }, radiusFrom: 7, material: 'frame', mirror: 'none' });
    expect(built.cylinders[1]).toMatchObject({ role: 'frame', from: { x: 410, y: 230, z: 226 }, to: { x: 410, y: 765, z: 23 } });
    expect(built.notes.some((n) => /built once/.test(n))).toBe(true);
    expect(built.rings).toEqual([]);
  });

  it('rounds a bend into a part ring of the bar\'s radius between two straight pieces that end where the curve begins', () => {
    // An L in the side plane: 300 mm forward along the floor, then 300 mm up, bent round 50 mm.
    const marks: Landmark[] = [{ name: 'A', x: 410, y: 100, z: 100, what: '' }];
    const bar: FrameBar = { id: 'arm', from: 'A', via: [{ at: 'A + (0, 0, 300)', bend: 50 }], to: 'A + (0, 300, 300)', mirror: 'none', radius: null, photos: [], why: '' };
    const built = barsToCylinders({ joints: [], bars: [bar] }, marks, BOX, style);
    expect(built.cylinders.map((c) => [c.id, c.from, c.to])).toEqual([
      ['arm_1', { x: 410, y: 100, z: 100 }, { x: 410, y: 100, z: 350 }],
      ['arm_2', { x: 410, y: 150, z: 400 }, { x: 410, y: 400, z: 400 }],
    ]);
    expect(built.rings).toHaveLength(1);
    const ring = built.rings[0] as { id: string; centre: unknown; radius: number; tube: number; arcStart: number; arcEnd: number; normal: { x: number; y: number; z: number }; material: string };
    expect(ring).toMatchObject({ id: 'arm_bend1', centre: { x: 410, y: 150, z: 350 }, radius: 50, tube: 7, material: 'frame' });
    expect(ring.arcEnd - ring.arcStart).toBeCloseTo(90, 1);
    // The ring's arc starts and ends on the straight pieces' ends, as the engine draws it.
    const geom = ringGeomOf({ id: 'r', centre: { x: 410, y: 150, z: 350 }, normal: ring.normal, radius: 50, ellipse: 1, material: 'frame' })!;
    const ends = [ringPoint({ id: 'r', centre: { x: 410, y: 150, z: 350 }, normal: ring.normal, radius: 50, ellipse: 1, material: 'frame' }, ring.arcStart), ringPoint({ id: 'r', centre: { x: 410, y: 150, z: 350 }, normal: ring.normal, radius: 50, ellipse: 1, material: 'frame' }, ring.arcEnd)];
    expect(geom.radius).toBe(50);
    const near = (p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number }) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 0.5;
    expect(ends.some((e) => near(e, { x: 410, y: 100, z: 350 })) && ends.some((e) => near(e, { x: 410, y: 150, z: 400 }))).toBe(true);
    // The polyline follows the curve: every sampled point of the bend is 50 mm from its centre.
    const curve = built.polylines[0]!.points.slice(1, -1);
    expect(curve.length).toBeGreaterThan(3);
    for (const p of curve) expect(Math.hypot(p.y - 150, p.z - 350)).toBeCloseTo(50, 0);
    // With no bend given the usual one is used; with 0 the corner stays sharp.
    expect(barsToCylinders({ joints: [], bars: [{ ...bar, via: [{ at: 'A + (0, 0, 300)', bend: null }] }] }, marks, BOX, style).rings[0]).toMatchObject({ radius: DEFAULT_BEND });
    expect(barsToCylinders({ joints: [], bars: [{ ...bar, via: [{ at: 'A + (0, 0, 300)', bend: 0 }] }] }, marks, BOX, style).rings).toEqual([]);
  });

  it('squares a U bar with equalLegs into a true rectangle and reports its two end pieces', () => {
    // A crooked U: hoop contact high at the front, hub contact low at the back, pieces of 150 and 40 mm.
    const marks: Landmark[] = [{ name: 'H', x: 600, y: 350, z: 600, what: '' }, { name: 'R', x: 445, y: 244, z: 293, what: '' }];
    const arm: FrameBar = { id: 'arm', from: 'H', via: [{ at: 'H + (0, -150, 0)', bend: 0 }, { at: 'R + (0, -40, 0)', bend: 0 }], to: 'R', mirror: 'x', radius: null, equalLegs: true, photos: [], why: '' };
    const built = barsToCylinders({ joints: [], bars: [arm] }, marks, BOX, style);
    expect(built.legs).toHaveLength(1);
    const legs = built.legs[0]!;
    expect(legs.squared).toBe(true);
    expect(Math.abs(legs.first - legs.last)).toBeLessThanOrEqual(1);
    expect(legs.runAngle).toBeLessThanOrEqual(0.5);
    const [first, run, last] = built.cylinders as { from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } }[];
    const d = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => ({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z });
    const dotp = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => a.x * b.x + a.y * b.y + a.z * b.z;
    // The end pieces are square to the run (within the rounding of whole mm).
    const [p1, p2, p3] = [d(first!.from, first!.to), d(run!.from, run!.to), d(last!.from, last!.to)];
    expect(Math.abs(dotp(p1, p2)) / (Math.hypot(p1.x, p1.y, p1.z) * Math.hypot(p2.x, p2.y, p2.z))).toBeLessThan(0.02);
    expect(Math.abs(dotp(p3, p2)) / (Math.hypot(p3.x, p3.y, p3.z) * Math.hypot(p2.x, p2.y, p2.z))).toBeLessThan(0.02);
    // Without the flag the bar is left as written and not measured.
    expect(barsToCylinders({ joints: [], bars: [{ ...arm, equalLegs: false }] }, marks, BOX, style).legs).toEqual([]);
    // With the wrong number of bends it is reported, not squared.
    const odd = barsToCylinders({ joints: [], bars: [{ ...arm, via: [arm.via[0]!] }] }, marks, BOX, style);
    expect(odd.legs[0]!.squared).toBe(false);
    expect(odd.notes.some((n) => /equalLegs needs exactly two bends/.test(n))).toBe(true);
    const r = rectangleCorners({ x: 0, y: 100, z: 0 }, { x: 0, y: 0, z: 10 }, { x: 0, y: 50, z: 200 }, { x: 0, y: 100, z: 300 });
    expect(r.b.y - 100).toBeCloseTo(r.c.y - 100, 9);
    expect(r.b.z).toBeCloseTo(0, 9);
  });

  it('puts a T-joint on another bar\'s piece wherever the program moves its bends, whatever the order of the bars', () => {
    const marks: Landmark[] = [{ name: 'H', x: 600, y: 350, z: 600, what: '' }, { name: 'R', x: 445, y: 244, z: 293, what: '' }, { name: 'F1', x: 695, y: 0, z: 679, what: '' }];
    const arm: FrameBar = { id: 'arm', from: 'H', via: [{ at: 'H + (0, -150, 0)', bend: 0 }, { at: 'R + (0, -40, 0)', bend: 0 }], to: 'R', mirror: 'x', radius: null, equalLegs: true, photos: [], why: '' };
    const leg: FrameBar = { id: 'leg', from: 'F1', via: [], to: 'arm.seg2@0.25', mirror: 'x', radius: null, photos: [], why: '' };
    const built = barsToCylinders({ joints: [], bars: [leg, arm] }, marks, BOX, style);
    expect(built.refused).toEqual([]);
    const run = (built.cylinders as { id: string; from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } }[]).find((c) => c.id === 'arm_2')!;
    const end = (built.cylinders as { id: string; to: { x: number; y: number; z: number } }[]).find((c) => c.id === 'leg')!.to;
    expect(Math.abs(end.x - (run.from.x + 0.25 * (run.to.x - run.from.x)))).toBeLessThanOrEqual(1);
    expect(Math.abs(end.y - (run.from.y + 0.25 * (run.to.y - run.from.y)))).toBeLessThanOrEqual(1);
    expect(Math.abs(end.z - (run.from.z + 0.25 * (run.to.z - run.from.z)))).toBeLessThanOrEqual(1);
    const geometry = { hoop: null, hub: null };
    expect(checkConnections(built.polylines, geometry, BOX).ends.find((e) => e.bar === 'leg' && e.end === 'to')!.touches).toBe('bar arm');
    // Two bars that end on each other cannot be ordered: both are refused.
    const loop = barsToCylinders({ joints: [], bars: [{ ...leg, id: 'a', to: 'b.seg1@0.5' }, { ...leg, id: 'b', to: 'a.seg1@0.5' }] }, marks, BOX, style);
    expect(loop.refused.map((r) => r.id).sort()).toEqual(['a', 'b']);
    // A piece that does not exist is an unknown point.
    expect(barsToCylinders({ joints: [], bars: [arm, { ...leg, to: 'arm.seg9@0.5' }] }, marks, BOX, style).refused[0]!.why).toMatch(/not a landmark/);
  });

  it('keeps a curve within its straight pieces and leaves a nearly straight corner alone', () => {
    const f = fillet({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 40 }, { x: 0, y: 40, z: 40 }, 100)!;
    expect(f.radius).toBeCloseTo(18, 6);
    expect(fillet({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 100 }, { x: 0, y: 1, z: 200 }, 40)).toBeNull();
  });

  it('mirrors a side bar, takes its own radius, pulls points into the box and refuses what it cannot resolve', () => {
    const built = barsToCylinders(
      {
        joints: [{ id: 'F1', at: 'F2' }],
        bars: [
          { id: 'front_leg', from: 'F1', via: [], to: 'hoop.front-bottom + (200, 0, 120)', mirror: 'x', radius: 9, photos: [], why: '' },
          { id: 'ghost', from: 'F1', via: [], to: 'nowhere', mirror: 'none', radius: null, photos: [], why: '' },
          { id: 'dot', from: 'F1', via: [], to: 'F1 + (0, 0, 0)', mirror: 'none', radius: null, photos: [], why: '' },
          { id: 'front_leg', from: 'F1', via: [], to: 'F2', mirror: 'none', radius: null, photos: [], why: '' },
        ],
      },
      landmarks,
      BOX,
      style,
    );
    expect(built.cylinders).toHaveLength(1);
    expect(built.cylinders[0]).toMatchObject({ id: 'front_leg', mirror: 'x', radiusFrom: 9, to: { x: 610, y: 303, z: 700 } });
    expect(built.notes.some((n) => /z 747 pulled into the box/.test(n))).toBe(true);
    expect(built.refused.map((r) => r.id)).toEqual(['F1', 'ghost', 'dot', 'front_leg']);
  });

  it('replaces the metal frame and keeps the rope hoop, the rope parts, the cords and the cushion', () => {
    const style2 = frameStyle(DRAFT);
    expect(style2).toEqual({ material: 'frame', radius: 7 });
    const cylinder = { id: 'new_leg', role: 'leg', from: { x: 410, y: 0, z: 96 }, to: { x: 410, y: 230, z: 226 } };
    const bend = { id: 'old_bend', role: 'frame', material: 'frame' };
    const { draft, removed } = replaceFrame({ ...DRAFT, rings: [...DRAFT.rings, bend] }, [cylinder], [{ id: 'new_bend', role: 'frame', material: 'frame' }]);
    expect(removed.sort()).toEqual(['back_leg', 'foot_plate', 'old_bend', 'side_rail']);
    expect((draft.cylinders as { id: string }[]).map((c) => c.id)).toEqual(['rope_post', 'new_leg']);
    expect(draft.boxes).toEqual([]);
    expect(draft.rings).toEqual([...DRAFT.rings, { id: 'new_bend', role: 'frame', material: 'frame' }]);
    expect(draft.panels).toEqual(DRAFT.panels);
    expect(draft.materials).toEqual(DRAFT.materials);
    // The source draft itself is not changed.
    expect(DRAFT.cylinders).toHaveLength(3);
  });

  it('reads an answer leniently and draws a map with the bars', () => {
    expect(frameAnswerOf(null)).toBeNull();
    expect(frameAnswerOf({ topology: 'three legs' })).toBeNull();
    const answer = frameAnswerOf({ topology: 't', joints: [{ id: 'k', at: 'F1' }], bars: [{ id: 'b', from: 'F1', via: ['k', { at: 'F2', bend: 0 }, { at: 'F1', bend: 'wide' }, 7], to: 'F2', mirror: 'sideways', radius: '7', photos: [1, 'x'] }] })!;
    expect(answer.bars[0]).toEqual({ id: 'b', from: 'F1', via: [{ at: 'k', bend: null }, { at: 'F2', bend: 0 }, { at: 'F1', bend: null }], to: 'F2', mirror: 'none', radius: null, equalLegs: false, straight: false, meets: null, photos: [1], why: '' });
    const svg = landmarkMapSvg({ box: BOX, hoop: ringGeomOf(hoopOf(DRAFT)!), landmarks, chains: [], bars: [{ id: 'b', mirror: 'x', radius: 7, points: [{ x: 695, y: 0, z: 679 }, { x: 410, y: 303, z: 627 }] }], title: 'a & b' });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('a &amp; b');
    expect(svg.match(/stroke="#111"/g)).toHaveLength(6);
  });
});

describe('OC-11 connection check', () => {
  const hoop: RingGeom = { centre: { x: 410, y: 544, z: 340 }, u: { x: 1, y: 0, z: 0 }, v: { x: 0, y: 0.643, z: -0.766 }, radius: 395, radiusV: 375, tube: 15 };
  const hub: RingGeom = { centre: { x: 410, y: 244, z: 293 }, u: { x: 1, y: 0, z: 0 }, v: { x: 0, y: 0.643, z: -0.766 }, radius: 35, radiusV: 35, tube: 4.5 };
  const front = { x: 410, y: 302, z: 627 };

  // Points on the hub's ring centre line: its back (top) and its left side.
  const ring = (deg: number) => ({ x: 410 + 35 * Math.cos((deg * Math.PI) / 180), y: 244 + 35 * 0.643 * Math.sin((deg * Math.PI) / 180), z: 293 - 35 * 0.766 * Math.sin((deg * Math.PI) / 180) });

  it('passes ends on the floor, on the hub\'s ring, on the hoop\'s tube and on another bar (its mirror twin too)', () => {
    const { ends, dangling } = checkConnections(
      [
        { id: 'back_leg', mirror: 'none', radius: 7, points: [{ x: 410, y: 0, z: 96 }, ring(90)] },
        { id: 'front_leg', mirror: 'x', radius: 7, points: [{ x: 125, y: 0, z: 679 }, ring(225)] },
        { id: 'post', mirror: 'none', radius: 7, points: [{ x: 410, y: 150, z: 627 }, { x: front.x, y: front.y - 20, z: front.z }] },
        { id: 'stub', mirror: 'none', radius: 7, points: [{ x: 410, y: 100, z: 160 }, { x: 410, y: 160, z: 627 }] },
        { id: 'arm', mirror: 'x', radius: 7, points: [{ x: 68, y: 423, z: 484 }, ring(180)] },
      ],
      { hoop, hub },
      BOX,
    );
    expect(dangling).toEqual([]);
    const touch = (bar: string, end: 'from' | 'to') => ends.find((e) => e.bar === bar && e.end === end)!.touches;
    expect(touch('back_leg', 'from')).toBe('floor');
    expect(touch('back_leg', 'to')).toBe('hub ring');
    expect(touch('front_leg', 'to')).toBe('hub ring');
    expect(touch('arm', 'to')).toBe('hub ring');
    expect(touch('arm', 'from')).toBe('hoop');
    expect(touch('post', 'to')).toBe('hoop');
    expect(touch('post', 'from')).toBe('bar stub');
  });

  it('fails an end in the hub\'s open centre and two bars that meet each other at the hub', () => {
    const { dangling } = checkConnections(
      [
        { id: 'leg_a', mirror: 'none', radius: 7, points: [{ x: 410, y: 0, z: 96 }, { x: 410, y: 244, z: 293 }] },
        { id: 'leg_b', mirror: 'none', radius: 7, points: [{ x: 600, y: 0, z: 679 }, ring(0)] },
        { id: 'arm_b', mirror: 'none', radius: 7, points: [{ x: 752, y: 423, z: 484 }, ring(5)] },
      ],
      { hoop, hub },
      BOX,
    );
    const why = new Map(dangling.map((d) => [`${d.bar}.${d.end}`, d.problem ?? `${d.nearest} ${d.gap}`]));
    expect(why.get('leg_a.to')).toMatch(/open centre of the hub/);
    expect(why.get('leg_b.to')).toMatch(/meets the end of arm_b/);
    expect(why.get('arm_b.to')).toMatch(/meets the end of leg_b/);
    expect(why.has('leg_a.from')).toBe(false);
  });

  it('counts the bars that touch the hub\'s ring, a bar passing it included, each side of a mirrored bar on its own', () => {
    const { dangling, hubBars } = checkConnections(
      [
        // One back bar: from its foot past the back of the ring and on up to the hoop's top.
        { id: 'back', mirror: 'none', radius: 7, points: [{ x: 410, y: 0, z: 96 }, ring(90), { x: 410, y: 774, z: 53 }] },
        // A U-like arm on each side: hoop, down, level, to the ring's side.
        { id: 'arm', mirror: 'x', radius: 7, points: [{ x: 68, y: 423, z: 484 }, { x: 68, y: 230, z: 484 }, { x: 68, y: 230, z: 293 }, ring(180)] },
        // A front leg ending on the arm's level run (a T-joint), not on the ring.
        { id: 'leg', mirror: 'x', radius: 7, points: [{ x: 125, y: 0, z: 679 }, { x: 68, y: 230, z: 420 }] },
      ],
      { hoop, hub },
      BOX,
    );
    expect(dangling).toEqual([]);
    expect(hubBars.sort()).toEqual(['arm', 'arm (mirror)', 'back']);
    expect(countProblems(hubBars, { hubRingBars: 3 })).toEqual([]);
    expect(countProblems([...hubBars, 'leg'], { hubRingBars: 3 })).toEqual(["4 bars touch the hub's ring (arm, arm (mirror), back, leg); the owner says exactly 3 do"]);
    expect(countProblems(hubBars, {})).toEqual([]);
    expect(statedCountsOf({ points: [], counts: { hubRingBars: 3 } })).toEqual({ hubRingBars: 3 });
    expect(statedCountsOf({ counts: { hubRingBars: 2.5 } })).toEqual({});
    expect(statedCountsOf(null)).toEqual({});
  });

  it('finds an end in the air and measures the gap to the nearest thing', () => {
    const { dangling } = checkConnections([{ id: 'upright', mirror: 'x', radius: 7, points: [{ x: 600, y: 0, z: 600 }, { x: 600, y: 280, z: 560 }] }], { hoop, hub }, BOX);
    expect(dangling).toHaveLength(1);
    expect(dangling[0]).toMatchObject({ bar: 'upright', end: 'to', touches: null, nearest: 'hoop' });
    expect(dangling[0]!.gap).toBeGreaterThan(10);
    // 2 mm short of the tube is within the tolerance; 30 mm short is not.
    const p = ringPoint({ id: 'h', centre: hoop.centre, normal: { x: 0, y: 766, z: 643 }, radius: 395, ellipse: 375 / 395, material: '' }, 300);
    const at = (dy: number) => checkConnections([{ id: 'u', mirror: 'none', radius: 7, points: [{ x: p.x, y: 0, z: p.z }, { x: p.x, y: p.y - dy, z: p.z }] }], { hoop, hub: null }, BOX).dangling.length;
    expect(at(24)).toBe(0);
    expect(at(55)).toBe(1);
  });
});

describe('OC-11 straight legs and arms fitted to them', () => {
  const hoop: RingGeom = { centre: { x: 410, y: 544, z: 340 }, u: { x: 1, y: 0, z: 0 }, v: { x: 0, y: 0.643, z: -0.766 }, radius: 395, radiusV: 375, tube: 15 };
  const hubRight = { x: 445, y: 244, z: 293 };
  const style = { material: 'frame', radius: 7 };
  const marks: Landmark[] = [
    { name: 'F1', x: 695, y: 0, z: 679, what: '' },
    { name: 'L1.200', x: 639, y: 200, z: 549, what: '' },
    { name: 'hubring@0', ...hubRight, what: '' },
    { name: 'hoop@300', x: 608, y: 335, z: 589, what: '' },
  ];

  it('measures the gap between a line and a segment and how far a polyline strays from a line', () => {
    const hit = lineToSegment({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: -10, y: 50, z: 5 }, { x: 10, y: 50, z: 5 });
    expect(hit.gap).toBeCloseTo(5, 6);
    expect(hit.along).toBeCloseTo(0.5, 6);
    expect(lineToSegment({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: -10, y: 50, z: 0 }, { x: 10, y: 50, z: 0 }).gap).toBeCloseTo(0, 6);
    expect(deviationFromLine([{ x: 0, y: 0, z: 0 }, { x: 0, y: 50, z: 0 }, { x: 0, y: 100, z: 0 }])).toBeCloseTo(0, 9);
    expect(deviationFromLine([{ x: 0, y: 0, z: 0 }, { x: 8, y: 50, z: 0 }, { x: 0, y: 100, z: 0 }])).toBeCloseTo(8, 9);
  });

  it('slides the arm along the hoop until its rectangle\'s run crosses the straight leg\'s line', () => {
    const dir = { x: (639 - 695) / 200, y: 1, z: (549 - 679) / 200 };
    const f = fitArmToLine(hoop, hubRight, { hoopDeg: 300, drop: 60 }, { from: { x: 695, y: 0, z: 679 }, dir });
    expect(f.gap).toBeLessThan(2);
    expect(f.along).toBeGreaterThanOrEqual(0.2);
    expect(f.along).toBeLessThanOrEqual(0.8);
    // Equal, square end pieces.
    const len = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    expect(len(f.a, f.b)).toBeCloseTo(len(hubRight, f.c), 6);
  });

  it('builds a straight leg with no kink, the arm adapted to it, and rails ending on the leg at their height', () => {
    const bars: FrameBar[] = [
      { id: 'front_leg', from: 'F1', via: [{ at: 'L1.200 + (-40, 0, 0)', bend: null }], to: 'side_arm.meet', mirror: 'x', radius: null, straight: true, photos: [], why: '' },
      { id: 'side_arm', from: 'hoop@300', via: [{ at: 'hoop@300 + (0, -60, 0)', bend: 25 }, { at: 'hubring@0 + (0, -60, 0)', bend: 25 }], to: 'hubring@0', mirror: 'x', radius: null, equalLegs: true, meets: { from: 'F1', through: 'L1.200' }, photos: [], why: '' },
      { id: 'front_rail', from: 'front_leg.y120.m', via: [], to: 'front_leg.y120', mirror: 'none', radius: null, photos: [], why: '' },
    ];
    const built = barsToCylinders({ joints: [], bars }, marks, BOX, { ...style, hoop });
    expect(built.refused).toEqual([]);
    expect(built.notes.some((n) => /straight, so its 1 bend/.test(n))).toBe(true);
    expect(built.straightness).toEqual([{ bar: 'front_leg', deviation: 0 }]);
    const fit = built.legs[0]!.fit!;
    expect(fit.gap).toBeLessThan(2);
    // The leg runs from F1 along the scan's direction: its end lies on the line F1 → L1.200.
    const leg = (built.cylinders as { id: string; from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } }[]).find((c) => c.id === 'front_leg')!;
    const k = leg.to.y / 200;
    expect(Math.abs(leg.to.x - (695 + k * (639 - 695)))).toBeLessThanOrEqual(2);
    expect(Math.abs(leg.to.z - (679 + k * (549 - 679)))).toBeLessThanOrEqual(2);
    const rail = (built.cylinders as { id: string; from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } }[]).find((c) => c.id === 'front_rail')!;
    expect(rail.to).toMatchObject({ y: 120, x: Math.round(695 + 0.6 * (639 - 695)), z: Math.round(679 + 0.6 * (549 - 679)) });
    expect(rail.from.x).toBe(820 - rail.to.x);
    const ends = checkConnections(built.polylines, { hoop, hub: { ...hoop, centre: { x: 410, y: 244, z: 293 }, radius: 35, radiusV: 35, tube: 4.5 } }, BOX);
    expect(ends.dangling).toEqual([]);
    // The owner's straight bars: met here; a kinked or missing one is a problem.
    expect(countProblems(ends.hubBars, { straightBars: ['front_leg'] }, built.polylines)).toEqual([]);
    expect(countProblems([], { straightBars: ['back_leg'] }, built.polylines)[0]).toMatch(/no bar back_leg/);
    const kinked = barsToCylinders({ joints: [], bars: [{ ...bars[0]!, straight: false, to: 'hoop@300' }] }, marks, BOX, { ...style, hoop });
    expect(countProblems([], { straightBars: ['front_leg'] }, kinked.polylines)[0]).toMatch(/front_leg is not straight/);
    expect(statedCountsOf({ counts: { hubRingBars: 3, straightBars: ['front_leg', 7] } })).toEqual({ hubRingBars: 3, straightBars: ['front_leg'] });
  });
});

describe('OC-11 frame prompts', () => {
  const chair: ProductFacts = { name: 'Hoop chair', category: 'sandalye', width: 0.82, depth: 0.7, height: 0.8, notes: 'four legs' };
  const scan = { feet: 3, scanSize: { x: 805, y: 790, z: 728 }, notes: ['F2 moved 11 mm onto the centre plane x = 410'], dropped: 17 };
  const marks = [{ name: 'F2', x: 410, y: 0, z: 96, what: 'a foot' }];

  it('gives the landmarks and the scan\'s facts, and asks only about the frame', () => {
    const task = frameTask(chair, 9, marks, scan, []);
    expect(task).toContain('- F2: (410, 0, 96) a foot');
    expect(task).toContain('the scan shows 3 floor contacts');
    expect(task).toContain('cannot see a rail that runs level');
    expect(task).toContain('the scan and the photos decide');
    expect(frameCheckTask(chair, 9, marks, scan, { bars: [] })).toContain('only the frame');
    const owner = [{ tr: 'Üç ayak da göbeğe bağlanıyor', en: 'All three legs join the hub' }];
    expect(frameTask(chair, 9, marks, scan, [], owner)).toContain('1. Üç ayak da göbeğe bağlanıyor\n   (English: All three legs join the hub)');
    expect(frameTask(chair, 9, marks, scan, [])).not.toContain('The owner looked');
    const fix = frameFixTask('TASK', { bars: [] }, [{ bar: 'front_leg', end: 'to', point: { x: 664, y: 319, z: 560 }, nearest: 'hoop', gap: 41 }]);
    expect(fix.startsWith('TASK')).toBe(true);
    expect(fix).toContain('- front_leg.to at (664, 319, 560): nearest hoop, 41 mm away');
    const counted = frameFixTask('TASK', { bars: [] }, [], ['5 bars touch the hub\'s ring']);
    expect(counted).toContain('differs from what the owner states:\n- 5 bars touch');
    expect(counted).not.toContain('are not joined');
  });

  it('has schemas whose every object is closed and lists all its fields as required', () => {
    const walk = (schema: unknown): void => {
      if (Array.isArray(schema)) return schema.forEach(walk);
      if (typeof schema !== 'object' || schema === null) return;
      const s = schema as Record<string, unknown>;
      if (s.type === 'object') {
        expect(s.additionalProperties).toBe(false);
        expect([...(s.required as string[])].sort()).toEqual(Object.keys(s.properties as object).sort());
      }
      Object.values(s).forEach(walk);
    };
    walk(FRAME_SCHEMA);
    walk(FRAME_CHECK_SCHEMA);
  });
});
