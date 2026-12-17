/**
 * OC-10a part 8b, pm-7: synthetic answers of the landmark form for `frame-landmarks.spec.ts` and the runner's specs. Every
 * observation is made by the fixtures' independent look-at projection (`lookAtPoint`), never the code under test, and rounded
 * to whole numbers as the model writes them. No test framework is imported here.
 *
 * The round open chair: the owner's Corta chair in synthetic form (820 × 700 × 800 mm). An oval hoop (semi-axes 410 mm across
 * and 330 mm in its plane) tilted back 50° from upright, its top in the middle at (410, 800, 0) (the product's highest and
 * backmost point) and its front in the middle at (410, 376, 506); two bent front legs from feet at the front face up to the
 * hoop's lower front, two straight back legs up to its upper back, and a low side rail between each pair (all mirrored).
 */
import { lookAtPoint, TABLE_PHOTO_CAMERAS, type FixtureCamera } from './frame-fixtures';

type V3 = { x: number; y: number; z: number };

export const CHAIR_BOX = { width: 820, depth: 700, height: 800 } as const;
const C = { x: 410, y: 800 - 330 * Math.cos(50 * Math.PI / 180), z: 330 * Math.sin(50 * Math.PI / 180) };
/** A point of the hoop's centre line at angle t (degrees; 90 is its top, −90 its front). */
export const hoopPoint = (t: number): V3 => {
  const [c, s] = [Math.cos(t * Math.PI / 180), Math.sin(t * Math.PI / 180)];
  return { x: C.x + 410 * c, y: C.y + 330 * s * Math.cos(50 * Math.PI / 180), z: C.z - 330 * s * Math.sin(50 * Math.PI / 180) };
};

/** The chair's points in mm (the left ones; their twins mirrored about x = 410). */
export const CHAIR_POINTS: Record<string, V3> = {
  fl: { x: 120, y: 0, z: 700 }, fr: { x: 700, y: 0, z: 700 },
  bl: { x: 130, y: 0, z: 60 }, br: { x: 690, y: 0, z: 60 },
  j_back_left: hoopPoint(120), j_back_right: { ...hoopPoint(120), x: 820 - hoopPoint(120).x },
  j_front_left: hoopPoint(-120), j_front_right: { ...hoopPoint(-120), x: 820 - hoopPoint(-120).x },
  hoop_top: hoopPoint(90), hoop_front: hoopPoint(-90),
};

/** The declared points, as the model would write them. */
export const CHAIR_DECLARED = [
  { name: 'fl', kind: 'FOOT', twin: 'fr', touches: ['front'], leftRight: 'LEFT', frontBack: 'FRONT', what: 'front left foot' },
  { name: 'fr', kind: 'FOOT', twin: 'fl', touches: ['front'], leftRight: 'RIGHT', frontBack: 'FRONT', what: 'front right foot' },
  { name: 'bl', kind: 'FOOT', twin: 'br', touches: [], leftRight: 'LEFT', frontBack: 'BACK', what: 'back left foot' },
  { name: 'br', kind: 'FOOT', twin: 'bl', touches: [], leftRight: 'RIGHT', frontBack: 'BACK', what: 'back right foot' },
  { name: 'j_back_left', kind: 'JOINT', twin: 'j_back_right', touches: [], leftRight: 'LEFT', frontBack: 'BACK', what: 'back left leg meets the hoop' },
  { name: 'j_back_right', kind: 'JOINT', twin: 'j_back_left', touches: [], leftRight: 'RIGHT', frontBack: 'BACK', what: 'back right leg meets the hoop' },
  { name: 'j_front_left', kind: 'JOINT', twin: 'j_front_right', touches: [], leftRight: 'LEFT', frontBack: 'MIDDLE', what: 'front left leg meets the hoop' },
  { name: 'j_front_right', kind: 'JOINT', twin: 'j_front_left', touches: [], leftRight: 'RIGHT', frontBack: 'MIDDLE', what: 'front right leg meets the hoop' },
  { name: 'hoop_top', kind: 'POINT', twin: 'hoop_top', touches: ['top', 'back'], leftRight: 'MIDDLE', frontBack: 'BACK', what: 'the hoop\'s top, in the middle' },
  { name: 'hoop_front', kind: 'POINT', twin: 'hoop_front', touches: [], leftRight: 'MIDDLE', frontBack: 'MIDDLE', what: 'the hoop\'s front edge, in the middle' },
] as const;

/** Which points each photo shows (a leg or joint behind the bowl is hidden). */
export const CHAIR_VISIBLE: readonly (readonly string[])[] = [
  ['fl', 'fr', 'bl', 'br', 'j_front_left', 'j_front_right', 'j_back_right', 'hoop_top', 'hoop_front'],
  ['fl', 'fr', 'bl', 'j_front_left', 'j_front_right', 'j_back_left', 'hoop_top', 'hoop_front'],
  ['fl', 'fr', 'bl', 'br', 'j_front_right', 'j_back_right', 'j_back_left', 'hoop_top', 'hoop_front'],
];

const TARGET = { x: 410, y: 350, z: 350 };
/**
 * Hand-held 3:4 portrait photos: FRONT from 1.61 m looking down 29.7° with a 23.4 mm lens; DIAGONAL_LEFT from 1.80 m, 38°
 * down, 28.6 mm, roll −3°; SIDE from the right, 1.41 m, 22.9° down, 26 mm, roll 1.5°.
 */
export const CHAIR_CAMERAS: readonly FixtureCamera[] = [
  { eye: { x: 430, y: 1150, z: 1750 }, target: TARGET, focalMm: 23.4, rollDeg: 0 },
  { eye: { x: -590, y: 1455, z: 1350 }, target: TARGET, focalMm: 28.6, rollDeg: -3 },
  { eye: { x: 1710, y: 900, z: 350 }, target: TARGET, focalMm: 26, rollDeg: 1.5 },
];
export const CHAIR_SLOTS = ['FRONT', 'DIAGONAL_LEFT', 'SIDE'] as const;
export const CHAIR_ASPECT = 0.75;
/** The cameras moved along their line of sight to `scale` of their distance (0.62: about 1 m; 1.25: about 2 m). */
export const chairCamerasAt = (scale: number): FixtureCamera[] =>
  CHAIR_CAMERAS.map((cam) => ({ ...cam, eye: { x: TARGET.x + (cam.eye.x - TARGET.x) * scale, y: TARGET.y + (cam.eye.y - TARGET.y) * scale, z: TARGET.z + (cam.eye.z - TARGET.z) * scale } }));

/** A fixed pattern of errors up to `size` of 1000 (the model's marks by eye), different for every photo, point and axis. */
export const wobble = (size: number, photo: number, index: number, axis: 0 | 1): number => {
  const pattern = [9, -12, 5, -7, 12, 3, -4, 11, -10, 6, -2, 8, -11, 1, 7, -9];
  return Math.round((pattern[(index * 3 + photo * 5 + axis * 7) % pattern.length]! * size) / 12);
};

export interface ChairOptions {
  cameras?: readonly FixtureCamera[];
  /** Up to this many thousandths of error on every mark and traced point (a fixed pattern). */
  noise?: number;
  /** The true points, when they differ from `CHAIR_POINTS` (the declared hints stay). */
  points?: Record<string, V3>;
  visible?: readonly (readonly string[])[];
  declared?: readonly object[];
}

/** The round chair as a pm-7 answer: points, each photo's marks, the bars traced (their ends where the points are marked). */
export function chairAnswer(options: ChairOptions = {}) {
  const cameras = options.cameras ?? CHAIR_CAMERAS;
  const points = options.points ?? CHAIR_POINTS;
  const visible = options.visible ?? CHAIR_VISIBLE;
  const noise = options.noise ?? 0;
  const names = Object.keys(CHAIR_POINTS);
  const seen = (photo: number, p: V3, index: number) => {
    const q = lookAtPoint(cameras[photo]!, p, CHAIR_ASPECT);
    return { x: q.x + wobble(noise, photo, index, 0), y: q.y + wobble(noise, photo, index, 1) };
  };
  const mark = (photo: number, name: string) => seen(photo, points[name]!, names.indexOf(name));
  // A point outside the photo is not marked (the model cannot see it).
  const inside = (q: { x: number; y: number }) => q.x >= 0 && q.x <= 1000 && q.y >= 0 && q.y <= 1000;
  const views = cameras.map((_cam, photo) => ({ photo, marks: visible[photo]!.map((name) => ({ point: name, ...mark(photo, name) })).filter(inside) }));
  const p = points;
  const frontBend = { x: 150, y: 250, z: 600 };
  const backLeg = (y: number) => ({ x: p.bl!.x + ((p.j_back_left!.x - p.bl!.x) * y) / p.j_back_left!.y, y, z: p.bl!.z + ((p.j_back_left!.z - p.bl!.z) * y) / p.j_back_left!.y });
  const frontLeg = (k: number) => ({ x: p.fl!.x + (frontBend.x - p.fl!.x) * k, y: p.fl!.y + (frontBend.y - p.fl!.y) * k, z: p.fl!.z + (frontBend.z - p.fl!.z) * k });
  const railEnds = [frontLeg(0.4), backLeg(100)];
  const trace = (photos: number[], corners: (V3 | string)[], salt: number) => photos.map((photo) => ({
    photo, points: corners.map((c, k) => (typeof c === 'string' ? mark(photo, c) : seen(photo, c, 20 + salt + k))),
  }));
  const bar = (id: string, from: string, to: string, corners: (V3 | string)[], photos: number[], fromMeets: string, toMeets: string, salt: number) => ({
    id, mirror: 'x', radius: null, straight: corners.length === 2, bends: corners.slice(1, -1).map(() => null), from, to, fromMeets, toMeets,
    traces: trace(photos, corners, salt), why: id,
  });
  return {
    topology: 'Four legs on the floor in mirrored pairs: bent front legs up to the hoop\'s lower front, straight back legs up to its upper back, a low rail on each side.',
    points: options.declared ?? CHAIR_DECLARED,
    views,
    bars: [
      bar('front_leg', 'fl', 'j_front_left', ['fl', frontBend, 'j_front_left'], [0, 1, 2], 'floor', '', 0),
      bar('back_leg', 'bl', 'j_back_left', ['bl', 'j_back_left'], [1, 2], 'floor', '', 3),
      bar('side_rail', '', '', railEnds, [0, 1, 2], 'bar front_leg', 'bar back_leg', 6),
    ],
    questions: [], uncertain: [],
  };
}

/** The front leg's bend and the rail's ends in mm, for the checks. */
export const CHAIR_FRONT_BEND = { x: 150, y: 250, z: 600 };
export const chairRailEnds = (p: Record<string, V3> = CHAIR_POINTS): V3[] => {
  const k = 0.4;
  const front = { x: p.fl!.x + (CHAIR_FRONT_BEND.x - p.fl!.x) * k, y: p.fl!.y + (CHAIR_FRONT_BEND.y - p.fl!.y) * k, z: p.fl!.z + (CHAIR_FRONT_BEND.z - p.fl!.z) * k };
  const y = 100;
  const back = { x: p.bl!.x + ((p.j_back_left!.x - p.bl!.x) * y) / p.j_back_left!.y, y, z: p.bl!.z + ((p.j_back_left!.z - p.bl!.z) * y) / p.j_back_left!.y };
  return [front, back];
};

// ------------------------------------------------------------------------------------------------ the table, pm-7

/**
 * The table of `frame-fixtures.ts` (1800 × 990 × 760, a top on four straight legs) as a pm-7 answer through the same three
 * photos: its four feet, the four leg tops under the top (y = 720) and the top's four corners (sharp, on two side faces and
 * the top). Each leg is traced from its foot to its top in every photo.
 */
const TABLE_POINTS: Record<string, V3> = {
  fl: { x: 60, y: 0, z: 930 }, fr: { x: 1740, y: 0, z: 930 }, bl: { x: 60, y: 0, z: 60 }, br: { x: 1740, y: 0, z: 60 },
  top_fl: { x: 200, y: 720, z: 830 }, top_fr: { x: 1600, y: 720, z: 830 }, top_bl: { x: 200, y: 720, z: 160 }, top_br: { x: 1600, y: 720, z: 160 },
  corner_fl: { x: 0, y: 760, z: 990 }, corner_fr: { x: 1800, y: 760, z: 990 }, corner_bl: { x: 0, y: 760, z: 0 }, corner_br: { x: 1800, y: 760, z: 0 },
};
const declared = (name: string, kind: string, twin: string, touches: string[], leftRight: string, frontBack: string) => ({ name, kind, twin, touches, leftRight, frontBack, what: name });
export const TABLE_LANDMARK_ANSWER = {
  topology: 'Four straight legs, one at each corner, from the floor to the underside of the top.',
  points: [
    declared('fl', 'FOOT', 'fr', [], 'LEFT', 'FRONT'), declared('fr', 'FOOT', 'fl', [], 'RIGHT', 'FRONT'),
    declared('bl', 'FOOT', 'br', [], 'LEFT', 'BACK'), declared('br', 'FOOT', 'bl', [], 'RIGHT', 'BACK'),
    declared('top_fl', 'JOINT', 'top_fr', [], 'LEFT', 'FRONT'), declared('top_fr', 'JOINT', 'top_fl', [], 'RIGHT', 'FRONT'),
    declared('top_bl', 'JOINT', 'top_br', [], 'LEFT', 'BACK'), declared('top_br', 'JOINT', 'top_bl', [], 'RIGHT', 'BACK'),
    declared('corner_fl', 'POINT', 'corner_fr', ['top', 'left', 'front'], 'LEFT', 'FRONT'), declared('corner_fr', 'POINT', 'corner_fl', ['top', 'right', 'front'], 'RIGHT', 'FRONT'),
    declared('corner_bl', 'POINT', 'corner_br', ['top', 'left', 'back'], 'LEFT', 'BACK'), declared('corner_br', 'POINT', 'corner_bl', ['top', 'right', 'back'], 'RIGHT', 'BACK'),
  ],
  views: [0, 1, 2].map((photo) => ({
    photo,
    marks: Object.entries(TABLE_POINTS).filter(([name]) => !(photo === 2 && name.endsWith('r') && !name.startsWith('corner'))).map(([point, p]) => ({ point, ...lookAtPoint(TABLE_PHOTO_CAMERAS[photo]!, p) })),
  })),
  bars: [
    { id: 'front_leg', mirror: 'x', radius: null, straight: true, bends: [], from: 'fl', to: 'top_fl', fromMeets: 'floor', toMeets: 'part top', why: 'front left leg', traces: [0, 1, 2].map((photo) => ({ photo, points: [TABLE_POINTS.fl!, TABLE_POINTS.top_fl!].map((p) => lookAtPoint(TABLE_PHOTO_CAMERAS[photo]!, p)) })) },
    { id: 'back_leg', mirror: 'x', radius: null, straight: true, bends: [], from: 'bl', to: 'top_bl', fromMeets: 'floor', toMeets: 'part top', why: 'back left leg', traces: [0, 1, 2].map((photo) => ({ photo, points: [TABLE_POINTS.bl!, TABLE_POINTS.top_bl!].map((p) => lookAtPoint(TABLE_PHOTO_CAMERAS[photo]!, p)) })) },
  ],
  questions: [], uncertain: [],
};
