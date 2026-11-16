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

type V3 = { x: number; y: number; z: number };
/** A photo's camera for the fixtures: where it stands, what it looks at, its lens (35 mm equivalent) and roll. */
export interface FixtureCamera { eye: V3; target: V3; focalMm: number; rollDeg: number }

/**
 * An independent pinhole projection (look-at form, not the code under test): forward = target − eye, right = forward × up,
 * up' = right × forward, the image turned by the roll about its centre, the focal length from the 35 mm equivalent on the
 * 43.27 mm diagonal. Returns 0..1000 of the photo's width and height, rounded to whole numbers as the model writes them.
 */
export function lookAtPoint(cam: FixtureCamera, p: V3, aspect = 1): { x: number; y: number } {
  const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
  const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
  const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
  const unit = (a: V3): V3 => { const n = Math.hypot(a.x, a.y, a.z); return { x: a.x / n, y: a.y / n, z: a.z / n }; };
  const f = unit(sub(cam.target, cam.eye));
  const r = unit(cross(f, { x: 0, y: 1, z: 0 }));
  const u = cross(r, f);
  const d = sub(p, cam.eye);
  const focal = (cam.focalMm * Math.hypot(aspect, 1)) / 43.27;
  const a = (focal * dot(r, d)) / dot(f, d);
  const b = (focal * dot(u, d)) / dot(f, d);
  const q = (cam.rollDeg * Math.PI) / 180;
  const [ar, br] = [a * Math.cos(q) - b * Math.sin(q), a * Math.sin(q) + b * Math.cos(q)];
  return { x: Math.round(((aspect / 2 + ar) / aspect) * 1000), y: Math.round((0.5 - br) * 1000) };
}

/** The eight corners of a box W × H × D by the names the pm-6 answer gives them. */
export function boxCornersMm(width: number, height: number, depth: number): Record<string, V3> {
  const out: Record<string, V3> = {};
  for (const [lr, x] of [['left', 0], ['right', width]] as const) {
    for (const [bf, z] of [['Back', 0], ['Front', depth]] as const) {
      for (const [ft, y] of [['Floor', 0], ['Top', height]] as const) out[`${lr}${bf}${ft}`] = { x, y, z };
    }
  }
  return out;
}

/** A view of the answer as the model writes it: the side, the outline (the box's extent in the photo) and the eight corners. */
export function lookAtView(photo: number, side: string, cam: FixtureCamera, box: { width: number; height: number; depth: number }, aspect = 1) {
  const corners = Object.entries(boxCornersMm(box.width, box.height, box.depth)).map(([name, p]) => ({ name, ...lookAtPoint(cam, p, aspect) }));
  const seen = corners;
  const clamp = (value: number) => Math.max(0, Math.min(1000, value));
  return {
    photo, side, corners,
    outline: { left: clamp(Math.min(...seen.map((p) => p.x))), top: clamp(Math.min(...seen.map((p) => p.y))), right: clamp(Math.max(...seen.map((p) => p.x))), bottom: clamp(Math.max(...seen.map((p) => p.y))) },
  };
}

/**
 * Part 8b (pm-6): the table's frame as three hand-held photos of aspect 1 (the stored 64 × 64 test photos) show it, through
 * the independent projection above, never the code under test. Image coordinates are 0..1000 of the photo's width and height.
 *  - Photo 0, FRONT: from 2.8 m, 1.5 m up, straight on (pitch about 26°), 26 mm lens, no roll.
 *  - Photo 1, DIAGONAL_LEFT: from the front-left corner (yaw −45°), 3.0 m, 1.7 m up (pitch about 28°), a 28.6 mm lens (10 %
 *    off the prior) and 2° of roll.
 *  - Photo 2, SIDE from the left: straight on (yaw −90°), 2.7 m, 1.4 m up (pitch about 23°), 26 mm lens, no roll.
 * FRONT and SIDE are exactly as a pm-5 answer's outline-only fit assumes (yaw 0 and −90, no roll, 26 mm), so the same views
 * without their corners stand for a pm-5 answer. The left legs of the table's draft: back (60, 0, 60) → (200, 720, 160),
 * front (60, 0, 930) → (200, 720, 830), each mirrored to the right; they stand on the floor and end under the top (its
 * underside is y = 720).
 */
export const TABLE_PHOTO_CAMERAS: readonly FixtureCamera[] = [
  { eye: { x: 900, y: 1500, z: 3000 }, target: { x: 900, y: 300, z: 495 }, focalMm: 26, rollDeg: 0 },
  { eye: { x: -1000, y: 1700, z: 2395 }, target: { x: 900, y: 300, z: 495 }, focalMm: 28.6, rollDeg: 2 },
  { eye: { x: -1600, y: 1400, z: 495 }, target: { x: 900, y: 350, z: 495 }, focalMm: 26, rollDeg: 0 },
];
const TABLE_BOX_MM = { width: 1800, height: 760, depth: 990 };
/** A point of the table (mm) in photo 0, 1 or 2. */
export const tablePhotoPoint = (photo: number, p: V3): { x: number; y: number } => lookAtPoint(TABLE_PHOTO_CAMERAS[photo]!, p);
const tableTraces = (points: readonly V3[]) => [0, 1, 2].map((photo) => ({ photo, points: points.map((p) => tablePhotoPoint(photo, p)) }));

export const TABLE_PHOTO_VIEWS = [
  lookAtView(0, 'NONE', TABLE_PHOTO_CAMERAS[0]!, TABLE_BOX_MM),
  lookAtView(1, 'LEFT', TABLE_PHOTO_CAMERAS[1]!, TABLE_BOX_MM),
  lookAtView(2, 'LEFT', TABLE_PHOTO_CAMERAS[2]!, TABLE_BOX_MM),
];
const traced = (id: string, traces: { photo: number; points: ({ x: number; y: number } | null)[] }[]) => ({
  id, mirror: 'x', radius: null, straight: true, bends: [], fromMeets: 'floor', toMeets: 'part top', traces, why: `${id}: from the floor to the underside of the top`,
});
/** The back left leg as each photo shows it (from the floor end to the top end). */
export const TABLE_BACK_LEG_TRACES = tableTraces([{ x: 60, y: 0, z: 60 }, { x: 200, y: 720, z: 160 }]);
/** The front left leg. */
export const TABLE_FRONT_LEG_TRACES = tableTraces([{ x: 60, y: 0, z: 930 }, { x: 200, y: 720, z: 830 }]);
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
 * through the three cameras above.
 */
export const TABLE_PHOTO_U_ANSWER = {
  ...TABLE_PHOTO_FRAME_ANSWER,
  topology: 'A U-shaped bar on each side: up from the floor at the back, along under the top, down to the floor at the front.',
  bars: [{
    ...traced('side_u', tableTraces([{ x: 60, y: 0, z: 60 }, { x: 60, y: 720, z: 60 }, { x: 60, y: 720, z: 930 }, { x: 60, y: 0, z: 930 }])),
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
 * The back leg's top end traced at the wrong height in the side photo (where 380 mm up is; the front and diagonal photos put
 * it at 720): the photos contradict each other by far more than the tolerance (54 mm for this box).
 */
export const TABLE_PHOTO_FRAME_CONTRADICTS = {
  ...TABLE_PHOTO_FRAME_ANSWER,
  bars: [traced('front_leg', TABLE_FRONT_LEG_TRACES), traced('back_leg', [TABLE_BACK_LEG_TRACES[0]!, TABLE_BACK_LEG_TRACES[1]!, { photo: 2, points: [tablePhotoPoint(2, { x: 60, y: 0, z: 60 }), tablePhotoPoint(2, { x: 200, y: 380, z: 160 })] }])],
};
