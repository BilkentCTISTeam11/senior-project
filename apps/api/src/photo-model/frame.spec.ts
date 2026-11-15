import { describe, expect, it } from 'vitest';
import { barsToCylinders, checkConnections, countProblems, DEFAULT_BEND, deviationFromLine, fitArmToLine, lineToSegment, draftGeometry, fillet, frameAnswerOf, frameLandmarks, frameLayerCondition, frameStyle, ringLandmarks, hoopLandmarks, hoopOf, hubLandmarks, landmarkMapSvg, rectangleCorners, replaceFrame, resolvePoint, ringGeomOf, ringPoint, scanLandmarks, statedCountsOf, type FrameBar, type Landmark, type RingGeom, type ScanMeasureJson } from './frame';
// The frame check is a spike-only task (OC-10a spec, "Stays spike-only"); its schema and text are still tested here beside the frame's.
import { FRAME_CHECK_SCHEMA, frameCheckTask } from '../../test/live/capture/spike-prompts';
import { blueprintTask, FRAME_SCHEMA, frameFixTask, frameTask, MODEL_QUESTION_SCHEMA, MODEL_QUESTION_SUBJECTS, modelQuestionsOf, ownerReviseTask, roundTask, statedLines, type ProductFacts } from './prompts';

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
    expect(countProblems([...hubBars, 'leg'], { hubRingBars: 3 })).toEqual(["4 bars touch the hub's ring (arm, arm (mirror), back, leg); the stated count is exactly 3"]);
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
    expect(task).toContain('only the frame');
    expect(frameCheckTask(chair, 9, marks, scan, { bars: [] })).toContain('only the frame');
    const owner = [{ tr: 'Üç ayak da göbeğe bağlanıyor', en: 'All three legs join the hub' }];
    expect(frameTask(chair, 9, marks, scan, [], owner)).toContain('<corrections>\n1. Üç ayak da göbeğe bağlanıyor\n   (English: All three legs join the hub)\n</corrections>');
    expect(frameTask(chair, 9, marks, scan, [])).not.toContain('<corrections>');
    // The spike's owner counts photos from 1; the product's points carry an index, so the line is there only on request.
    expect(frameTask(chair, 9, marks, scan, [], owner)).not.toContain('Photo numbers');
    expect(frameTask(chair, 9, marks, scan, [], owner, { photosCountedFromOne: true })).toContain('owner 9 = Photo 8');
    const fix = frameFixTask('TASK', { bars: [] }, [{ bar: 'front_leg', end: 'to', point: { x: 664, y: 319, z: 560 }, nearest: 'ring rim', gap: 41 }]);
    expect(fix.startsWith('TASK')).toBe(true);
    expect(fix).toContain('- front_leg.to at (664, 319, 560): nearest ring rim, 41 mm away');
    const counted = frameFixTask('TASK', { bars: [] }, [], ['5 bars touch ring rim']);
    expect(counted).toContain('differs from what is stated:\n- 5 bars touch');
    expect(counted).not.toContain('are not joined');
  });

  it('explains only the kinds of landmark the product has, and states counts as input', () => {
    const table: ProductFacts = { name: 'Table', category: 'masa', width: 1.8, depth: 0.99, height: 0.76 };
    const bare = frameTask(table, 2, marks, { ...scan, feet: 4 }, []);
    expect(bare).not.toContain('<ring>@<degrees>');
    expect(bare).not.toContain('<part>.under');
    expect(bare).not.toContain('a ring\'s tube');
    const withParts = frameTask(table, 2, [...marks, { name: 'top.under', x: 900, y: 720, z: 495, what: 'the underside' }, { name: 'rim@90', x: 1, y: 2, z: 3, what: 'a ring' }], { ...scan, bases: 1 }, []);
    for (const line of ['<ring>@<degrees>', '<part>.under', 'a ring\'s tube', 'a solid part of the model', 'B<n>: a wide floor contact (the scan shows 1)']) expect(withParts).toContain(line);
    const stated = frameTask(table, 2, marks, scan, [], [], { stated: { legs: 4, ringBars: { rim: 3 }, straightBars: ['front_leg'] } });
    expect(stated).toContain('- exactly 4 pieces of the frame reach the floor');
    expect(stated).toContain('- exactly 3 bars touch ring rim');
    expect(stated).toContain('- bar front_leg is one straight piece with no bend');
    expect(statedLines(undefined)).toEqual([]);
    expect(statedLines({})).toEqual([]);
  });

  it('names no kind of product and no part of one: what is special about a product comes in as data', () => {
    // Built from neutral inputs, so every word below is the prompt's own. Kinds of part that any furniture may have
    // (a door, a shelf, a cushion, as in the count keys of spec D6) are vocabulary, not a product.
    const neutral: ProductFacts = { name: 'P', category: 'c', width: 1, depth: 1, height: 1 };
    const point = [{ tr: 'x' }];
    const texts = {
      frameTask: frameTask(neutral, 3, marks, scan, [], point, { stated: { legs: 3, ringBars: { r: 2 }, straightBars: ['b'] }, photosCountedFromOne: true }),
      frameTaskWithEveryLandmarkKind: frameTask(neutral, 3, [...marks, { name: 'p.under', x: 0, y: 0, z: 0, what: 'w' }, { name: 'r@0', x: 0, y: 0, z: 0, what: 'w' }], { ...scan, bases: 2 }, []),
      frameFixTask: frameFixTask('', {}, [{ bar: 'b', end: 'to', point: { x: 0, y: 0, z: 0 }, nearest: 'floor', gap: 20 }], ['c']),
      ownerReviseTask: ownerReviseTask(neutral, 3, {}, {}, point, { layer: 'PARTS', stated: { legs: 3 }, photosCountedFromOne: true }),
      ownerReviseSurface: ownerReviseTask(neutral, 3, {}, {}, point, { layer: 'SURFACE' }),
      // Part 9: the round task of the product's own job, in each of its forms, with every count key.
      ...Object.fromEntries((['CORRECTION', 'ANSWER', 'PHOTOS_ADDED'] as const).map((origin) => [`roundTask${origin}`, roundTask({
        product: neutral, origin, layer: origin === 'CORRECTION' ? 'PARTS' : null, draft: {}, build: {},
        points: origin === 'CORRECTION' ? [{ text: 'x', photo: 0, view: 'front_left', image: true }] : [], earlier: ['y'], answers: ['asked "q"; answered 2'],
        counts: [
          ...(['LEGS', 'DOORS', 'DRAWERS', 'SHELVES', 'CUSHIONS'] as const).map((key) => ({ key, count: 2 })),
          { key: 'BARS_AT_MARK' as const, count: 2, point: { round: 'this' as const, number: 1 } }, { key: 'BARS_AT_MARK' as const, count: 2, point: { round: 'earlier' as const, number: 1 } },
        ],
        addedPhotos: [3], sheet: true, previous: { blueprint: {}, notes: ['n'] },
      })])),
      blueprintQuestions: blueprintTask(neutral, { questions: true }),
      frameSchema: JSON.stringify(FRAME_SCHEMA),
      questionSchema: JSON.stringify(MODEL_QUESTION_SCHEMA),
    };
    const banned = /\b(chairs?|hoops?|hubs?|hubring|bowls?|cords?|ropes?|papasan|acapulco|sandalye|koltuk|minder|halka|göbek|gobek|ayak|bacak|ip|çanak|masa|gardırop|gardirop|dolap)\b/i;
    for (const [name, text] of Object.entries(texts)) expect(banned.exec(text)?.[0] ?? null, `${name} names a product or one of its parts`).toBeNull();
    // The check bites: the old wording of this very task would not pass it.
    expect(banned.test('Task: write the steel frame of this chair, and only the frame.')).toBe(true);
    // No example a model could copy as an answer: the point syntax is shown with placeholders, never with a landmark's name.
    expect(texts.frameSchema).toContain('<name> + (dx, dy, dz)');
    expect(texts.frameSchema).not.toMatch(/"F\d|L\d\.\d+ [+-]/);
  });

  it('leaves the first draft\'s task as it was unless questions are asked for', () => {
    expect(blueprintTask(chair)).toBe('Task: write the blueprint of this product. Answer with the blueprint object.\nProduct: Hoop chair (sandalye).\nMeasured box: W 820 mm, D 700 mm, H 800 mm.\nVendor\'s note: four legs');
    expect(blueprintTask(chair, {})).toBe(blueprintTask(chair));
    const asking = blueprintTask(chair, { questions: true });
    expect(asking.startsWith(blueprintTask(chair))).toBe(true);
    expect(asking).toContain('one more property, "questions"');
    expect(asking).toContain(JSON.stringify(MODEL_QUESTION_SCHEMA));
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
    walk(MODEL_QUESTION_SCHEMA);
    expect(FRAME_SCHEMA.required).toContain('questions');
  });
});

describe('OC-10a part 4: questions beside an answer', () => {
  const q = (over: Record<string, unknown> = {}) => ({ kind: 'COUNT', subject: 'LEG_COUNT', part: 'front_leg', text: 'Ürün yere kaç noktadan basıyor?', options: [], photo: 2, ...over });

  it('reads a closed question into the stores\' form, its subject as a code of its own', () => {
    expect(modelQuestionsOf({ questions: [q()] })).toEqual([
      { source: 'MODEL', code: 'MODEL_LEG_COUNT', params: { part: 'front_leg' }, kind: 'COUNT', options: [], photoIndex: 2, text: 'Ürün yere kaç noktadan basıyor?' },
    ]);
    const choice = modelQuestionsOf({ questions: [q({ kind: 'CHOICE', subject: 'BAR_END', part: '', options: ['Yere', 'Başka bir çubuğa'], photo: null })] });
    expect(choice).toEqual([{ source: 'MODEL', code: 'MODEL_BAR_END', params: {}, kind: 'CHOICE', options: ['Yere', 'Başka bir çubuğa'], photoIndex: null, text: 'Ürün yere kaç noktadan basıyor?' }]);
    // A model's subject never takes a check's code: LEG_COUNT and BAR_END are what the checks themselves ask.
    for (const subject of MODEL_QUESTION_SUBJECTS) expect(['LEG_COUNT', 'BAR_END', 'SIZE_MISMATCH', 'PART_FLOATS']).not.toContain(`MODEL_${subject}`);
  });

  it('is lenient: drops what it does not know, keeps the rest, and never throws', () => {
    const kept = modelQuestionsOf({
      questions: [
        q({ subject: 'COLOUR_OF_THE_SKY' }),                       // an unknown subject
        q({ kind: 'RATING' }),                                     // an unknown kind
        q({ text: 'x'.repeat(161) }),                              // too long: refused, never cut
        q({ text: 'Model 8/10 doğru mu?' }),                       // reads as a rating
        q({ kind: 'CHOICE', options: ['tek'] }),                   // a choice needs two options
        'not an object', null, 7,
        q({ kind: 'YES_NO', subject: 'BAR_PRESENT', options: ['evet', 'hayır'], text: 'Altta çapraz bir çubuk var mı?' }), // options on a yes/no are left out
        q({ photo: 99, text: 'Arka tarafta kaç ayak var?' }),      // a photo that does not exist is left out
        q({ photo: 1.5, part: 7, text: 'Üst tabla cam mı?' , subject: 'MATERIAL', kind: 'YES_NO' }),
      ],
    });
    expect(kept.map((k) => [k.code, k.kind, k.options.length, k.photoIndex, k.params])).toEqual([
      ['MODEL_BAR_PRESENT', 'YES_NO', 0, 2, { part: 'front_leg' }],
      ['MODEL_LEG_COUNT', 'COUNT', 0, null, { part: 'front_leg' }],
      ['MODEL_MATERIAL', 'YES_NO', 0, null, {}],
    ]);
    for (const junk of [null, undefined, 7, 'x', [], { questions: 'no' }, { questions: {} }, { uncertain: 3 }]) expect(modelQuestionsOf(junk)).toEqual([]);
  });

  it('keeps `uncertain` as the fallback: free-text questions after the closed ones, five in all', () => {
    const both = modelQuestionsOf({ questions: [q()], uncertain: ['Is the top glass or mirror?', '', 9, 'x'.repeat(200)] });
    expect(both.map((k) => [k.code, k.kind])).toEqual([['MODEL_LEG_COUNT', 'COUNT'], ['UNCERTAIN', 'TEXT']]);
    expect(both[1]).toMatchObject({ text: 'Is the top glass or mirror?', options: [], params: {} });
    const many = modelQuestionsOf({ questions: Array.from({ length: 4 }, (_, i) => q({ text: `Soru ${'abcdefg'[i]}?` })), uncertain: ['one?', 'two?', 'three?'] });
    expect(many).toHaveLength(5);
    expect(many.map((k) => k.code)).toEqual(['MODEL_LEG_COUNT', 'MODEL_LEG_COUNT', 'MODEL_LEG_COUNT', 'MODEL_LEG_COUNT', 'UNCERTAIN']);
    // The same sentence twice is one question.
    expect(modelQuestionsOf({ questions: [q(), q()] })).toHaveLength(1);
    // A frame answer carries its questions through the lenient frame reader untouched.
    const frame = frameAnswerOf({ bars: [], questions: [q(), 'junk'], uncertain: ['why?'] })!;
    expect(frame.questions).toEqual([q()]);
    expect(modelQuestionsOf(frame)).toHaveLength(2);
  });
});

describe('OC-10a part 4: a frame for any product', () => {
  /** A table: a solid top on four thin metal legs, no ring anywhere. */
  const TABLE_BOX = { width: 1800, depth: 990, height: 760 };
  const TABLE = {
    summary: 'table', shapeClass: 'table',
    materials: [{ id: 'wood', preset: 'wood_matte', color: '#c9a36b', sample: null, swatch: null }, { id: 'steel', preset: 'metal_painted', color: '#222222', sample: null, swatch: null }],
    boxes: [{ id: 'top', role: 'top', min: { x: 0, y: 720, z: 0 }, max: { x: 1800, y: 760, z: 990 }, bevel: 0, material: 'wood', mirror: 'none', repeat, photo: false }],
    cylinders: [{ id: 'leg', role: 'leg', section: 'round', from: { x: 60, y: 0, z: 60 }, to: { x: 200, y: 720, z: 160 }, radiusFrom: 12, radiusTo: 14, material: 'steel', mirror: 'xz', repeat }],
    fronts: [], rings: [], panels: [], frontPhoto: null, uncertain: [],
  };
  const foot = (id: string, x: number, z: number) => ({ id, x, y: 0, z, sizeX: 24, sizeZ: 24, count: 30 });
  const cut = (id: string, x: number, z: number) => ({ id, x, y: 0, z, sizeX: 26, sizeZ: 26, count: 30 });
  const MEASURE: ScanMeasureJson = {
    alignment: { yawDeg: 0, symmetry: 0.9, topZmm: 0, method: 'test', trusted: true, facing: 'symmetric' },
    landmarksUsable: true, landmarksBlockedBy: [],
    scanSize: { x: 1800, y: 760, z: 990 }, declared: { x: 1800, y: 760, z: 990 },
    feet: [foot('F1', 60, 60), foot('F2', 1740, 60), foot('F3', 60, 930), foot('F4', 1740, 930)],
    slices: [40, 80, 120].map((y) => ({ y, clusters: [cut(`S${y}.1`, 60 + y * 0.19, 60 + y * 0.14), cut(`S${y}.2`, 1740 - y * 0.19, 60 + y * 0.14), cut(`S${y}.3`, 60 + y * 0.19, 930 - y * 0.14), cut(`S${y}.4`, 1740 - y * 0.19, 930 - y * 0.14)] })),
  };

  it('names the landmarks from the data: a part by its id, a ring by its id, a panel\'s small ring as <panel>.hub', () => {
    const table = draftGeometry(TABLE, TABLE_BOX);
    expect(table).toMatchObject({ hoop: null, hub: null, rings: [] });
    expect(table.solids).toEqual([{ name: 'top', role: 'top', material: 'wood', min: { x: 0, y: 720, z: 0 }, max: { x: 1800, y: 760, z: 990 } }]);
    const marks = frameLandmarks(table, scanLandmarks(MEASURE, TABLE_BOX));
    const names = marks.map((l) => l.name);
    expect(names.slice(0, 6)).toEqual(['top.under', 'top.under.back-left', 'top.under.back-right', 'top.under.front-left', 'top.under.front-right', 'top.top']);
    expect(marks.find((l) => l.name === 'top.under')).toMatchObject({ x: 900, y: 720, z: 495 });
    expect(marks.find((l) => l.name === 'top.under.front-right')).toMatchObject({ x: 1800, y: 720, z: 990 });
    expect(names).toEqual(expect.arrayContaining(['F1', 'F2', 'F3', 'F4', 'L1.40', 'L4.120']));
    expect(names.some((name) => /hoop|hub/.test(name))).toBe(false);

    // The chair: its rope ring and the small ring of its cords by their own ids; the cushion's rim and the metal frame are left out.
    const chair = draftGeometry(DRAFT, BOX);
    expect(chair.rings.map((ring) => [ring.name, ring.kind, ring.filled])).toEqual([['hoop', 'ring', 'cords'], ['seat_cords.hub', 'hub', 'open']]);
    expect(chair.solids).toEqual([]);
    expect(chair.rings[0]!.geom).toEqual(chair.hoop);
    expect(chair.rings[1]!.geom).toEqual(chair.hub);
    const ringMarks = ringLandmarks(chair.rings[0]!);
    expect(ringMarks.map((l) => l.name)).toEqual([...Array.from({ length: 12 }, (_, i) => `hoop@${i * 30}`), 'hoop.centre']);
    // What a point is comes from where it is built, not from knowing how a ring's degrees run.
    expect(ringMarks.find((l) => l.name === 'hoop@90')!.what).toContain('its highest point and its rearmost point');
    expect(ringMarks.find((l) => l.name === 'hoop@270')!.what).toContain('its lowest point and its foremost point');
    expect(ringMarks.find((l) => l.name === 'hoop@0')!.what).toContain('its rightmost point');
    expect(ringMarks.find((l) => l.name === 'hoop.centre')!.what).toContain('no bar ends here');
    expect(ringLandmarks(chair.rings[1]!).map((l) => l.name)).toContain('seat_cords.hub@180');
    // A ring whose draft id is another name is named by that name; a copy made by mirror gets a number.
    const renamed = draftGeometry({ ...DRAFT, rings: [{ ...DRAFT.rings[0]!, id: 'rim' }], panels: [] }, BOX);
    expect(renamed.rings.map((ring) => [ring.name, ring.filled])).toEqual([['rim', 'open']]);
    const shelves = draftGeometry({ ...TABLE, boxes: [{ ...TABLE.boxes[0]!, id: 'shelf', min: { x: 0, y: 300, z: 0 }, max: { x: 800, y: 320, z: 990 }, mirror: 'x' }] }, TABLE_BOX);
    expect(shelves.solids.map((solid) => solid.name)).toEqual(['shelf', 'shelf_2']);
    // A flat ring has no highest point, and none is claimed.
    const flat = ringLandmarks({ name: 'rim', kind: 'ring', role: 'top', material: 'm', filled: 'solid', geom: { centre: { x: 400, y: 700, z: 400 }, u: { x: 1, y: 0, z: 0 }, v: { x: 0, y: 0, z: -1 }, radius: 300, radiusV: 300, tube: 10 } });
    expect(flat.some((l) => /highest|lowest/.test(l.what))).toBe(false);
    expect(flat.find((l) => l.name === 'rim.centre')!.what).toContain('on the solid panel that fills it');
  });

  it('builds and checks a frame with no ring: legs from the floor to the underside of the top', () => {
    const geometry = draftGeometry(TABLE, TABLE_BOX);
    const scan = scanLandmarks(MEASURE, TABLE_BOX);
    expect(frameLayerCondition(TABLE, scan)).toEqual({ run: true, skip: null, unmeasured: false });
    const marks = frameLandmarks(geometry, scan);
    const bars = { joints: [], bars: [
      { id: 'front_leg', from: 'F4', via: [], to: 'top.under.front-right + (-197, 0, -131)', mirror: 'x' as const, radius: null, straight: true, equalLegs: false, meets: null, photos: [0], why: '' },
      { id: 'back_leg', from: 'F2', via: [], to: 'top.under.back-right + (-197, 0, 131)', mirror: 'x' as const, radius: null, straight: true, equalLegs: false, meets: null, photos: [0], why: '' },
    ] };
    const built = barsToCylinders(bars, marks, TABLE_BOX, { material: 'steel', radius: 13, rings: geometry.rings });
    expect(built.refused).toEqual([]);
    expect(built.cylinders).toHaveLength(2);
    const checked = checkConnections(built.polylines, geometry, TABLE_BOX);
    expect(checked.dangling).toEqual([]);
    expect(checked.ends.map((e) => e.touches)).toEqual(['floor', 'part top', 'floor', 'part top']);
    expect([...checked.legs].sort()).toEqual(['back_leg', 'back_leg (mirror)', 'front_leg', 'front_leg (mirror)']);
    expect(checked.ringBars).toEqual({});
    expect(checked.hubBars).toEqual([]);
    expect(countProblems(checked.hubBars, { legs: 4 }, built.polylines, checked)).toEqual([]);
    expect(countProblems(checked.hubBars, { legs: 3 }, built.polylines, checked)).toEqual(['4 bars reach the floor (front_leg, front_leg (mirror), back_leg, back_leg (mirror)); the stated count of legs is exactly 3']);
    // A leg that stops 60 mm under the top is in the air, and the check says what it is nearest to.
    const short = barsToCylinders({ joints: [], bars: [{ ...bars.bars[0]!, to: 'top.under.front-right + (-197, -60, -131)' }] }, marks, TABLE_BOX, { material: 'steel', radius: 13 });
    expect(checkConnections(short.polylines, geometry, TABLE_BOX).dangling).toMatchObject([{ bar: 'front_leg', end: 'to', touches: null, nearest: 'part top', gap: 47 }]);
    // The frame replaces the draft's legs and nothing else.
    const replaced = replaceFrame(TABLE, built.cylinders, built.rings);
    expect(replaced.removed).toEqual(['leg']);
    expect((replaced.draft.boxes as unknown[])).toEqual(TABLE.boxes);
    // And the map draws it without a ring.
    expect(landmarkMapSvg({ box: TABLE_BOX, rings: geometry.rings, solids: geometry.solids, bases: scan.bases, landmarks: marks, chains: scan.chains, bars: built.polylines, title: 't' })).toContain('top.under');
  });

  it('counts the bars on each ring by its name, and holds a small ring at its rim whatever it is called', () => {
    const geometry = draftGeometry(DRAFT, BOX);
    const hub = geometry.rings[1]!;
    const at = (deg: number) => ringLandmarks(hub).find((l) => l.name === `seat_cords.hub@${deg}`)!;
    const lines = [
      { id: 'back', mirror: 'none' as const, radius: 7, points: [{ x: 410, y: 0, z: 96 }, at(90)] },
      { id: 'arm', mirror: 'x' as const, radius: 7, points: [{ x: 700, y: 0, z: 600 }, at(0)] },
    ];
    const checked = checkConnections(lines, geometry, BOX);
    expect(checked.dangling).toEqual([]);
    expect(checked.ends.find((e) => e.bar === 'arm' && e.end === 'to')!.touches).toBe('ring seat_cords.hub');
    expect([...checked.ringBars['seat_cords.hub']!].sort()).toEqual(['arm', 'arm (mirror)', 'back']);
    expect(checked.ringBars.hoop).toEqual([]);
    expect(checked.hubBars).toEqual(checked.ringBars['seat_cords.hub']);
    expect(checked.legs).toHaveLength(3);
    expect(countProblems([], { legs: 3, ringBars: { 'seat_cords.hub': 3 } }, lines, checked)).toEqual([]);
    expect(countProblems([], { ringBars: { 'seat_cords.hub': 2, nowhere: 1 } }, lines, checked)).toEqual([
      '3 bars touch ring seat_cords.hub (back, arm, arm (mirror)); the stated count is exactly 2',
      'there is no ring nowhere to count bars on; 1 bars are stated to touch it',
    ]);
    const inHole = checkConnections([{ id: 'post', mirror: 'none', radius: 7, points: [{ x: 410, y: 0, z: 300 }, { ...hub.geom.centre }] }], geometry, BOX);
    expect(inHole.dangling[0]!.problem).toBe('it ends in the open middle of ring seat_cords.hub; it must end on that ring\'s tube');
    expect(statedCountsOf({ counts: { legs: 3, ringBars: { 'seat_cords.hub': 3, bad: 'x', worse: -1 }, straightBars: ['front_leg'] } })).toEqual({ legs: 3, ringBars: { 'seat_cords.hub': 3 }, straightBars: ['front_leg'] });
  });

  it('a bar may end on the solid panel that fills a ring (a round top), not in the air inside an open one', () => {
    const geom = { centre: { x: 400, y: 700, z: 400 }, u: { x: 1, y: 0, z: 0 }, v: { x: 0, y: 0, z: -1 }, radius: 300, radiusV: 300, tube: 10 };
    const post = [{ id: 'post', mirror: 'none' as const, radius: 10, points: [{ x: 400, y: 0, z: 400 }, { x: 400, y: 690, z: 400 }] }];
    const ring = (filled: 'solid' | 'open') => [{ name: 'rim', kind: 'ring' as const, role: 'top', material: 'm', filled, geom }];
    expect(checkConnections(post, { rings: ring('solid') }, { width: 800, depth: 800, height: 720 }).dangling).toEqual([]);
    expect(checkConnections(post, { rings: ring('open') }, { width: 800, depth: 800, height: 720 }).dangling).toMatchObject([{ end: 'to', touches: null, nearest: 'ring rim' }]);
  });

  it('follows spec D4: no call without a frame of thin bars and a usable scan with three feet', () => {
    const scan = scanLandmarks(MEASURE, TABLE_BOX);
    expect(frameLayerCondition(TABLE, null)).toEqual({ run: false, skip: 'NO_SCAN', unmeasured: true });
    expect(frameLayerCondition(TABLE, scanLandmarks({ ...MEASURE, landmarksUsable: false, landmarksBlockedBy: ['YAW_UNTRUSTED'] }, TABLE_BOX))).toEqual({ run: false, skip: 'LANDMARKS_BLOCKED', unmeasured: true });
    expect(frameLayerCondition(TABLE, scanLandmarks({ ...MEASURE, feet: MEASURE.feet.slice(0, 2) }, TABLE_BOX))).toEqual({ run: false, skip: 'FEW_FEET', unmeasured: true });
    // A wardrobe has no frame; legs as thick as a post are parts, not bars. Neither is "unmeasured".
    expect(frameLayerCondition({ ...TABLE, cylinders: [] }, scan)).toEqual({ run: false, skip: 'NO_FRAME', unmeasured: false });
    expect(frameLayerCondition({ ...TABLE, cylinders: [{ ...TABLE.cylinders[0]!, radiusFrom: 30, radiusTo: 30 }] }, scan)).toEqual({ run: false, skip: 'BAR_TOO_THICK', unmeasured: false });
    expect(frameLayerCondition({ ...TABLE, cylinders: [{ ...TABLE.cylinders[0]!, material: 'wood' }] }, scan)).toEqual({ run: false, skip: 'NO_FRAME', unmeasured: false });
    expect(frameLayerCondition(DRAFT, scan).run).toBe(true);
    expect(frameLayerCondition(null, scan)).toEqual({ run: false, skip: 'NO_FRAME', unmeasured: false });
  });

  it('slides a meets bar along whichever ring it starts on, and says so when it starts on none', () => {
    const geometry = draftGeometry(DRAFT, BOX);
    const marks = [...frameLandmarks(geometry, { feet: [{ name: 'F1', what: '', x: 695, y: 0, z: 640 }], bases: [], chains: [], loose: [] }), { name: 'up', what: '', x: 640, y: 200, z: 560 }];
    const arm = { id: 'arm', from: 'hoop@300', via: [{ at: 'hoop@300 + (-30, -75, 10)', bend: null }, { at: 'seat_cords.hub@0 + (10, -60, 15)', bend: null }], to: 'seat_cords.hub@0', mirror: 'x' as const, radius: null, equalLegs: true, straight: false, meets: { from: 'F1', through: 'up' }, photos: [], why: '' };
    const leg = { id: 'leg', from: 'F1', via: [], to: 'arm.meet', mirror: 'x' as const, radius: null, equalLegs: false, straight: true, meets: null, photos: [], why: '' };
    const built = barsToCylinders({ joints: [], bars: [leg, arm] }, marks, BOX, { material: 'frame', radius: 7, rings: geometry.rings });
    expect(built.refused).toEqual([]);
    expect(built.legs[0]!.fit).not.toBeNull();
    expect(built.legs[0]!.fit!.gap).toBeLessThan(2);
    expect(checkConnections(built.polylines, geometry, BOX).dangling).toEqual([]);
    const off = barsToCylinders({ joints: [], bars: [{ ...arm, from: 'F1 + (0, 300, 0)' }] }, marks, BOX, { material: 'frame', radius: 7, rings: geometry.rings });
    expect(off.notes.join(' ')).toContain('does not start on a ring');
    // A landmark called like a bar is still a landmark: "hoop.centre" resolves though a bar is named "hoop".
    const named = barsToCylinders({ joints: [], bars: [{ ...leg, id: 'hoop', to: 'hoop.centre' }] }, marks, BOX, { material: 'frame', radius: 7 });
    expect(named.refused).toEqual([]);
  });
});
