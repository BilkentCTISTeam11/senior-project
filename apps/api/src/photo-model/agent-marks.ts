/**
 * OC-27 D (spec §5.0h, owner option 1, `sc-4e`): the points the agent marks in `measure` and the FRONT photo's camera solved
 * from them. A single photo cannot place unknown points in depth, so every marked frame-view photo (front, diagonal, side) takes
 * part in the solve (`solveLandmarkFrame`, the declared box as the metric anchor; never the table or a build, so the camera
 * does not absorb the errors the outline should show), but only the FRONT photo's camera is kept, and only when its own marks
 * fit it closely: the side and diagonal cameras were 40-80 mm off on the recorded armchair (§5.0h) and are never drawn. Read
 * leniently: a mark that does not read is left out with a line; nothing here refuses a table. Pure and deterministic, so
 * `measure`'s answer is the same on every path of a turn.
 */
import { photoFrameToleranceMm, type PhotoFrameView } from './frame-photos';
import { LANDMARK_FACES, landmarkNameOf, solveLandmarkFrame, type LandmarkFace, type PhotoLandmark, type PhotoMark } from './frame-landmarks';
import type { PhotoSize } from './agent-tools';

export const MARK_KINDS = ['foot', 'joint', 'point'] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

/** One marked point: where it is in each photo (ORIGINAL px), its kind, twin, the box faces it lies on and a rough place (mm, the build's axes). */
export interface MarkPoint {
  name: string;
  kind: MarkKind;
  /** Its mirror twin's name, its own name on the centre plane, '' for none. */
  twin: string;
  touches: LandmarkFace[];
  /** Rough place on the build's axes (x across, centre 0; y depth, front -D/2; z up), mm: only to start the solve. */
  near?: [number, number, number];
  at: { photo: number; x: number; y: number }[];
}

/** The front photo's camera as the table keeps it (rounded, so a re-drawn overlay uses exactly the same numbers). */
export interface FrontCamera {
  photo: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  /** Focal length in image units (the photo's height = 1). */
  focal: number;
  /** The camera's centre, mm, in the solve's box frame (corner origin, y up, the front at z = D). */
  at: { x: number; y: number; z: number };
  aspect: number;
  /** The front photo's marks' RMS error, mm at their depth. */
  rmsMm: number;
  /** How many of the front photo's marks the solve used. */
  marks: number;
}

export const MARKS_MAX_POINTS = 24;
export const MARKS_MAX_PER_POINT = 8;
/** The front camera is kept only when its own marks miss it by at most this (RMS, mm); §5.0h: the front fit was 8.2 mm. */
export const FRONT_RMS_MAX_MM = 15;
/** ... and it looks at the front: yaw within this, roll within this (degrees). */
export const FRONT_YAW_MAX_DEG = 25;
export const FRONT_ROLL_MAX_DEG = 10;
/** ... and it looks level or down at the product (code review: §5.0h's mislabelled side photo came out at pitch -12°). */
export const FRONT_PITCH_MIN_DEG = -5;
/** At least this many of the front photo's marks in the solve. */
export const FRONT_MARKS_MIN = 4;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const round = (value: number, digits: number): number => Math.round(value * 10 ** digits) / 10 ** digits;

export const MARKS_DROPPED = {
  notList: 'marks: give a list of points',
  over: `marks: at most ${MARKS_MAX_POINTS} points; the rest were left out`,
  shape: (k: number): string => `mark ${k}: needs point (a name) and at (a list of [photo, x, y] in ORIGINAL pixels)`,
  twice: (k: number, name: string): string => `mark ${k}: point ${name} is named twice; the first one counts`,
  outside: (name: string, photo: number): string => `point ${name}: its mark in photo ${photo} is not inside that photo (ORIGINAL pixels)`,
} as const;

/** `measure`'s `marks`, read leniently: a point without a name or a readable mark is left out with a line. */
export function marksOfInput(value: unknown, photos: readonly PhotoSize[]): { points: MarkPoint[]; dropped: string[] } {
  if (!Array.isArray(value)) return { points: [], dropped: [MARKS_DROPPED.notList] };
  const points: MarkPoint[] = [];
  const dropped: string[] = [];
  let over = false;
  value.forEach((raw: unknown, index) => {
    const k = index + 1;
    if (points.length >= MARKS_MAX_POINTS) {
      if (!over) dropped.push(MARKS_DROPPED.over);
      over = true;
      return;
    }
    const name = isRecord(raw) ? landmarkNameOf(raw.point) : '';
    if (!isRecord(raw) || !name || !Array.isArray(raw.at)) { dropped.push(MARKS_DROPPED.shape(k)); return; }
    if (points.some((point) => point.name === name)) { dropped.push(MARKS_DROPPED.twice(k, name)); return; }
    const at: MarkPoint['at'] = [];
    for (const entry of raw.at.slice(0, 2 * MARKS_MAX_PER_POINT)) {
      if (!Array.isArray(entry) || entry.length !== 3 || !entry.every(finite)) continue;
      const [photo, x, y] = entry as [number, number, number];
      const size = Number.isInteger(photo) && photo >= 0 ? photos[photo] : undefined;
      if (!size || x < 0 || y < 0 || x > size.width || y > size.height) {
        dropped.push(MARKS_DROPPED.outside(name, Number.isInteger(photo) ? photo : -1));
        continue;
      }
      if (at.some((mark) => mark.photo === photo)) continue;
      at.push({ photo, x: round(x, 1), y: round(y, 1) });
      if (at.length >= MARKS_MAX_PER_POINT) break;
    }
    if (at.length === 0) { dropped.push(MARKS_DROPPED.shape(k)); return; }
    const touches = [...new Set((Array.isArray(raw.touches) ? raw.touches : []).filter((face): face is LandmarkFace => LANDMARK_FACES.includes(face as LandmarkFace)))];
    const near = Array.isArray(raw.near) && raw.near.length === 3 && raw.near.every(finite) ? (raw.near.map((v) => round(v as number, 1)) as [number, number, number]) : undefined;
    const kind = typeof raw.kind === 'string' ? MARK_KINDS.find((each) => each === raw.kind!.toString().toLowerCase()) ?? 'point' : 'point';
    points.push({ name, kind, twin: landmarkNameOf(raw.twin), touches, ...(near ? { near } : {}), at });
  });
  return { points, dropped };
}

/** A stored table's marks read back; anything that does not read is left out. */
export function marksOfStored(value: unknown): MarkPoint[] {
  if (!Array.isArray(value)) return [];
  const out: MarkPoint[] = [];
  for (const raw of value.slice(0, MARKS_MAX_POINTS)) {
    if (!isRecord(raw) || typeof raw.name !== 'string' || landmarkNameOf(raw.name) !== raw.name || !Array.isArray(raw.at)) continue;
    const at = raw.at.filter((m): m is { photo: number; x: number; y: number } => isRecord(m) && Number.isInteger(m.photo) && (m.photo as number) >= 0 && finite(m.x) && finite(m.y))
      .slice(0, MARKS_MAX_PER_POINT).map((m) => ({ photo: m.photo, x: m.x, y: m.y }));
    if (at.length === 0) continue;
    const kind = MARK_KINDS.find((each) => each === raw.kind) ?? 'point';
    const touches = (Array.isArray(raw.touches) ? raw.touches : []).filter((face): face is LandmarkFace => LANDMARK_FACES.includes(face as LandmarkFace));
    const near = Array.isArray(raw.near) && raw.near.length === 3 && raw.near.every(finite) ? (raw.near as [number, number, number]) : undefined;
    out.push({ name: raw.name, kind, twin: typeof raw.twin === 'string' ? landmarkNameOf(raw.twin) : '', touches, ...(near ? { near } : {}), at });
  }
  return out;
}

/** A stored front camera read back, or null. */
export function frontCameraOfStored(value: unknown): FrontCamera | null {
  if (!isRecord(value) || !isRecord(value.at)) return null;
  const { photo, yawDeg, pitchDeg, rollDeg, focal, aspect, rmsMm, marks } = value;
  if (!Number.isInteger(photo) || (photo as number) < 0 || ![yawDeg, pitchDeg, rollDeg, focal, aspect, rmsMm].every(finite) || !Number.isInteger(marks)) return null;
  if (![value.at.x, value.at.y, value.at.z].every(finite) || !((focal as number) > 0) || !((aspect as number) > 0)) return null;
  return {
    photo: photo as number, yawDeg: yawDeg as number, pitchDeg: pitchDeg as number, rollDeg: rollDeg as number, focal: focal as number,
    at: { x: value.at.x as number, y: value.at.y as number, z: value.at.z as number }, aspect: aspect as number, rmsMm: rmsMm as number, marks: marks as number,
  };
}

const ACROSS = (x: number, W: number) => (x < -W / 6 ? 'LEFT' : x > W / 6 ? 'RIGHT' : 'MIDDLE') as PhotoLandmark['leftRight'];
const ALONG = (y: number, D: number) => (y < -D / 6 ? 'FRONT' : y > D / 6 ? 'BACK' : 'MIDDLE') as PhotoLandmark['frontBack'];

/**
 * The front photo's camera from the marks (`views`: the set's frame-view photos; `box`: the declared size, mm). The camera,
 * or why there is none (one short clause, the agent's words: photos and point names only).
 */
export function frontCameraOf(points: readonly MarkPoint[], views: readonly PhotoFrameView[], photos: readonly PhotoSize[], box: { W: number; D: number; H: number }): { camera: FrontCamera } | { why: string } {
  const fronts = views.filter((view) => view.slot === 'FRONT');
  if (fronts.length === 0) return { why: 'the photo set has no front photo' };
  const frontMarked = fronts.filter((view) => points.some((point) => point.at.some((mark) => mark.photo === view.photo)));
  if (frontMarked.length === 0) return { why: `no mark is in the front photo (photo ${fronts.map((view) => view.photo).join(' or ')})` };
  const inSolve = new Set(views.map((view) => view.photo));
  const landmarks: PhotoLandmark[] = points.map((point) => ({
    name: point.name, kind: point.kind === 'foot' ? 'FOOT' : point.kind === 'joint' ? 'JOINT' : 'POINT', twin: point.twin, touches: point.touches,
    leftRight: point.near ? ACROSS(point.near[0], box.W) : 'MIDDLE', frontBack: point.near ? ALONG(point.near[1], box.D) : 'MIDDLE', what: '',
  }));
  const marks = new Map<number, PhotoMark[]>();
  for (const point of points) {
    for (const mark of point.at) {
      const size = photos[mark.photo];
      if (!inSolve.has(mark.photo) || !size) continue;
      marks.set(mark.photo, [...(marks.get(mark.photo) ?? []), { point: point.name, at: { x: (1000 * mark.x) / size.width, y: (1000 * mark.y) / size.height } }]);
    }
  }
  const boxMm = { width: box.W, depth: box.D, height: box.H };
  const fit = solveLandmarkFrame({ box: boxMm, toleranceMm: photoFrameToleranceMm(boxMm), views, points: landmarks, marks });
  const cams = fit.cameras.filter((cam) => cam.slot === 'FRONT').sort((a, b) => (a.cornerRmsMm ?? Infinity) - (b.cornerRmsMm ?? Infinity));
  const cam = cams[0];
  if (!cam) {
    const unfit = fit.unfit.find((entry) => frontMarked.some((view) => view.photo === entry.photo));
    if (unfit) return { why: `photo ${unfit.photo}: ${unfit.why}` };
    return { why: fit.lines[0]?.replace(/^the program could not solve the cameras from the marked points: /, '') ?? 'the cameras could not be solved from the marks' };
  }
  const used = fit.points.filter((point) => point.at && point.photos.includes(cam.photo)).length;
  const rms = cam.cornerRmsMm ?? Infinity;
  if (used < FRONT_MARKS_MIN) return { why: `photo ${cam.photo} has ${used} marks of points that another photo also marks; it needs ${FRONT_MARKS_MIN}` };
  if (!(rms <= FRONT_RMS_MAX_MM)) return { why: `photo ${cam.photo}'s marks miss its camera by ${Math.round(rms)} mm on average (at most ${FRONT_RMS_MAX_MM} mm)` };
  if (Math.abs(cam.yawDeg) > FRONT_YAW_MAX_DEG || Math.abs(cam.rollDeg) > FRONT_ROLL_MAX_DEG || cam.pitchDeg < FRONT_PITCH_MIN_DEG) {
    return { why: `photo ${cam.photo}'s camera comes out ${Math.round(cam.yawDeg)}° round from the front, rolled ${Math.round(cam.rollDeg)}°, looking ${cam.pitchDeg < 0 ? 'up' : 'down'} ${Math.abs(Math.round(cam.pitchDeg))}°: check which point each mark is` };
  }
  return {
    camera: {
      photo: cam.photo, yawDeg: round(cam.yawDeg, 3), pitchDeg: round(cam.pitchDeg, 3), rollDeg: round(cam.rollDeg, 3), focal: round(cam.focal, 5),
      at: { x: round(cam.at.x, 1), y: round(cam.at.y, 1), z: round(cam.at.z, 1) }, aspect: cam.aspect, rmsMm: round(rms, 1), marks: used,
    },
  };
}
