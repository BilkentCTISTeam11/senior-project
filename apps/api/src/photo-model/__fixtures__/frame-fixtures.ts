/**
 * OC-10a part 8: a product with a frame of thin metal bars, its scan as the worker stores it, and frame answers, for the
 * runner's specs and its database check. The table of part 4's measurement (`frame.spec.ts`, "a frame for any product"): a
 * solid top on four thin steel legs, no ring; the scan shows its four feet and the legs rising from them. No test framework
 * is imported here.
 */
const repeat = { count: 1, step: { x: 0, y: 0, z: 0 } };

/** The declared size in metres (1800 x 990 x 760 mm). */
export const TABLE_SIZE = { width: 1.8, depth: 0.99, height: 0.76 } as const;

/** The table's draft: one top, one leg cylinder mirrored to four, in steel of 12 to 14 mm radius (under D4's 15 mm). */
export const TABLE_DRAFT: Record<string, unknown> = {
  summary: 'table', shapeClass: 'table',
  materials: [{ id: 'wood', preset: 'wood_matte', color: '#c9a36b', sample: null, swatch: null }, { id: 'steel', preset: 'metal_painted', color: '#222222', sample: null, swatch: null }],
  boxes: [{ id: 'top', role: 'top', min: { x: 0, y: 720, z: 0 }, max: { x: 1800, y: 760, z: 990 }, bevel: 0, material: 'wood', mirror: 'none', repeat, photo: false }],
  cylinders: [{ id: 'leg', role: 'leg', section: 'round', from: { x: 60, y: 0, z: 60 }, to: { x: 200, y: 720, z: 160 }, radiusFrom: 12, radiusTo: 14, material: 'steel', mirror: 'xz', repeat }],
  fronts: [], rings: [], panels: [], frontPhoto: null,
  uncertain: ['Are the legs welded to a frame under the top?'],
};

const foot = (id: string, x: number, z: number) => ({ id, x, y: 0, z, sizeX: 24, sizeZ: 24, count: 30 });
const cut = (id: string, x: number, z: number) => ({ id, x, y: 0, z, sizeX: 26, sizeZ: 26, count: 30 });

/** The worker's measure of the table's scan (`ScanMeasure`), usable, four feet. */
export const TABLE_MEASURE = {
  alignment: { yawDeg: 0, symmetry: 0.9, topZmm: 0, method: 'test', trusted: true, symmetryThreshold: 0.6, frontBackSymmetry: 0.9, facing: 'symmetric' },
  footprint: { long: 1800, short: 990, angleDeg: 0 },
  size: { verdict: 'MATCH', scan: { long: 1800, short: 990, height: 760 }, declared: { long: 1800, short: 990, height: 760 }, worst: 1, worstDimension: 'long', thresholds: { record: 1.15, ask: 1.35 } },
  landmarksUsable: true, landmarksBlockedBy: [],
  scanSize: { x: 1800, y: 760, z: 990 }, declared: { x: 1800, y: 760, z: 990 },
  feet: [foot('F1', 60, 60), foot('F2', 1740, 60), foot('F3', 60, 930), foot('F4', 1740, 930)],
  bases: [],
  slices: [40, 80, 120].map((y) => ({ y, clusters: [cut(`S${y}.1`, 60 + y * 0.19, 60 + y * 0.14), cut(`S${y}.2`, 1740 - y * 0.19, 60 + y * 0.14), cut(`S${y}.3`, 60 + y * 0.19, 930 - y * 0.14), cut(`S${y}.4`, 1740 - y * 0.19, 930 - y * 0.14)] })),
  stray: { triangles: 0, pieces: 0 },
};

/** The run's `scan_measure` as the scan job writes it (part 3c). */
export const TABLE_SCAN_ROW: Record<string, unknown> = { schemaVersion: 1, scanAssetId: 'scan-1', sourceFormat: 'GLB', inputSha256: 'ab'.repeat(32), measure: TABLE_MEASURE };

/** The same scan, its landmarks blocked (the turn could not be trusted): the frame is unmeasured. */
export const TABLE_SCAN_BLOCKED: Record<string, unknown> = { ...TABLE_SCAN_ROW, measure: { ...TABLE_MEASURE, landmarksUsable: false, landmarksBlockedBy: ['YAW_UNTRUSTED'] } };

const leg = (id: string, from: string, to: string) => ({ id, from, via: [], to, mirror: 'x', radius: null, straight: true, equalLegs: false, meets: null, photos: [0], why: `${id}: from the floor to the top` });

/** A frame answer whose four legs (two bars, mirrored) end on the floor and under the top. */
export const TABLE_FRAME_ANSWER = {
  topology: 'Four straight legs, one at each corner, from the floor to the underside of the top.',
  joints: [],
  bars: [leg('front_leg', 'F4', 'top.under.front-right + (-197, 0, -131)'), leg('back_leg', 'F2', 'top.under.back-right + (-197, 0, 131)')],
  questions: [{ kind: 'YES_NO', subject: 'BAR_PRESENT', part: '', text: 'Bacakların arasında bir alt çıta var mı?', options: [], photo: null }],
  uncertain: [],
};

/** The same frame, its front legs stopping 60 mm under the top: two ends in the air, which the fix is told about. */
export const TABLE_FRAME_LOOSE = {
  ...TABLE_FRAME_ANSWER,
  bars: [leg('front_leg', 'F4', 'top.under.front-right + (-197, -60, -131)'), leg('back_leg', 'F2', 'top.under.back-right + (-197, 0, 131)')],
};

/** One mirrored bar only: two legs instead of four (bars dropped). */
export const TABLE_FRAME_TWO_LEGS = { ...TABLE_FRAME_ANSWER, bars: [leg('back_leg', 'F2', 'top.under.back-right + (-197, 0, 131)')] };

// ------------------------------------------------------------------------------------------------ part 8b: traced in photos

/**
 * Part 8b: the table's frame traced in three photos of aspect 1 (the stored 64 × 64 test photos), worked out by hand, not with
 * the code under test. Each camera is level (pitch 0); image coordinates are 0..1000 of the photo's width and height.
 *  - Photo 0, FRONT: scale 0.0005 per mm. x → 0.5·x + 50; y → 690 − 0.5·y. Outline 50..950 across, 310..690 down.
 *  - Photo 1, DIAGONAL_LEFT: yaw −45°, scale 0.0004. x, z → 500 + 0.28284·((x − 900) + (z − 495)); y → 652 − 0.4·y. Outline
 *    across (1800 + 990)·0.7071·0.4 = 789: 106..894; 348..652 down.
 *  - Photo 2, SIDE from the left: yaw −90°, scale 0.0008. z → 0.8·z + 104; y → 804 − 0.8·y. Outline 104..896, 196..804.
 * The left legs of the table's draft: back (60, 0, 60) → (200, 720, 160), front (60, 0, 930) → (200, 720, 830), each mirrored
 * to the right; they stand on the floor and end under the top (its underside is y = 720).
 */
export const TABLE_PHOTO_VIEWS = [
  { photo: 0, side: 'NONE', outline: { left: 50, top: 310, right: 950, bottom: 690 } },
  { photo: 1, side: 'LEFT', outline: { left: 106, top: 348, right: 894, bottom: 652 } },
  { photo: 2, side: 'LEFT', outline: { left: 104, top: 196, right: 896, bottom: 804 } },
];
const traced = (id: string, traces: { photo: number; points: ({ x: number; y: number } | null)[] }[]) => ({
  id, mirror: 'x', radius: null, straight: true, bends: [], fromMeets: 'floor', toMeets: 'part top', traces, why: `${id}: from the floor to the underside of the top`,
});
/** The back left leg as each photo shows it (from the floor end to the top end). */
export const TABLE_BACK_LEG_TRACES = [
  { photo: 0, points: [{ x: 80, y: 690 }, { x: 150, y: 330 }] },
  { photo: 1, points: [{ x: 139, y: 652 }, { x: 207, y: 364 }] },
  { photo: 2, points: [{ x: 152, y: 804 }, { x: 232, y: 228 }] },
];
/** The front left leg. */
export const TABLE_FRONT_LEG_TRACES = [
  { photo: 0, points: [{ x: 80, y: 690 }, { x: 150, y: 330 }] },
  { photo: 1, points: [{ x: 386, y: 652 }, { x: 397, y: 364 }] },
  { photo: 2, points: [{ x: 848, y: 804 }, { x: 768, y: 228 }] },
];
/** A traced answer whose four legs (two bars, mirrored) stand on the floor and end under the top, seen in three photos. */
export const TABLE_PHOTO_FRAME_ANSWER = {
  topology: 'Four straight legs, one at each corner, from the floor to the underside of the top.',
  views: TABLE_PHOTO_VIEWS,
  bars: [traced('front_leg', TABLE_FRONT_LEG_TRACES), traced('back_leg', TABLE_BACK_LEG_TRACES)],
  questions: [{ kind: 'YES_NO', subject: 'BAR_PRESENT', part: '', text: 'Bacakların arasında bir alt çıta var mı?', options: [], photo: null }],
  uncertain: [],
};
/**
 * A U bar on each side instead (from the floor at the back up to the top's underside, along under it to the front, down to
 * the floor), mirrored: two bars on four floor contacts. Corners (60, 0, 60), (60, 720, 60), (60, 720, 930), (60, 0, 930),
 * through the three cameras above. Its corners differ only in z and y, so the diagonal is fitted from its outline (corners
 * of one x cannot fix it), and the fit still agrees within the tolerance.
 */
export const TABLE_PHOTO_U_ANSWER = {
  ...TABLE_PHOTO_FRAME_ANSWER,
  topology: 'A U-shaped bar on each side: up from the floor at the back, along under the top, down to the floor at the front.',
  bars: [{
    ...traced('side_u', [
      { photo: 0, points: [{ x: 80, y: 690 }, { x: 80, y: 330 }, { x: 80, y: 330 }, { x: 80, y: 690 }] },
      { photo: 1, points: [{ x: 139, y: 652 }, { x: 139, y: 364 }, { x: 385, y: 364 }, { x: 385, y: 652 }] },
      { photo: 2, points: [{ x: 152, y: 804 }, { x: 152, y: 228 }, { x: 848, y: 228 }, { x: 848, y: 804 }] },
    ]),
    straight: false, bends: [null, null], toMeets: 'floor', why: 'side_u: a U bar on the floor at both ends, along under the top',
  }],
};
/** The same frame traced in the front photo only: no corner is seen in two photos. */
export const TABLE_PHOTO_FRAME_ONE_VIEW = {
  ...TABLE_PHOTO_FRAME_ANSWER,
  views: [TABLE_PHOTO_VIEWS[0]],
  bars: [traced('front_leg', TABLE_FRONT_LEG_TRACES.slice(0, 1)), traced('back_leg', TABLE_BACK_LEG_TRACES.slice(0, 1))],
};
/**
 * The back leg's top end traced at the wrong height in the side photo (y 500 there is 380 mm up; the front and diagonal photos
 * put it at 720): the photos contradict each other by far more than the tolerance (54 mm for this box).
 */
export const TABLE_PHOTO_FRAME_CONTRADICTS = {
  ...TABLE_PHOTO_FRAME_ANSWER,
  bars: [traced('front_leg', TABLE_FRONT_LEG_TRACES), traced('back_leg', [TABLE_BACK_LEG_TRACES[0]!, TABLE_BACK_LEG_TRACES[1]!, { photo: 2, points: [{ x: 152, y: 804 }, { x: 232, y: 500 }] }])],
};
