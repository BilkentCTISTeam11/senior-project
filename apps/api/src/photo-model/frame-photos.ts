/**
 * OC-10a part 8b (plan rule 35, 2026-11-16): the frame layer measured against the product photos instead of a scan. The model
 * traces each bar of the frame in the frame-view photos (FRONT, the diagonals, SIDE) as 2D points; this file fits one
 * orthographic camera per photo to the declared box, triangulates every corner a bar has from two or more photos, checks
 * that the photos agree, snaps an end only onto what the answer says it meets, and hands part 8 the bars in its own language
 * (named points and `FrameBar`s), so `barsToCylinders`, `replaceFrame`, `checkConnections` and the record are part 8's.
 * Pure: no database, no storage, no model call, no clock. Spec: OC-10a "Part 8b — frame layer against the photos".
 *
 * Rule 19: every corner comes from at least two photos and is placed where they agree; a bar the photos do not place (seen in
 * one photo only, photos that contradict each other, a corner far outside the box, a trace that cannot be read) is refused
 * with a closed code and reaches the version as an end with a problem, never silently dropped. Code moves no point except
 * onto what the answer names an end to meet, within the tolerance, and adds no bar, mirror or repeat.
 */
import { blueprintFromDraft } from '@keyif/scene-engine/blueprint';
import {
  barsToCylinders, checkConnections, countProblems, draftGeometry, FRAME_ANSWER_LIMITS, frameBarId, frameLayerCondition, frameStyle, geomPoint, replaceFrame,
  type BoxMm, type DraftGeometry, type FrameAnswer, type FrameBar, type FramePolyline, type Landmark, type Mm3, type RefusedBar, type StatedCounts,
} from './frame';
import { builtFramePiecesOf, currentFrameOf, FRAME_LIST_MAX, floorContactsOf, type FrameAssembly, type FrameNotApplied, type FrameRecord } from './frame-layer';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const DEG = Math.PI / 180;
const tenth = (value: number): number => Math.round(value * 10) / 10;

// ------------------------------------------------------------------------------------------------------- the photos

/** The photo slots a camera is fitted for. BACK and CLOSEUP photos travel in the call as evidence but are never fitted. */
export const PHOTO_FRAME_SLOTS = ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE'] as const;
export type PhotoFrameSlot = (typeof PHOTO_FRAME_SLOTS)[number];
const isFrameSlot = (value: unknown): value is PhotoFrameSlot => PHOTO_FRAME_SLOTS.includes(value as PhotoFrameSlot);

/** One frame-view photo of the call: its number in the set, its slot, its aspect (width / height, as stored; the sent photo keeps it). */
export interface PhotoFrameView { photo: number; slot: PhotoFrameSlot; aspect: number }

/** The frame-view photos among `photos` (the call's), by the set's slots and stored sizes. */
export function photoFrameViewsOf(set: { slots: readonly (string | null | undefined)[]; frames: readonly ({ width: number; height: number } | undefined)[] }, photos: readonly number[]): PhotoFrameView[] {
  const views: PhotoFrameView[] = [];
  for (const photo of photos) {
    const slot = set.slots[photo];
    const size = set.frames[photo];
    if (!isFrameSlot(slot) || !size || !(size.width > 0) || !(size.height > 0)) continue;
    views.push({ photo, slot, aspect: size.width / size.height });
  }
  return views;
}

/**
 * Part 8b's form of D4's condition: the draft has a frame of thin metal bars (`frameLayerCondition`'s NO_FRAME and
 * BAR_TOO_THICK stand), and the call has at least two frame-view photos; with fewer the frame is not measured (`ONE_VIEW`).
 */
export function photoFrameCondition(draft: unknown, views: readonly PhotoFrameView[]): { run: boolean; skip: FrameNotApplied | null; unmeasured: boolean } {
  const base = frameLayerCondition(draft, null);
  if (base.skip === 'NO_FRAME' || base.skip === 'BAR_TOO_THICK') return base;
  if (views.length < 2) return { run: false, skip: 'ONE_VIEW', unmeasured: true };
  return { run: true, skip: null, unmeasured: false };
}

/** How far photos may disagree, and how far an end may be moved onto what it meets, mm: 30, or 3 % of the box's longest side. */
export const photoFrameToleranceMm = (box: BoxMm): number => Math.max(30, Math.round(0.03 * Math.max(box.width, box.depth, box.height)));

/** Everything one frame call and its assembly are made from. */
export interface PhotoFrameEvidence {
  box: BoxMm;
  geometry: DraftGeometry;
  style: { material: string; radius: number };
  currentFrame: Json[];
  views: PhotoFrameView[];
  toleranceMm: number;
}

/** The evidence of a frame call, or null when the draft has no frame material. */
export function photoFrameEvidenceOf(draft: unknown, box: BoxMm, views: readonly PhotoFrameView[]): PhotoFrameEvidence | null {
  const style = frameStyle(draft);
  if (style.material === null) return null;
  return { box, geometry: draftGeometry(draft, box), style: { material: style.material, radius: style.radius }, currentFrame: currentFrameOf(draft), views: [...views], toleranceMm: photoFrameToleranceMm(box) };
}

/** What a bar's end may name: the model's solid parts and rings as built, as the task lists them. */
export function photoFrameSupportsOf(geometry: DraftGeometry): { name: string; what: string }[] {
  return [
    ...geometry.solids.map((solid) => ({ name: `part ${solid.name}`, what: `${solid.role}, x ${solid.min.x}..${solid.max.x}, y ${solid.min.y}..${solid.max.y}, z ${solid.min.z}..${solid.max.z} mm` })),
    ...geometry.rings.map((ring) => ({ name: `ring ${ring.name}`, what: `${ring.kind === 'hub' ? 'a small ring where cords meet' : ring.role}, centre (${Math.round(ring.geom.centre.x)}, ${Math.round(ring.geom.centre.y)}, ${Math.round(ring.geom.centre.z)}) mm, radius ${Math.round(ring.geom.radius)} mm` })),
  ];
}

// ------------------------------------------------------------------------------------------------------- the answer

export interface PhotoPoint { x: number; y: number }
export interface PhotoTrace { photo: number; points: (PhotoPoint | null)[] }
export type PhotoSide = 'NONE' | 'LEFT' | 'RIGHT';
export interface PhotoViewAnswer { photo: number; side: PhotoSide; outline: { left: number; top: number; right: number; bottom: number } }
export interface PhotoBar {
  id: string;
  mirror: 'none' | 'x';
  radius: number | null;
  straight: boolean;
  bends: (number | null)[];
  fromMeets: string;
  toMeets: string;
  traces: PhotoTrace[];
  why: string;
}
export interface PhotoFrameAnswer {
  topology: string;
  views: PhotoViewAnswer[];
  bars: PhotoBar[];
  uncertain: string[];
  questions: unknown[];
  /** Bars over the answer's bounds, refused as `TOO_LARGE`. */
  refused: RefusedBar[];
}

/** An answer's bounds: part 8's for bars and bends; at most 6 traces a bar and 12 views. */
export const PHOTO_FRAME_LIMITS = { bars: FRAME_ANSWER_LIMITS.bars, points: FRAME_ANSWER_LIMITS.vias + 2, traces: 6, views: 12, text: 200 } as const;
/** Image coordinates run from 0 to this across a photo's width (x) and height (y). */
export const PHOTO_SPAN = 1000;

const pointOf = (value: unknown): PhotoPoint | null => (isObject(value) && finite(value.x) && finite(value.y) ? { x: value.x, y: value.y } : null);

/** Reads an answer leniently; null when it has no list of bars. Ranges are checked by the assembly, never assumed. */
export function photoFrameAnswerOf(json: unknown): PhotoFrameAnswer | null {
  if (!isObject(json) || !Array.isArray(json.bars)) return null;
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  const text = (value: unknown): string => (typeof value === 'string' ? value.slice(0, PHOTO_FRAME_LIMITS.text) : '');
  const views: PhotoViewAnswer[] = [];
  for (const v of (Array.isArray(json.views) ? json.views : []).filter(isObject).slice(0, PHOTO_FRAME_LIMITS.views)) {
    const o = isObject(v.outline) ? v.outline : {};
    if (!Number.isInteger(v.photo) || ![o.left, o.top, o.right, o.bottom].every(finite)) continue;
    views.push({ photo: v.photo as number, side: v.side === 'LEFT' || v.side === 'RIGHT' ? v.side : 'NONE', outline: { left: o.left as number, top: o.top as number, right: o.right as number, bottom: o.bottom as number } });
  }
  const refused: RefusedBar[] = [];
  const objects = json.bars.filter(isObject);
  if (objects.length > PHOTO_FRAME_LIMITS.bars) {
    const over = objects.length - PHOTO_FRAME_LIMITS.bars;
    refused.push({ id: 'bars_over_limit', why: `the answer has ${objects.length} bars; only the first ${PHOTO_FRAME_LIMITS.bars} are read, ${over} were not`, code: 'TOO_LARGE', count: over });
  }
  const bars: PhotoBar[] = [];
  for (const [index, b] of objects.slice(0, PHOTO_FRAME_LIMITS.bars).entries()) {
    const traces = (Array.isArray(b.traces) ? b.traces : []).filter(isObject);
    const tooLarge = traces.length > PHOTO_FRAME_LIMITS.traces || traces.some((t) => Array.isArray(t.points) && t.points.length > PHOTO_FRAME_LIMITS.points);
    const id = String(b.id ?? '').slice(0, FRAME_ANSWER_LIMITS.id);
    if (tooLarge) {
      refused.push({ id: frameBarId(id) || `bar_${index + 1}`, why: `the bar is over the answer's bounds (${PHOTO_FRAME_LIMITS.traces} traces, ${PHOTO_FRAME_LIMITS.points} points a trace)`, code: 'TOO_LARGE' });
      continue;
    }
    bars.push({
      id,
      mirror: b.mirror === 'x' ? 'x' : 'none',
      radius: finite(b.radius) ? b.radius : null,
      straight: b.straight === true,
      bends: (Array.isArray(b.bends) ? b.bends : []).slice(0, FRAME_ANSWER_LIMITS.vias).map((bend) => (finite(bend) ? bend : null)),
      fromMeets: text(b.fromMeets).trim(),
      toMeets: text(b.toMeets).trim(),
      traces: traces.map((t) => ({ photo: Number.isInteger(t.photo) ? (t.photo as number) : -1, points: (Array.isArray(t.points) ? t.points : []).map(pointOf) })),
      why: typeof b.why === 'string' ? b.why.slice(0, 500) : '',
    });
  }
  return {
    topology: typeof json.topology === 'string' ? json.topology.slice(0, 4000) : '',
    views, bars,
    uncertain: strings(json.uncertain).slice(0, 10),
    questions: Array.isArray(json.questions) ? json.questions.filter(isObject).slice(0, 10) : [],
    refused,
  };
}

// ------------------------------------------------------------------------------------------------------- the cameras

/**
 * One photo's orthographic camera (spec "How code fits"): yaw θ about the vertical (positive towards the right face), pitch φ
 * (positive looking down), scale s in image units per mm (one unit = the photo's height / 1000 × 1000, so X runs to the
 * aspect and Y to 1), and the offset where the box's centre lands.
 */
export interface PhotoCamera {
  photo: number;
  slot: PhotoFrameSlot;
  side: PhotoSide;
  yawDeg: number;
  pitchDeg: number;
  scale: number;
  tx: number;
  ty: number;
  aspect: number;
  fit: 'OUTLINE' | 'BARS';
}

const rightOf = (cam: Pick<PhotoCamera, 'yawDeg'>): Mm3 => ({ x: Math.cos(cam.yawDeg * DEG), y: 0, z: -Math.sin(cam.yawDeg * DEG) });
const upOf = (cam: Pick<PhotoCamera, 'yawDeg' | 'pitchDeg'>): Mm3 => {
  const [t, p] = [cam.yawDeg * DEG, cam.pitchDeg * DEG];
  return { x: -Math.sin(t) * Math.sin(p), y: Math.cos(p), z: -Math.cos(t) * Math.sin(p) };
};
const dot = (a: Mm3, b: Mm3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const centreOf = (box: BoxMm): Mm3 => ({ x: box.width / 2, y: box.height / 2, z: box.depth / 2 });

/** A point of the box (mm) as the camera sees it, in image units (X across, Y down). */
export function projectPoint(cam: PhotoCamera, p: Mm3, box: BoxMm): { X: number; Y: number } {
  const d = { x: p.x - box.width / 2, y: p.y - box.height / 2, z: p.z - box.depth / 2 };
  return { X: cam.scale * dot(rightOf(cam), d) + cam.tx, Y: -cam.scale * dot(upOf(cam), d) + cam.ty };
}

/** A traced point (0..1000 of width and height) in image units. */
const imagePoint = (p: PhotoPoint, aspect: number): { X: number; Y: number } => ({ X: (p.x / PHOTO_SPAN) * aspect, Y: p.y / PHOTO_SPAN });

/** The box's extent across the image and along the view at a yaw. */
const acrossMm = (box: BoxMm, yawDeg: number): number => box.width * Math.abs(Math.cos(yawDeg * DEG)) + box.depth * Math.abs(Math.sin(yawDeg * DEG));
const alongMm = (box: BoxMm, yawDeg: number): number => box.width * Math.abs(Math.sin(yawDeg * DEG)) + box.depth * Math.abs(Math.cos(yawDeg * DEG));
/** The box's extent up the image at a yaw and pitch. */
const upMm = (box: BoxMm, yawDeg: number, pitchDeg: number): number => box.height * Math.cos(pitchDeg * DEG) + alongMm(box, yawDeg) * Math.sin(pitchDeg * DEG);

/** The steepest a camera is taken to look down, degrees; an outline taller than this explains makes the photo unusable. */
export const PHOTO_PITCH_MAX = 45;

/** The pitch whose box is `target` mm high in the image (0 when it is no taller than the box), or null when no pitch up to the maximum explains it. */
function pitchFor(box: BoxMm, yawDeg: number, target: number): number | null {
  if (target <= box.height) return 0;
  // H cos φ + D′ sin φ rises up to atan(D′ / H): search there, within the maximum.
  const top = Math.min(PHOTO_PITCH_MAX, Math.atan2(alongMm(box, yawDeg), box.height) / DEG);
  if (target > upMm(box, yawDeg, top) * 1.1) return null;
  let [lo, hi] = [0, top];
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (upMm(box, yawDeg, mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const outlineOk = (o: PhotoViewAnswer['outline']): boolean =>
  [o.left, o.top, o.right, o.bottom].every((v) => v >= 0 && v <= PHOTO_SPAN) && o.right - o.left >= 20 && o.bottom - o.top >= 20;

/** The yaw a slot implies for a side: FRONT 0, SIDE ±90 (null without a side). */
const fixedYaw = (slot: PhotoFrameSlot, side: PhotoSide): number | null => {
  if (slot === 'FRONT') return 0;
  if (slot === 'SIDE') return side === 'LEFT' ? -90 : side === 'RIGHT' ? 90 : null;
  return null;
};

/** A FRONT or SIDE camera from the product's outline (its width is exactly W or D), or a diagonal's with a yaw and pitch given. */
function outlineCamera(view: PhotoFrameView, answer: PhotoViewAnswer, box: BoxMm, yawDeg: number, pitchDeg: number | null): PhotoCamera | null {
  const o = answer.outline;
  const w = ((o.right - o.left) / PHOTO_SPAN) * view.aspect;
  const h = (o.bottom - o.top) / PHOTO_SPAN;
  const scale = w / acrossMm(box, yawDeg);
  const pitch = pitchDeg ?? pitchFor(box, yawDeg, h / scale);
  if (pitch === null || !(scale > 0)) return null;
  return {
    photo: view.photo, slot: view.slot, side: answer.side, yawDeg, pitchDeg: pitch, scale,
    tx: (((o.left + o.right) / 2) / PHOTO_SPAN) * view.aspect, ty: ((o.top + o.bottom) / 2) / PHOTO_SPAN, aspect: view.aspect, fit: 'OUTLINE',
  };
}

/** A diagonal's yaw from its outline's aspect, |θ| in 15..75°, the root nearest 45° (a square footprint cannot tell 30° from 60°). */
function diagonalYawFromOutline(view: PhotoFrameView, answer: PhotoViewAnswer, box: BoxMm, pitchDeg: number): number {
  const o = answer.outline;
  const target = (((o.right - o.left) / PHOTO_SPAN) * view.aspect) / ((o.bottom - o.top) / PHOTO_SPAN);
  let best = { yaw: 45, score: Infinity };
  for (let yaw = 15; yaw <= 75.001; yaw += 0.25) {
    const ratio = acrossMm(box, yaw) / upMm(box, yaw, pitchDeg);
    const score = Math.abs(ratio - target) / target + 0.0005 * Math.abs(yaw - 45);
    if (score < best.score) best = { yaw, score };
  }
  return answer.side === 'LEFT' ? -best.yaw : best.yaw;
}

/** Least squares of rows · v = rhs for three unknowns; null when the rows do not fix them. */
function solve3(rows: readonly (readonly [number, number, number])[], rhs: readonly number[]): [number, number, number] | null {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  rows.forEach((row, k) => {
    for (let i = 0; i < 3; i++) {
      b[i]! += row[i]! * rhs[k]!;
      for (let j = 0; j < 3; j++) m[i]![j]! += row[i]! * row[j]!;
    }
  });
  const det = (a: number[][]) => a[0]![0]! * (a[1]![1]! * a[2]![2]! - a[1]![2]! * a[2]![1]!) - a[0]![1]! * (a[1]![0]! * a[2]![2]! - a[1]![2]! * a[2]![0]!) + a[0]![2]! * (a[1]![0]! * a[2]![1]! - a[1]![1]! * a[2]![0]!);
  const d = det(m);
  const scaleOf = Math.max(1e-30, ...m.flat().map(Math.abs)) ** 3;
  if (!Number.isFinite(d) || Math.abs(d) < 1e-12 * scaleOf) return null;
  const col = (k: number) => m.map((row, i) => row.map((value, j) => (j === k ? b[i]! : value)));
  return [det(col(0)) / d, det(col(1)) / d, det(col(2)) / d];
}

/** The two linear rows a camera gives for a point seen at (X, Y). */
function rowsOf(cam: PhotoCamera, seen: { X: number; Y: number }, box: BoxMm): { rows: [number, number, number][]; rhs: number[] } {
  const [r, u, c] = [rightOf(cam), upOf(cam), centreOf(box)];
  return {
    rows: [[cam.scale * r.x, cam.scale * r.y, cam.scale * r.z], [-cam.scale * u.x, -cam.scale * u.y, -cam.scale * u.z]],
    rhs: [seen.X - cam.tx + cam.scale * dot(r, c), seen.Y - cam.ty - cam.scale * dot(u, c)],
  };
}

/** One corner from its observations: the point, and its error in each photo in mm (image distance / that photo's scale). */
export function triangulate(observations: readonly { cam: PhotoCamera; seen: { X: number; Y: number } }[], box: BoxMm): { point: Mm3; errors: { photo: number; mm: number }[] } | null {
  if (observations.length < 2) return null;
  const rows: [number, number, number][] = [];
  const rhs: number[] = [];
  for (const { cam, seen } of observations) {
    const part = rowsOf(cam, seen, box);
    rows.push(...part.rows);
    rhs.push(...part.rhs);
  }
  const v = solve3(rows, rhs);
  if (!v) return null;
  const point = { x: v[0], y: v[1], z: v[2] };
  const errors = observations.map(({ cam, seen }) => {
    const at = projectPoint(cam, point, box);
    return { photo: cam.photo, mm: Math.hypot(at.X - seen.X, at.Y - seen.Y) / cam.scale };
  });
  return { point, errors };
}

/**
 * A diagonal fitted to corners already triangulated from the other cameras (at least three): its X equation is linear in
 * (s cos θ, −s sin θ, tₓ), its Y equation, θ known, in (s cos φ, s sin φ, t_y). Null when the corners do not fix it or the
 * fit is not a diagonal of the photo's side (|θ| 10..80°, pitch −15..60°).
 */
function diagonalFromBars(view: PhotoFrameView, answer: PhotoViewAnswer, known: readonly { point: Mm3; seen: { X: number; Y: number } }[], box: BoxMm): PhotoCamera | null {
  if (known.length < 3) return null;
  const c = centreOf(box);
  const xFit = solve3(known.map(({ point }) => [point.x - c.x, point.z - c.z, 1] as const), known.map(({ seen }) => seen.X));
  if (!xFit) return null;
  const [a, b, tx] = xFit;
  const scale = Math.hypot(a, b);
  const yawDeg = Math.atan2(-b, a) / DEG;
  if (!(scale > 0) || Math.abs(yawDeg) < 10 || Math.abs(yawDeg) > 80 || (answer.side === 'LEFT' && yawDeg > 0) || (answer.side === 'RIGHT' && yawDeg < 0)) return null;
  const [st, ct] = [Math.sin(yawDeg * DEG), Math.cos(yawDeg * DEG)];
  const yFit = solve3(
    known.map(({ point }) => [-(point.y - c.y), st * (point.x - c.x) + ct * (point.z - c.z), 1] as const),
    known.map(({ seen }) => seen.Y),
  );
  if (!yFit) return null;
  const pitchDeg = Math.atan2(yFit[1], yFit[0]) / DEG;
  if (pitchDeg < -15 || pitchDeg > 60) return null;
  return { photo: view.photo, slot: view.slot, side: answer.side, yawDeg, pitchDeg, scale, tx, ty: yFit[2], aspect: view.aspect, fit: 'BARS' };
}

// ------------------------------------------------------------------------------------------------------- the fit

/** Why a bar of a traced answer was not built, as the closed codes part 8 stores (`RefusedCode`). */
export type PhotoRefusal = 'ONE_VIEW' | 'VIEWS_DISAGREE' | 'OUTSIDE_BOX' | 'TRACE_INVALID';

/** One bar as fitted: the photos it was measured from, its largest error, and the corners (mm) when it was placed. */
export interface PhotoBarFit {
  bar: string;
  photos: number[];
  /** The largest reprojection error of any of its corners in any photo, mm (null when no corner was triangulated). */
  maxErrorMm: number | null;
  corners: Mm3[] | null;
  refused: PhotoRefusal | null;
  /** The ends that were moved onto what the answer names, and how far (mm). */
  snapped: { end: 'from' | 'to'; onto: string; mm: number }[];
}

/** What the version keeps of the fit (`FrameRecord.photos`): numbers and closed values only. */
export interface PhotoFitRecord {
  toleranceMm: number;
  cameras: { photo: number; slot: PhotoFrameSlot; side: PhotoSide; yawDeg: number; pitchDeg: number; fit: 'OUTLINE' | 'BARS' }[];
  /** Frame-view photos of the answer that no camera could be fitted to (an outline out of range, a side that is missing). */
  unfit: number[];
  bars: { bar: string; photos: number[]; maxErrorMm: number | null; refused: PhotoRefusal | null }[];
}

export interface PhotoFit {
  cameras: PhotoCamera[];
  unfit: number[];
  bars: PhotoBarFit[];
  /** The bars in part 8's language: named points and bars between them. */
  landmarks: Landmark[];
  answer: FrameAnswer;
  /** Lines for the frame fix: what disagreed, by how much, and what could not be snapped. */
  lines: string[];
}

const SEP = '_';
const pointName = (index: number, k: number): string => `pt${index + 1}${SEP}${k}`;

/** The nearest point of a box to p (p itself inside it is pushed to the nearest face: an end meets a part on its surface). */
function onBox(p: Mm3, min: Mm3, max: Mm3): Mm3 {
  const inside = p.x >= min.x && p.x <= max.x && p.y >= min.y && p.y <= max.y && p.z >= min.z && p.z <= max.z;
  if (!inside) return { x: Math.min(max.x, Math.max(min.x, p.x)), y: Math.min(max.y, Math.max(min.y, p.y)), z: Math.min(max.z, Math.max(min.z, p.z)) };
  const faces: [keyof Mm3, number][] = [['x', min.x], ['x', max.x], ['y', min.y], ['y', max.y], ['z', min.z], ['z', max.z]];
  const [axis, value] = faces.reduce((best, face) => (Math.abs(p[face[0]] - face[1]) < Math.abs(p[best[0]] - best[1]) ? face : best));
  return { ...p, [axis]: value };
}
/** The point one radius outside a box's surface nearest to p: where a bar's centre lies when its end touches the box. */
function besideBox(p: Mm3, min: Mm3, max: Mm3, radius: number): Mm3 {
  const q = onBox(p, min, max);
  const inside = p.x >= min.x && p.x <= max.x && p.y >= min.y && p.y <= max.y && p.z >= min.z && p.z <= max.z;
  let n: Mm3;
  if (!inside && distance(p, q) > 1e-6) n = { x: (p.x - q.x) / distance(p, q), y: (p.y - q.y) / distance(p, q), z: (p.z - q.z) / distance(p, q) };
  else n = { x: q.x === min.x ? -1 : q.x === max.x ? 1 : 0, y: q.y === min.y ? -1 : q.y === max.y ? 1 : 0, z: q.z === min.z ? -1 : q.z === max.z ? 1 : 0 };
  const len = Math.hypot(n.x, n.y, n.z) || 1;
  return { x: q.x + (n.x / len) * radius, y: q.y + (n.y / len) * radius, z: q.z + (n.z / len) * radius };
}
function onSegment(p: Mm3, a: Mm3, b: Mm3): Mm3 {
  const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const k = Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y + (p.z - a.z) * ab.z) / (dot(ab, ab) || 1)));
  return { x: a.x + ab.x * k, y: a.y + ab.y * k, z: a.z + ab.z * k };
}
const distance = (a: Mm3, b: Mm3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * The traced answer fitted to the box: cameras, corners, the checks of part 8b (two photos a corner, agreement within the
 * tolerance, inside the box), the ends snapped onto what they name, and part 8's `FrameAnswer` with its named points.
 */
export function fitPhotoFrame(answer: PhotoFrameAnswer, evidence: PhotoFrameEvidence): PhotoFit {
  const { box, toleranceMm: tol } = evidence;
  const lines: string[] = [];
  const unfit: number[] = [];
  const viewOf = new Map(evidence.views.map((view) => [view.photo, view]));
  const answers = new Map<number, PhotoViewAnswer>();
  for (const v of answer.views) if (viewOf.has(v.photo) && !answers.has(v.photo)) answers.set(v.photo, v);

  // FRONT and SIDE from their outlines.
  const cameras = new Map<number, PhotoCamera>();
  for (const [photo, v] of answers) {
    const view = viewOf.get(photo)!;
    if (!outlineOk(v.outline)) { unfit.push(photo); continue; }
    if (view.slot === 'DIAGONAL_LEFT' || view.slot === 'DIAGONAL_RIGHT') continue;
    const yaw = fixedYaw(view.slot, v.side);
    const cam = yaw === null ? null : outlineCamera(view, v, box, yaw, null);
    if (cam) cameras.set(photo, cam);
    else unfit.push(photo);
  }

  // Each bar's traces, read: a bar whose traces cannot be read is refused at once.
  type Read = { index: number; bar: PhotoBar; id: string; n: number; obs: Map<number, (PhotoPoint | null)[]> } | { index: number; bar: PhotoBar; id: string; invalid: string };
  const reads: Read[] = answer.bars.map((bar, index) => {
    const id = frameBarId(bar.id) || `bar_${index + 1}`;
    const traces = bar.traces.filter((trace) => viewOf.has(trace.photo));
    const n = traces[0]?.points.length ?? 0;
    if (traces.length === 0) return { index, bar, id, invalid: 'it is traced on no frame-view photo of the request (front, a diagonal or the side)' };
    if (n < 2 || n > PHOTO_FRAME_LIMITS.points) return { index, bar, id, invalid: `a trace needs 2 to ${PHOTO_FRAME_LIMITS.points} points; it has ${n}` };
    if (traces.some((trace) => trace.points.length !== n)) return { index, bar, id, invalid: 'its traces have different numbers of points; every trace lists the same corners in the same order' };
    if (traces.some((trace) => trace.points.some((p) => p !== null && (p.x < 0 || p.x > PHOTO_SPAN || p.y < 0 || p.y > PHOTO_SPAN)))) return { index, bar, id, invalid: `a point lies outside 0..${PHOTO_SPAN}` };
    const obs = new Map<number, (PhotoPoint | null)[]>();
    for (const trace of traces) if (!obs.has(trace.photo)) obs.set(trace.photo, trace.points);
    return { index, bar, id, n, obs };
  });

  const observationsOf = (read: Extract<Read, { n: number }>, k: number, only?: ReadonlyMap<number, PhotoCamera>) => {
    const out: { cam: PhotoCamera; seen: { X: number; Y: number } }[] = [];
    for (const [photo, points] of read.obs) {
      const cam = (only ?? cameras).get(photo);
      const p = points[k];
      if (cam && p) out.push({ cam, seen: imagePoint(p, cam.aspect) });
    }
    return out;
  };

  // The diagonals: from the corners FRONT and SIDE already place, else from their outline.
  const outlineCams = new Map(cameras);
  const outlinePitches = [...outlineCams.values()].map((cam) => cam.pitchDeg);
  const meanPitch = outlinePitches.length ? outlinePitches.reduce((sum, p) => sum + p, 0) / outlinePitches.length : 0;
  for (const [photo, v] of answers) {
    const view = viewOf.get(photo)!;
    if (cameras.has(photo) || unfit.includes(photo) || (view.slot !== 'DIAGONAL_LEFT' && view.slot !== 'DIAGONAL_RIGHT')) continue;
    if (v.side === 'NONE') { unfit.push(photo); continue; }
    const known: { point: Mm3; seen: { X: number; Y: number } }[] = [];
    for (const read of reads) {
      if ('invalid' in read) continue;
      const points = read.obs.get(photo);
      if (!points) continue;
      for (let k = 0; k < read.n; k++) {
        const p = points[k];
        const t = p ? triangulate(observationsOf(read, k, outlineCams), box) : null;
        if (p && t && t.errors.every((e) => e.mm <= tol)) known.push({ point: t.point, seen: imagePoint(p, view.aspect) });
      }
    }
    const cam = diagonalFromBars(view, v, known, box) ?? outlineCamera(view, v, box, diagonalYawFromOutline(view, v, box, meanPitch), meanPitch);
    if (cam) cameras.set(photo, cam);
    else unfit.push(photo);
  }
  if (unfit.length) lines.push(`the program could not fit photo${unfit.length === 1 ? '' : 's'} ${unfit.join(', ')} to the measured box: check its outline (left < right, top < bottom, within 0..${PHOTO_SPAN}) and, for a diagonal or side photo, its side`);

  // Every corner from its photos; the checks; the ends snapped. A refused bar's reason goes with its refusal (the fix reads
  // it as "bar … could not be built: …"), not among the lines.
  const fits: PhotoBarFit[] = [];
  const refusedWhy = new Map<number, string>();
  for (const read of reads) {
    if ('invalid' in read) {
      fits.push({ bar: read.id, photos: read.bar.traces.map((trace) => trace.photo), maxErrorMm: null, corners: null, refused: 'TRACE_INVALID', snapped: [] });
      refusedWhy.set(read.index, read.invalid);
      continue;
    }
    const photos = [...read.obs.keys()].filter((photo) => cameras.has(photo));
    const corners: Mm3[] = [];
    let refused: PhotoRefusal | null = null;
    let worst = 0;
    const why: string[] = [];
    for (let k = 0; k < read.n && refused === null; k++) {
      const obs = observationsOf(read, k);
      const t = obs.length >= 2 ? triangulate(obs, box) : null;
      if (!t) {
        refused = 'ONE_VIEW';
        why.push(`point ${k + 1} is seen in ${obs.length} fitted photo${obs.length === 1 ? '' : 's'} (${obs.map((o) => o.cam.photo).join(', ') || 'none'}); every point needs two`);
        break;
      }
      const max = Math.max(...t.errors.map((e) => e.mm));
      worst = Math.max(worst, max);
      if (max > tol) {
        refused = 'VIEWS_DISAGREE';
        why.push(`the photos disagree on point ${k + 1} by up to ${Math.round(max)} mm (${t.errors.map((e) => `photo ${e.photo}: ${Math.round(e.mm)} mm`).join(', ')}; at most ${tol} mm): the traces may not follow the same bar`);
        break;
      }
      const p = t.point;
      if (p.x < -tol || p.x > box.width + tol || p.y < -tol || p.y > box.height + tol || p.z < -tol || p.z > box.depth + tol) {
        refused = 'OUTSIDE_BOX';
        why.push(`point ${k + 1} falls at (${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}) mm, more than ${tol} mm outside the measured box`);
        break;
      }
      corners.push(p);
    }
    if (refused) {
      fits.push({ bar: read.id, photos, maxErrorMm: corners.length || refused === 'VIEWS_DISAGREE' ? tenth(worst) : null, corners: null, refused, snapped: [] });
      refusedWhy.set(read.index, why.join('; '));
      continue;
    }
    fits.push({ bar: read.id, photos, maxErrorMm: tenth(worst), corners, refused: null, snapped: [] });
  }

  // Ends onto what the answer names, within the tolerance: the floor, a part, a ring first; then onto other bars.
  const fitted = (index: number): PhotoBarFit | null => {
    const fit = fits[index];
    return fit && fit.corners ? fit : null;
  };
  const named = (text: string): { kind: 'floor' } | { kind: 'part' | 'ring' | 'bar'; name: string } | null => {
    const t = text.trim();
    if (/^floor$/i.test(t)) return { kind: 'floor' };
    const m = /^(part|ring|bar)\s+(\S.*)$/i.exec(t);
    return m ? { kind: m[1]!.toLowerCase() as 'part' | 'ring' | 'bar', name: m[2]!.trim() } : null;
  };
  for (const pass of ['supports', 'bars'] as const) {
    answer.bars.forEach((bar, index) => {
      const fit = fitted(index);
      if (!fit) return;
      for (const end of ['from', 'to'] as const) {
        const target = named(end === 'from' ? bar.fromMeets : bar.toMeets);
        if (!target || (pass === 'bars') !== (target.kind === 'bar')) continue;
        const at = end === 'from' ? 0 : fit.corners!.length - 1;
        const p = fit.corners![at]!;
        let onto: Mm3 | null = null;
        const label = target.kind === 'floor' ? 'floor' : `${target.kind} ${target.name}`;
        if (target.kind === 'floor') {
          onto = { ...p, y: 0 };
        } else if (target.kind === 'part') {
          // The bar's end touches the part with its surface: its centre one radius off the part's nearest face.
          const solid = evidence.geometry.solids.find((s) => s.name === target.name);
          if (solid) onto = besideBox(p, solid.min, solid.max, Math.max(3, Math.min(20, Math.round(bar.radius ?? evidence.style.radius))));
        } else if (target.kind === 'ring') {
          const ring = evidence.geometry.rings.find((r) => r.name === target.name);
          if (ring) {
            let best: Mm3 | null = null;
            for (let deg = 0; deg < 360; deg += 1) {
              const q = geomPoint(ring.geom, deg);
              if (!best || distance(q, p) < distance(best, p)) best = q;
            }
            onto = best;
          }
        } else {
          // Another bar, or this bar's own mirror twin (a cross-bar between two mirrored runners ends on the twin's side):
          // a mirrored bar is searched on both of its sides, a bar named by itself on its twin only.
          const other = answer.bars.findIndex((each, i) => (each.id === target.name || frameBarId(each.id) === frameBarId(target.name)) && (i !== index || bar.mirror === 'x'));
          const corners = other >= 0 ? fitted(other)?.corners : null;
          if (corners) {
            const twin = corners.map((c) => ({ ...c, x: box.width - c.x }));
            const sides = other === index ? [twin] : answer.bars[other]!.mirror === 'x' ? [corners, twin] : [corners];
            let best: Mm3 | null = null;
            for (const side of sides) {
              for (let i = 0; i + 1 < side.length; i++) {
                const q = onSegment(p, side[i]!, side[i + 1]!);
                if (!best || distance(q, p) < distance(best, p)) best = q;
              }
            }
            onto = best;
          }
        }
        if (!onto) {
          lines.push(`bar ${bar.id}: its ${end} end names ${label}, which is not in the model`);
          continue;
        }
        const mm = distance(onto, p);
        if (mm > tol) {
          lines.push(`bar ${bar.id}: its ${end} end is ${Math.round(mm)} mm from ${label} (at most ${tol} mm is joined to it): trace that end where it meets ${label}`);
          continue;
        }
        fit.corners![at] = onto;
        if (mm > 0.05) fit.snapped.push({ end, onto: label, mm: tenth(mm) });
      }
    });
  }

  // Part 8's language: named points, and bars between them.
  const landmarks: Landmark[] = [];
  const bars: FrameBar[] = [];
  const refused: RefusedBar[] = [...answer.refused];
  answer.bars.forEach((bar, index) => {
    const fit = fits[index]!;
    if (!fit.corners) {
      refused.push({ id: fit.bar, why: (refusedWhy.get(index) ?? 'it could not be placed from the photos').slice(0, 600), code: fit.refused ?? 'TRACE_INVALID' });
      return;
    }
    const names = fit.corners.map((p, k) => {
      const name = pointName(index, k);
      landmarks.push({ name, x: p.x, y: p.y, z: p.z, what: `bar ${bar.id} corner ${k + 1}` });
      return name;
    });
    bars.push({
      id: bar.id, from: names[0]!, to: names[names.length - 1]!,
      via: names.slice(1, -1).map((at, k) => ({ at, bend: bar.bends[k] ?? null })),
      mirror: bar.mirror, radius: bar.radius, straight: bar.straight, equalLegs: false, meets: null, photos: fit.photos, why: bar.why,
    });
  });
  return {
    cameras: [...cameras.values()], unfit, bars: fits, landmarks, lines,
    answer: { topology: answer.topology, joints: [], bars, uncertain: answer.uncertain, questions: answer.questions, ...(refused.length ? { refused } : {}) },
  };
}

/** The fit as the version keeps it. */
export function photoFitRecordOf(fit: PhotoFit, toleranceMm: number): PhotoFitRecord {
  return {
    toleranceMm,
    cameras: fit.cameras.map((cam) => ({ photo: cam.photo, slot: cam.slot, side: cam.side, yawDeg: tenth(cam.yawDeg), pitchDeg: tenth(cam.pitchDeg), fit: cam.fit })),
    unfit: fit.unfit,
    bars: fit.bars.slice(0, FRAME_LIST_MAX).map(({ bar, photos, maxErrorMm, refused }) => ({ bar, photos, maxErrorMm, refused })),
  };
}

// ------------------------------------------------------------------------------------------------------- the assembly

/** How deep a bar's end may lie in a part before the bar is said to pass through it, mm (`JOINT_EMBED_MAX` of the check thread). */
const END_EMBED_MM = 60;

/** Bars whose straight runs pass through a solid part of the model (outside the last 60 mm of each end), for the fix. */
export function barsThroughParts(polylines: readonly FramePolyline[], geometry: Pick<DraftGeometry, 'solids'>, box: BoxMm): string[] {
  const out: string[] = [];
  for (const line of polylines) {
    const copies = line.mirror === 'x' ? [line.points, line.points.map((p) => ({ ...p, x: box.width - p.x }))] : [line.points];
    const first = line.points[0]!;
    const last = line.points[line.points.length - 1]!;
    for (const solid of geometry.solids) {
      const inset = line.radius;
      const inside = (p: Mm3) => p.x > solid.min.x + inset && p.x < solid.max.x - inset && p.y > solid.min.y + inset && p.y < solid.max.y - inset && p.z > solid.min.z + inset && p.z < solid.max.z - inset;
      const hit = copies.some((points, copy) => points.some((p, i) => {
        if (i === 0) return false;
        const a = points[i - 1]!;
        const steps = Math.max(1, Math.ceil(distance(a, p) / 10));
        for (let s = 0; s <= steps; s++) {
          const q = { x: a.x + ((p.x - a.x) * s) / steps, y: a.y + ((p.y - a.y) * s) / steps, z: a.z + ((p.z - a.z) * s) / steps };
          const [f, l] = copy === 0 ? [first, last] : [{ ...first, x: box.width - first.x }, { ...last, x: box.width - last.x }];
          if (distance(q, f) <= END_EMBED_MM || distance(q, l) <= END_EMBED_MM) continue;
          if (inside(q)) return true;
        }
        return false;
      }));
      if (hit) out.push(`bar ${line.id} passes through part ${solid.name}: a bar runs beside, under or into a part, never through it`);
    }
  }
  return out;
}

/** An assembled traced answer: part 8's assembly, the fit, and whether a bar was seen in one photo only. */
export interface PhotoFrameAssembly extends FrameAssembly {
  fit: PhotoFit;
  /** A bar was refused because a corner of it is in one fitted photo only, or no camera could be fitted at all. */
  oneView: boolean;
}

const sizeOf = (box: BoxMm) => ({ width: box.width / 1000, depth: box.depth / 1000, height: box.height / 1000 });

/** A traced answer's bars in place of the draft's frame, checked in code (part 8's checks and part 8b's). */
export function assemblePhotoFrame(json: unknown, evidence: PhotoFrameEvidence, draft: Json, stated: StatedCounts): PhotoFrameAssembly {
  const answer = photoFrameAnswerOf(json) ?? { topology: '', views: [], bars: [], uncertain: [], questions: [], refused: [] };
  const fit = fitPhotoFrame(answer, evidence);
  const { box, geometry, style } = evidence;
  const build = barsToCylinders(fit.answer, fit.landmarks, box, { material: style.material, radius: style.radius, rings: geometry.rings });
  const replaced = replaceFrame(draft, build.cylinders, build.rings);
  const connections = checkConnections(build.polylines, { rings: geometry.rings, solids: geometry.solids }, box);
  const contacts = floorContactsOf(build.polylines, box);
  const problems = [
    ...countProblems(connections.hubBars, stated, build.polylines, { legs: contacts.map((contact) => contact.bar), ringBars: connections.ringBars }),
    ...barsThroughParts(build.polylines, geometry, box),
    ...fit.lines,
  ].slice(0, FRAME_LIST_MAX);
  const read = blueprintFromDraft(replaced.draft, sizeOf(box));
  const buildable = build.cylinders.length > 0 && read.blueprint !== null;
  const parts = [...build.cylinders, ...build.rings].map((part) => String(part.id ?? '')).filter((id) => id !== '');
  const oneView = fit.bars.some((bar) => bar.refused === 'ONE_VIEW') || (answer.bars.length > 0 && fit.cameras.length < 2);
  return {
    answer: fit.answer, build, draft: replaced.draft, removed: replaced.removed, parts, connections, problems, buildable, missedFeet: [], floorContacts: contacts.length,
    straightPieces: buildable ? builtFramePiecesOf(replaced.draft, box) : null,
    readNotes: read.blueprint === null ? read.notes.slice(0, 10) : [],
    ok: buildable && connections.dangling.length === 0 && problems.length === 0 && build.refused.length === 0,
    fit, oneView,
  };
}

/** `assemblePhotoFrame` that never throws: an answer the program cannot assemble is read as one with no bar (part 8, minor 2). */
export function assemblePhotoFrameSafely(json: unknown, evidence: PhotoFrameEvidence, draft: Json, stated: StatedCounts): PhotoFrameAssembly {
  try {
    return assemblePhotoFrame(json, evidence, draft, stated);
  } catch {
    const fit: PhotoFit = { cameras: [], unfit: [], bars: [], landmarks: [], answer: { topology: '', joints: [], bars: [], uncertain: [] }, lines: [] };
    return {
      answer: fit.answer, build: { cylinders: [], rings: [], polylines: [], notes: [], refused: [], legs: [], straightness: [] },
      draft, removed: [], parts: [], connections: { ends: [], dangling: [], hubBars: [], ringBars: {}, legs: [] }, problems: [],
      buildable: false, readNotes: [], ok: false, missedFeet: [], floorContacts: 0, straightPieces: null, threw: true, fit, oneView: false,
    };
  }
}

/** Why a traced answer gives no frame to build: one view only, or no bar at all. Null when it has a buildable frame and no one-view bar. */
export function photoFrameNoneOf(assembly: PhotoFrameAssembly): FrameNotApplied | null {
  if (assembly.oneView) return 'ONE_VIEW';
  return assembly.buildable ? null : 'NO_BARS';
}

/**
 * What a version keeps of a frame fitted from the photos (`photo_model_versions.frame`): part 8's record with `source:
 * 'PHOTOS'`, the fit's cameras and bars, and no scan: `feet` 0, no feet, no missed feet.
 */
export function photoFrameRecordOf(assembly: PhotoFrameAssembly, evidence: PhotoFrameEvidence, fixed: boolean, replacedDrafted: number | null = null): FrameRecord {
  const pieces = assembly.build.polylines.reduce((sum, line) => sum + (line.mirror === 'x' ? 2 : 1), 0);
  return {
    schemaVersion: 1, applied: true, source: 'PHOTOS', fixed, topology: assembly.answer.topology.slice(0, 4000), joints: [], bars: assembly.answer.bars,
    uncertain: assembly.answer.uncertain, removed: assembly.removed, parts: assembly.parts, pieces,
    straightPieces: assembly.straightPieces,
    drafted: replacedDrafted === null ? null : { pieces: replacedDrafted },
    floorContacts: assembly.floorContacts, missedFeet: [], feetAt: [],
    legs: assembly.connections.legs, ringBars: assembly.connections.ringBars,
    ends: assembly.connections.ends.slice(0, 4 * FRAME_LIST_MAX).map(({ bar, end, touches, nearest, gap, problem }) => ({ bar, end, touches, nearest, gap, problem })),
    problems: assembly.problems.slice(0, FRAME_LIST_MAX),
    refused: [
      ...assembly.build.refused.slice(0, FRAME_LIST_MAX).map(({ id, code, count }) => ({ id: id.slice(0, 64), code, ...(count ? { count } : {}) })),
      ...(assembly.build.refused.length > FRAME_LIST_MAX ? [{ id: 'bars_over_limit', code: 'TOO_LARGE' as const, count: assembly.build.refused.length - FRAME_LIST_MAX }] : []),
    ],
    notes: assembly.build.notes.slice(0, FRAME_LIST_MAX),
    landmarks: assembly.fit.landmarks.length, feet: 0,
    polylines: assembly.build.polylines.map((line) => ({ id: line.id, mirror: line.mirror, radius: line.radius, points: line.points.map(({ x, y, z }) => ({ x: tenth(x), y: tenth(y), z: tenth(z) })) })),
    photos: photoFitRecordOf(assembly.fit, evidence.toleranceMm) as unknown as Record<string, unknown>,
  };
}
