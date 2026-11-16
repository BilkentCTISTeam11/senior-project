/**
 * OC-10a part 8b (plan rule 35, 2026-11-16): the frame layer measured against the product photos instead of a scan. The model
 * traces each bar of the frame in the frame-view photos (FRONT, the diagonals, SIDE) as 2D points, and (pm-6) where the
 * corners of the measured box appear in each of them; this file fits one pinhole camera per photo to the declared box (its
 * angle, roll, position and lens), triangulates every corner a bar has from two or more photos as the point nearest their
 * rays, checks that the photos agree, snaps an end only onto what the answer says it meets, and hands part 8 the bars in its
 * own language (named points and `FrameBar`s), so `barsToCylinders`, `replaceFrame`, `checkConnections` and the record are
 * part 8's. Pure: no database, no storage, no model call, no clock, no randomness. Spec: OC-10a "Part 8b — frame layer
 * against the photos" and "Part 8b — the camera fit after the first paid trial".
 *
 * Rule 19: every corner comes from at least two photos and is placed where they agree; a bar the photos do not place (seen in
 * one photo only, photos that contradict each other, a corner far outside the box, a trace that cannot be read) is refused
 * with a closed code and reaches the version as an end with a problem, never silently dropped. Code moves no point except
 * onto what the answer names an end to meet, within the tolerance, and adds no bar, mirror or repeat. The cameras are fitted
 * from the box alone (its corners, else its outline), never from the bars they then check.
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

/**
 * The eight corners of the measured box (W × D × H, standing on the floor), named by the faces they join: left x = 0 and
 * right x = W as one faces the front, back z = 0 and front z = D, floor y = 0 and top y = H. pm-6 asks where each appears.
 */
export const BOX_CORNER_NAMES = [
  'leftBackFloor', 'rightBackFloor', 'leftFrontFloor', 'rightFrontFloor', 'leftBackTop', 'rightBackTop', 'leftFrontTop', 'rightFrontTop',
] as const;
export type BoxCornerName = (typeof BOX_CORNER_NAMES)[number];
/** A named corner of the box, mm. */
export const boxCornerOf = (name: BoxCornerName, box: BoxMm): Mm3 => ({
  x: name.startsWith('right') ? box.width : 0, y: name.endsWith('Top') ? box.height : 0, z: name.includes('Front') ? box.depth : 0,
});

export interface PhotoViewAnswer {
  photo: number;
  side: PhotoSide;
  outline: { left: number; top: number; right: number; bottom: number };
  /** pm-6: the box's corners the answer placed in this photo (a pm-5 answer has none: the camera is then fitted to the outline). */
  corners: { name: BoxCornerName; at: PhotoPoint }[];
}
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
/** A box corner may lie a little outside the photo (the box is wider than the product it holds): read from −500 to 1500. */
const CORNER_SPAN_MARGIN = 500;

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
    // pm-6: a list of named corners; the first of each name counts, an unknown name or a point far outside the photo is left out.
    const given = new Map<BoxCornerName, PhotoPoint>();
    for (const c of (Array.isArray(v.corners) ? v.corners : []).filter(isObject).slice(0, 2 * BOX_CORNER_NAMES.length)) {
      const at = pointOf(c);
      const name = BOX_CORNER_NAMES.find((each) => each === c.name);
      if (name && at && !given.has(name) && [at.x, at.y].every((value) => value >= -CORNER_SPAN_MARGIN && value <= PHOTO_SPAN + CORNER_SPAN_MARGIN)) given.set(name, at);
    }
    const corners = [...given].map(([name, at]) => ({ name, at }));
    views.push({ photo: v.photo as number, side: v.side === 'LEFT' || v.side === 'RIGHT' ? v.side : 'NONE', outline: { left: o.left as number, top: o.top as number, right: o.right as number, bottom: o.bottom as number }, corners });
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
 * One photo's pinhole camera (spec "The camera fit after the first paid trial"). Yaw θ about the vertical (θ > 0: the camera
 * stands towards the box's right face, x = W), pitch φ (> 0: looking down), roll ρ about the line of sight, the camera's
 * centre `at` (mm, the box's coordinates) and its focal length in image units (one unit = the photo's height; X runs from 0 to
 * the aspect, Y from 0 down to 1; the principal point is the photo's centre). Right r = (cos θ, 0, −sin θ), up
 * u = (−sin θ sin φ, cos φ, −cos θ sin φ), forward f = (−sin θ cos φ, −sin φ, −cos θ cos φ), then r and u turned by ρ.
 * A point P at d = P − at lands at X = aspect/2 + F·(r·d)/(f·d), Y = 1/2 − F·(u·d)/(f·d).
 */
export interface PhotoCamera {
  photo: number;
  slot: PhotoFrameSlot;
  side: PhotoSide;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  /** The focal length in image units (the photo's height = 1). */
  focal: number;
  /** The same as a 35 mm-equivalent focal length (on the 43.27 mm diagonal), mm. */
  focalMm: number;
  /** The camera's centre, mm in the box's coordinates. */
  at: Mm3;
  aspect: number;
  /** CORNERS: fitted to the box's corners the answer placed (pm-6). OUTLINE: to the outline only (a pm-5 answer, or too few corners). */
  fit: 'CORNERS' | 'OUTLINE';
  /** CORNERS: the corners' RMS reprojection error, mm at their depth. OUTLINE: null. */
  cornerRmsMm: number | null;
}

/** A 35 mm frame's diagonal, mm: the reference of a 35 mm-equivalent focal length. */
const FULL_FRAME_DIAGONAL_MM = 43.27;
/** A phone's main camera: 26 mm equivalent (about 79.5° across the diagonal, 67° across the long edge of a 4:3 photo). */
export const PHOTO_FOCAL_MM = 26;
/** The bounded search of the lens when a photo has six corners or more: 22 to 40 mm equivalent (a wider lens, crops, a 2× crop's start). */
export const PHOTO_FOCAL_SEARCH_MM = [22, 24, 26, 28, 30, 33, 36, 40] as const;
/** The focal length in image units of a 35 mm-equivalent lens on a photo of this aspect. */
export const focalOf = (focalMm: number, aspect: number): number => (focalMm * Math.hypot(aspect, 1)) / FULL_FRAME_DIAGONAL_MM;

const dot = (a: Mm3, b: Mm3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: Mm3, b: Mm3): Mm3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const centreOf = (box: BoxMm): Mm3 => ({ x: box.width / 2, y: box.height / 2, z: box.depth / 2 });
const distance = (a: Mm3, b: Mm3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** The camera's right, up and forward vectors. */
function axesOf(yawDeg: number, pitchDeg: number, rollDeg: number): { r: Mm3; u: Mm3; f: Mm3 } {
  const [t, p, q] = [yawDeg * DEG, pitchDeg * DEG, rollDeg * DEG];
  const r0 = { x: Math.cos(t), y: 0, z: -Math.sin(t) };
  const u0 = { x: -Math.sin(t) * Math.sin(p), y: Math.cos(p), z: -Math.cos(t) * Math.sin(p) };
  const f = { x: -Math.sin(t) * Math.cos(p), y: -Math.sin(p), z: -Math.cos(t) * Math.cos(p) };
  const [c, s] = [Math.cos(q), Math.sin(q)];
  return {
    r: { x: c * r0.x + s * u0.x, y: c * r0.y + s * u0.y, z: c * r0.z + s * u0.z },
    u: { x: c * u0.x - s * r0.x, y: c * u0.y - s * r0.y, z: c * u0.z - s * r0.z },
    f,
  };
}

/** A point of the box (mm) as the camera sees it, in image units (X across, Y down), and its depth along the view (mm). */
export function projectPoint(cam: Pick<PhotoCamera, 'yawDeg' | 'pitchDeg' | 'rollDeg' | 'focal' | 'at' | 'aspect'>, p: Mm3): { X: number; Y: number; depth: number } {
  const { r, u, f } = axesOf(cam.yawDeg, cam.pitchDeg, cam.rollDeg);
  const d = sub(p, cam.at);
  const depth = dot(f, d);
  return { X: cam.aspect / 2 + (cam.focal * dot(r, d)) / depth, Y: 0.5 - (cam.focal * dot(u, d)) / depth, depth };
}

/** A traced point (0..1000 of width and height) in image units. */
const imagePoint = (p: PhotoPoint, aspect: number): { X: number; Y: number } => ({ X: (p.x / PHOTO_SPAN) * aspect, Y: p.y / PHOTO_SPAN });

/** Solves A v = b by Gaussian elimination with partial pivoting; null when A is singular. */
function solveLinear(a: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[pivot]![c]!)) pivot = r;
    if (!(Math.abs(m[pivot]![c]!) > 1e-14)) return null;
    [m[c], m[pivot]] = [m[pivot]!, m[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = m[r]![c]! / m[c]![c]!;
      if (k !== 0) for (let j = c; j <= n; j++) m[r]![j]! -= k * m[c]![j]!;
    }
  }
  const v = m.map((row, i) => row[n]! / row[i]!);
  return v.every(Number.isFinite) ? v : null;
}

const sumSq = (values: readonly number[]): number => values.reduce((sum, value) => sum + value * value, 0);

/** Levenberg–Marquardt with a forward-difference Jacobian: deterministic, a few dozen steps. */
function leastSquares(start: readonly number[], residuals: (v: readonly number[]) => number[], iterations = 80): { v: number[]; cost: number } {
  let v = [...start];
  let r = residuals(v);
  let cost = sumSq(r);
  let lambda = 1e-3;
  const n = v.length;
  for (let it = 0; it < iterations; it++) {
    const jac = v.map((_, j) => {
      const w = [...v];
      w[j]! += 1e-6;
      return residuals(w).map((value, i) => (value - r[i]!) / 1e-6);
    });
    const a = jac.map((ji) => jac.map((jk) => ji.reduce((sum, value, m) => sum + value * jk[m]!, 0)));
    const g = jac.map((ji) => -ji.reduce((sum, value, m) => sum + value * r[m]!, 0));
    let stepped = false;
    for (let tries = 0; tries < 12 && !stepped; tries++) {
      const damped = a.map((row, i) => row.map((value, k) => (i === k ? value * (1 + lambda) + 1e-12 : value)));
      const step = solveLinear(damped, g);
      if (step) {
        const w = v.map((value, i) => value + step[i]!);
        const rw = residuals(w);
        const cw = sumSq(rw);
        if (cw < cost) {
          const gain = cost - cw;
          [v, r, cost, stepped] = [w, rw, cw, true];
          lambda = Math.max(1e-9, lambda / 3);
          if (gain < 1e-14 * Math.max(1, cost)) return { v, cost };
          continue;
        }
      }
      lambda *= 10;
    }
    if (!stepped || n === 0) break;
  }
  return { v, cost };
}

/** A residual for a point behind the camera (in image units): far outside any photo, so the fit turns away from it. */
const BEHIND = 10;

/** The yaw range a slot allows its camera, degrees (signed; SIDE either side). */
const slotYawOk = (slot: PhotoFrameSlot, yawDeg: number): boolean => {
  const a = Math.abs(yawDeg);
  if (slot === 'FRONT') return a <= 40;
  if (slot === 'SIDE') return a >= 50 && a <= 130;
  return slot === 'DIAGONAL_LEFT' ? yawDeg <= -10 && yawDeg >= -80 : yawDeg >= 10 && yawDeg <= 80;
};
const slotYawStarts = (slot: PhotoFrameSlot): number[] =>
  slot === 'FRONT' ? [0, -25, 25] : slot === 'SIDE' ? [-90, 90, -65, 65] : slot === 'DIAGONAL_LEFT' ? [-45, -25, -65] : [45, 25, 65];
const PITCH_STARTS = [5, 25, 45];
/** A fitted camera is taken as a photo of the product only within these: pitch −20..75°, roll ±25°. */
const PITCH_RANGE = [-20, 75] as const;
const ROLL_MAX = 25;
const wrapDeg = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

/** The camera from parameters [yaw, pitch, roll (radians), x, y, z (metres)]. */
const cameraOf = (v: readonly number[], focal: number, aspect: number) => ({
  yawDeg: v[0]! / DEG, pitchDeg: v[1]! / DEG, rollDeg: v[2]! / DEG, focal, aspect, at: { x: v[3]! * 1000, y: v[4]! * 1000, z: v[5]! * 1000 },
});
/** Starting parameters: looking at the box's centre from `dist` mm along the yaw and pitch. */
function startOf(box: BoxMm, yawDeg: number, pitchDeg: number, dist: number): number[] {
  const { f } = axesOf(yawDeg, pitchDeg, 0);
  const c = centreOf(box);
  return [yawDeg * DEG, pitchDeg * DEG, 0, (c.x - f.x * dist) / 1000, (c.y - f.y * dist) / 1000, (c.z - f.z * dist) / 1000];
}

/** Why a photo could not be fitted, for the fix's lines. */
type CameraFit = { cam: PhotoCamera } | { why: string };

/**
 * pm-6: a camera from the box's corners the answer placed in the photo (four or more): yaw, pitch, roll and position by least
 * squares on their reprojection, from a fixed grid of starts; the lens fixed at 26 mm equivalent with fewer than six corners,
 * else the best of the bounded search (a slight pull to 26 mm breaks near-ties). Refused when the corners do not fit one
 * camera (RMS over `rmsMaxMm`) or the camera is not the slot's (yaw out of its range, pitch or roll out of bounds).
 */
function cornersCamera(view: PhotoFrameView, answer: PhotoViewAnswer, box: BoxMm, rmsMaxMm: number): CameraFit {
  const known = answer.corners.map(({ name, at }) => ({ P: boxCornerOf(name, box), seen: imagePoint(at, view.aspect) }));
  let spreadImage = 0;
  let spreadBox = 0;
  for (const a of known) {
    for (const b of known) {
      spreadImage = Math.max(spreadImage, Math.hypot(a.seen.X - b.seen.X, a.seen.Y - b.seen.Y));
      spreadBox = Math.max(spreadBox, distance(a.P, b.P));
    }
  }
  if (!(spreadImage > 0.02)) return { why: 'its box corners lie on top of each other' };
  let best: { v: number[]; focal: number; focalMm: number; score: number; rms: number } | null = null;
  for (const focalMm of known.length >= 6 ? PHOTO_FOCAL_SEARCH_MM : [PHOTO_FOCAL_MM]) {
    const focal = focalOf(focalMm, view.aspect);
    const residuals = (v: readonly number[]) => {
      const cam = cameraOf(v, focal, view.aspect);
      return known.flatMap(({ P, seen }) => {
        const at = projectPoint(cam, P);
        return at.depth > 1 ? [at.X - seen.X, at.Y - seen.Y] : [BEHIND, BEHIND];
      });
    };
    for (const yaw of slotYawStarts(view.slot)) {
      for (const pitch of PITCH_STARTS) {
        const fit = leastSquares(startOf(box, yaw, pitch, (focal * spreadBox) / spreadImage), residuals);
        const rms = Math.sqrt(fit.cost / known.length);
        const score = rms * (1 + 0.05 * Math.abs(Math.log(focalMm / PHOTO_FOCAL_MM)));
        if (!best || score < best.score - 1e-12) best = { v: fit.v, focal, focalMm, score, rms };
      }
    }
  }
  const cam = cameraOf(best!.v, best!.focal, view.aspect);
  const yawDeg = wrapDeg(cam.yawDeg);
  const rollDeg = wrapDeg(cam.rollDeg);
  const errorsMm = known.map(({ P, seen }) => {
    const at = projectPoint(cam, P);
    return at.depth > 1 ? (Math.hypot(at.X - seen.X, at.Y - seen.Y) * at.depth) / cam.focal : Infinity;
  });
  const rmsMm = Math.sqrt(errorsMm.reduce((sum, e) => sum + e * e, 0) / errorsMm.length);
  const camera: PhotoCamera = {
    photo: view.photo, slot: view.slot, side: answer.side, ...cam, yawDeg, rollDeg, focalMm: best!.focalMm, fit: 'CORNERS', cornerRmsMm: Number.isFinite(rmsMm) ? rmsMm : null,
  };
  if (!Number.isFinite(rmsMm) || rmsMm > rmsMaxMm) return { why: `its box corners do not fit one camera (they are ${Number.isFinite(rmsMm) ? `${Math.round(rmsMm)} mm` : 'behind the camera'} off on average; at most ${Math.round(rmsMaxMm)} mm)` };
  if (!slotYawOk(view.slot, yawDeg)) return { why: `its box corners put the camera at ${Math.round(yawDeg)}° round from the front, which is not a ${view.slot.toLowerCase().replace('_', ' ')} photo: check the corners' names (left is x = 0 as you face the front)` };
  if (camera.pitchDeg < PITCH_RANGE[0] || camera.pitchDeg > PITCH_RANGE[1] || Math.abs(rollDeg) > ROLL_MAX) return { why: `its box corners put the camera at a pitch of ${Math.round(camera.pitchDeg)}° and a roll of ${Math.round(rollDeg)}°, which no photo of the product is taken at` };
  return { cam: camera };
}

/** The yaw a FRONT or SIDE photo implies (SIDE by its side; null without one). */
const fixedYaw = (slot: PhotoFrameSlot, side: PhotoSide): number | null => {
  if (slot === 'FRONT') return 0;
  if (slot === 'SIDE') return side === 'LEFT' ? -90 : side === 'RIGHT' ? 90 : null;
  return null;
};

const outlineOk = (o: PhotoViewAnswer['outline']): boolean =>
  [o.left, o.top, o.right, o.bottom].every((v) => v >= 0 && v <= PHOTO_SPAN) && o.right - o.left >= 20 && o.bottom - o.top >= 20;

/** The outline's misfit allowed, image units: 0.02 (20 of 1000) on average over its four sides. */
const OUTLINE_RMS_MAX = 0.02;

/**
 * A pm-5 answer (or a view with fewer than four corners): the camera from the outline alone, which is taken as the box's
 * projection (its eight corners' extent). The lens is 26 mm equivalent and the roll 0; FRONT and SIDE take their yaw from the
 * slot and side, so four sides fix pitch and position; a diagonal's yaw is free, pulled lightly towards 45° on its slot's side
 * (four numbers cannot fix five). Weaker than the corners: a round or open product's outline is not its box's.
 */
function outlineCamera(view: PhotoFrameView, answer: PhotoViewAnswer, box: BoxMm, rmsMax = OUTLINE_RMS_MAX): CameraFit {
  if (!outlineOk(answer.outline)) return { why: `its outline is out of range (left < right, top < bottom, within 0..${PHOTO_SPAN})` };
  const diagonal = view.slot === 'DIAGONAL_LEFT' || view.slot === 'DIAGONAL_RIGHT';
  const yaw = diagonal ? (view.slot === 'DIAGONAL_LEFT' ? -45 : 45) : fixedYaw(view.slot, answer.side);
  if (yaw === null) return { why: 'it is a side photo without its side (LEFT or RIGHT)' };
  const o = answer.outline;
  const target = [(o.left / PHOTO_SPAN) * view.aspect, o.top / PHOTO_SPAN, (o.right / PHOTO_SPAN) * view.aspect, o.bottom / PHOTO_SPAN];
  const focal = focalOf(PHOTO_FOCAL_MM, view.aspect);
  const corners = BOX_CORNER_NAMES.map((name) => boxCornerOf(name, box));
  // Parameters: [yaw?, pitch, x, y, z]; the roll is 0.
  const full = (v: readonly number[]): number[] => (diagonal ? [v[0]!, v[1]!, 0, v[2]!, v[3]!, v[4]!] : [yaw * DEG, v[0]!, 0, v[1]!, v[2]!, v[3]!]);
  const residuals = (v: readonly number[]) => {
    const cam = cameraOf(full(v), focal, view.aspect);
    const seen = corners.map((p) => projectPoint(cam, p));
    if (seen.some((s) => !(s.depth > 1))) return [BEHIND, BEHIND, BEHIND, BEHIND, ...(diagonal ? [0] : [])];
    const xs = seen.map((s) => s.X);
    const ys = seen.map((s) => s.Y);
    const fit = [Math.min(...xs) - target[0]!, Math.min(...ys) - target[1]!, Math.max(...xs) - target[2]!, Math.max(...ys) - target[3]!];
    return diagonal ? [...fit, 0.02 * (v[0]! - yaw * DEG)] : fit;
  };
  const across = box.width * Math.abs(Math.cos(yaw * DEG)) + box.depth * Math.abs(Math.sin(yaw * DEG));
  const dist = (focal * across) / Math.max(0.02, target[2]! - target[0]!);
  let best: { v: number[]; cost: number } | null = null;
  for (const pitch of PITCH_STARTS) {
    const s = startOf(box, yaw, pitch, dist);
    const fit = leastSquares(diagonal ? [s[0]!, s[1]!, s[3]!, s[4]!, s[5]!] : [s[1]!, s[3]!, s[4]!, s[5]!], residuals);
    if (!best || fit.cost < best.cost - 1e-15) best = fit;
  }
  const cam = cameraOf(full(best!.v), focal, view.aspect);
  const rms = Math.sqrt(sumSq(residuals(best!.v).slice(0, 4)) / 4);
  if (!(rms <= rmsMax)) return { why: `its outline does not fit the measured box (${Math.round(rms * PHOTO_SPAN)} of ${PHOTO_SPAN} off on average)` };
  if (cam.pitchDeg < PITCH_RANGE[0] || cam.pitchDeg > PITCH_RANGE[1] || !slotYawOk(view.slot, wrapDeg(cam.yawDeg))) return { why: `its outline puts the camera at a pitch of ${Math.round(cam.pitchDeg)}° and ${Math.round(wrapDeg(cam.yawDeg))}° round from the front` };
  return { cam: { photo: view.photo, slot: view.slot, side: answer.side, ...cam, yawDeg: wrapDeg(cam.yawDeg), focalMm: PHOTO_FOCAL_MM, fit: 'OUTLINE', cornerRmsMm: null } };
}

/** Rays closer than this in angle do not fix a point (two photos from the same direction), degrees. */
const RAY_ANGLE_MIN = 2;

/** The ray from a camera through an image point: its origin (the camera's centre) and unit direction. */
function rayOf(cam: PhotoCamera, seen: { X: number; Y: number }): { o: Mm3; d: Mm3 } {
  const { r, u, f } = axesOf(cam.yawDeg, cam.pitchDeg, cam.rollDeg);
  const a = (seen.X - cam.aspect / 2) / cam.focal;
  const b = (0.5 - seen.Y) / cam.focal;
  const d = { x: f.x + a * r.x + b * u.x, y: f.y + a * r.y + b * u.y, z: f.z + a * r.z + b * u.z };
  const len = Math.hypot(d.x, d.y, d.z);
  return { o: cam.at, d: { x: d.x / len, y: d.y / len, z: d.z / len } };
}

/**
 * One corner from its observations: the point nearest their rays (least squares), refined on the reprojection error; its
 * error in each photo in mm (the image distance at the point's depth: × depth / focal). Null with fewer than two photos or
 * rays from one direction; `behind` names a photo whose camera has the point behind it.
 */
export function triangulate(observations: readonly { cam: PhotoCamera; seen: { X: number; Y: number } }[]): { point: Mm3; errors: { photo: number; mm: number }[]; behind: number[] } | null {
  if (observations.length < 2) return null;
  const rays = observations.map(({ cam, seen }) => rayOf(cam, seen));
  let widest = 0;
  for (const a of rays) for (const b of rays) widest = Math.max(widest, Math.acos(Math.min(1, Math.abs(dot(a.d, b.d)))) / DEG);
  if (widest < RAY_ANGLE_MIN) return null;
  const a = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (const { o, d } of rays) {
    const dv = [d.x, d.y, d.z];
    const ov = [o.x, o.y, o.z];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const m = (i === j ? 1 : 0) - dv[i]! * dv[j]!;
        a[i]![j]! += m;
        b[i]! += m * ov[j]!;
      }
    }
  }
  const v = solveLinear(a, b);
  if (!v) return null;
  // Refined on the error the check measures: each photo's image distance at the point's depth, in metres.
  const residuals = (w: readonly number[]) => observations.flatMap(({ cam, seen }) => {
    const at = projectPoint(cam, { x: w[0]! * 1000, y: w[1]! * 1000, z: w[2]! * 1000 });
    return at.depth > 1 ? [((at.X - seen.X) * at.depth) / cam.focal / 1000, ((at.Y - seen.Y) * at.depth) / cam.focal / 1000] : [BEHIND, BEHIND];
  });
  const start = v.map((value) => value / 1000);
  const refined = leastSquares(start, residuals, 20);
  const w = refined.cost <= sumSq(residuals(start)) ? refined.v : start;
  const point = { x: w[0]! * 1000, y: w[1]! * 1000, z: w[2]! * 1000 };
  const behind: number[] = [];
  const errors = observations.map(({ cam, seen }) => {
    const at = projectPoint(cam, point);
    if (!(at.depth > 1)) behind.push(cam.photo);
    return { photo: cam.photo, mm: at.depth > 1 ? (Math.hypot(at.X - seen.X, at.Y - seen.Y) * at.depth) / cam.focal : Infinity };
  });
  return { point, errors, behind };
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
  cameras: {
    photo: number; slot: PhotoFrameSlot; side: PhotoSide; yawDeg: number; pitchDeg: number; rollDeg: number; focalMm: number;
    /** The camera's distance from the box's centre, mm. */
    distanceMm: number;
    cornerRmsMm: number | null;
    fit: 'CORNERS' | 'OUTLINE';
  }[];
  /** Frame-view photos of the answer that no camera could be fitted to (corners or an outline out of range, a side that is missing). */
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

/** The box corners may miss one camera by this much on average before the photo is not fitted: twice the tolerance (uncalibrated). */
export const photoCornerRmsMaxMm = (toleranceMm: number): number => 2 * toleranceMm;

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

/** The side a camera stands on, by its yaw: within 10° of the front it shows neither. */
const sideOfYaw = (yawDeg: number): PhotoSide => (yawDeg <= -10 ? 'LEFT' : yawDeg >= 10 ? 'RIGHT' : 'NONE');

/**
 * The traced answer fitted to the box: cameras, corners, the checks of part 8b (two photos a corner, agreement within the
 * tolerance, inside the box), the ends snapped onto what they name, and part 8's `FrameAnswer` with its named points.
 * `diagnostic.outlineRmsMax` is for the trial script's re-fit only (how far the bars agree when every outline camera is
 * taken); the product never passes it.
 */
export function fitPhotoFrame(answer: PhotoFrameAnswer, evidence: PhotoFrameEvidence, diagnostic: { outlineRmsMax?: number } = {}): PhotoFit {
  const { box, toleranceMm: tol } = evidence;
  const lines: string[] = [];
  const unfit: number[] = [];
  const unfitWhy: string[] = [];
  const viewOf = new Map(evidence.views.map((view) => [view.photo, view]));
  const answers = new Map<number, PhotoViewAnswer>();
  for (const v of answer.views) if (viewOf.has(v.photo) && !answers.has(v.photo)) answers.set(v.photo, v);

  // One camera per photo, from the box alone: its corners (pm-6, four or more), else its outline.
  const cameras = new Map<number, PhotoCamera>();
  for (const [photo, v] of answers) {
    const view = viewOf.get(photo)!;
    const fitted = v.corners.length >= 4 ? cornersCamera(view, v, box, photoCornerRmsMaxMm(tol)) : outlineCamera(view, v, box, diagnostic.outlineRmsMax);
    if ('cam' in fitted) {
      cameras.set(photo, fitted.cam);
      // The side the answer names is a cross-check of a camera fitted to the corners (their names fix it): told, not used.
      const seen = sideOfYaw(fitted.cam.yawDeg);
      if (fitted.cam.fit === 'CORNERS' && v.side !== 'NONE' && seen !== 'NONE' && seen !== v.side) {
        lines.push(`photo ${photo}: you said it shows the ${v.side.toLowerCase()} side, but its box corners put the camera on the ${seen.toLowerCase()} side (${Math.round(fitted.cam.yawDeg)}° round from the front): check the side and the corners' names`);
      }
    } else {
      unfit.push(photo);
      unfitWhy.push(`photo ${photo}: ${fitted.why}`);
    }
  }
  if (unfit.length) lines.push(`the program could not fit photo${unfit.length === 1 ? '' : 's'} ${unfit.join(', ')} to the measured box: ${unfitWhy.join('; ')}`);

  // Each bar's traces, read: a bar whose traces cannot be read is refused at once.
  type Read = { index: number; bar: PhotoBar; id: string; n: number; obs: Map<number, (PhotoPoint | null)[]> } | { index: number; bar: PhotoBar; id: string; invalid: string };
  const reads: Read[] = answer.bars.map((bar, index) => {
    const id = frameBarId(bar.id) || `bar_${index + 1}`;
    const traces = bar.traces.filter((trace) => viewOf.has(trace.photo));
    const n = traces[0]?.points.length ?? 0;
    if (traces.length === 0) return { index, bar, id, invalid: 'it is traced on no frame-view photo of the request (front, a diagonal or the side)' };
    if (n < 2 || n > PHOTO_FRAME_LIMITS.points) return { index, bar, id, invalid: `a trace needs 2 to ${PHOTO_FRAME_LIMITS.points} points; it has ${n}` };
    if (traces.some((trace) => trace.points.length !== n)) return { index, bar, id, invalid: 'its traces have different numbers of points; every trace lists the same corners in the same order' };
    if (traces.some((trace) => trace.points.some((p) => p !== null && (p.x < 0 || p.x > PHOTO_SPAN || p.y < 0 || p.y > PHOTO_SPAN)))) return { index, bar, id, invalid: `a point lies outside 0..${PHOTO_SPAN} (points are in 0 to ${PHOTO_SPAN} of the photo's width and height, not in pixels)` };
    const obs = new Map<number, (PhotoPoint | null)[]>();
    for (const trace of traces) if (!obs.has(trace.photo)) obs.set(trace.photo, trace.points);
    return { index, bar, id, n, obs };
  });

  const observationsOf = (read: Extract<Read, { n: number }>, k: number) => {
    const out: { cam: PhotoCamera; seen: { X: number; Y: number } }[] = [];
    for (const [photo, points] of read.obs) {
      const cam = cameras.get(photo);
      const p = points[k];
      if (cam && p) out.push({ cam, seen: imagePoint(p, cam.aspect) });
    }
    return out;
  };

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
      const t = obs.length >= 2 ? triangulate(obs) : null;
      if (!t) {
        refused = 'ONE_VIEW';
        why.push(obs.length >= 2
          ? `point ${k + 1} is seen from one direction only (photos ${obs.map((o) => o.cam.photo).join(', ')}); it needs two photos taken from different sides`
          : `point ${k + 1} is seen in ${obs.length} fitted photo${obs.length === 1 ? '' : 's'} (${obs.map((o) => o.cam.photo).join(', ') || 'none'}); every point needs two`);
        break;
      }
      const max = Math.max(...t.errors.map((e) => e.mm));
      worst = Math.max(worst, Number.isFinite(max) ? max : 0);
      if (t.behind.length || max > tol) {
        refused = 'VIEWS_DISAGREE';
        why.push(t.behind.length
          ? `the photos disagree on point ${k + 1}: where the others put it, it is behind photo ${t.behind.join(', ')}'s camera; the traces may not follow the same bar`
          : `the photos disagree on point ${k + 1} by up to ${Math.round(max)} mm (${t.errors.map((e) => `photo ${e.photo}: ${Math.round(e.mm)} mm`).join(', ')}; at most ${tol} mm): the traces may not follow the same bar`);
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
export function photoFitRecordOf(fit: PhotoFit, toleranceMm: number, box?: BoxMm): PhotoFitRecord {
  return {
    toleranceMm,
    cameras: fit.cameras.map((cam) => ({
      photo: cam.photo, slot: cam.slot, side: cam.side, yawDeg: tenth(cam.yawDeg), pitchDeg: tenth(cam.pitchDeg), rollDeg: tenth(cam.rollDeg), focalMm: tenth(cam.focalMm),
      distanceMm: Math.round(box ? distance(cam.at, centreOf(box)) : Math.hypot(cam.at.x, cam.at.y, cam.at.z)),
      cornerRmsMm: cam.cornerRmsMm === null ? null : tenth(cam.cornerRmsMm), fit: cam.fit,
    })),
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
    photos: photoFitRecordOf(assembly.fit, evidence.toleranceMm, evidence.box) as unknown as Record<string, unknown>,
  };
}
