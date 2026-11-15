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
