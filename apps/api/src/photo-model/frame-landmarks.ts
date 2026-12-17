/**
 * OC-10a part 8b, pm-7 (plan rule 36, 2026-11-16): the photos' cameras solved from points that are really visible in them.
 * The second paid trial showed that the eight corners of the measured box do not exist on a round, open chair: the model
 * placed imaginary points and no camera fitted. Here the answer names the frame's own points once (each leg's floor contact,
 * the joints where bars meet, a fixed point of a hoop on the product's mirror plane) and marks each in every frame-view photo
 * that shows it. This file solves every photo's pinhole camera and every point's position together (a small bundle
 * adjustment): feet lie on the floor (y = 0), a point that touches a face of the measured box lies on it (the box holds the
 * whole product, so its highest point is at y = H), a point named as its own twin lies on the mirror plane x = W/2, and twins
 * are mirror images. The stated size is the metric anchor; nothing is fitted to the bars it then checks (their bends are
 * triangulated from the solved cameras in `frame-photos.ts`). Pure: no database, no storage, no clock, no randomness.
 * Spec: OC-10a "Part 8b — landmarks (pm-7)".
 */
import type { BoxMm, Mm3 } from './frame';
import {
  BEHIND, cameraOf, distance, errorMmOf, focalMmOf, focalOf, PHOTO_FOCAL_MM, PITCH_RANGE, PITCH_STARTS, projectPoint, ROLL_MAX, slotYawOk, slotYawStarts, solveLinear, startOf,
  sumSq, triangulate, wrapDeg, type PhotoCamera, type PhotoSide,
} from './frame-camera';
import type { PhotoFrameView } from './frame-photos';

// ------------------------------------------------------------------------------------------------------- the answer's points

/** FOOT: where a piece of the frame stands on the floor. JOINT: where bars meet, or a bar meets a part or ring. POINT: another fixed, sharp point (a bar's free end, a corner, the middle of a hoop on the mirror plane). */
export const LANDMARK_KINDS = ['FOOT', 'JOINT', 'POINT'] as const;
export type LandmarkKind = (typeof LANDMARK_KINDS)[number];
/** The faces of the measured box a point may touch: top y = H, left x = 0, right x = W, front z = D, back z = 0. */
export const LANDMARK_FACES = ['top', 'left', 'right', 'front', 'back'] as const;
export type LandmarkFace = (typeof LANDMARK_FACES)[number];
/** Rough place, used only to start the solve: across (left x = 0 to right) and along (back z = 0 to front). */
export const LANDMARK_ACROSS = ['LEFT', 'MIDDLE', 'RIGHT'] as const;
export const LANDMARK_ALONG = ['BACK', 'MIDDLE', 'FRONT'] as const;

export interface PhotoLandmark {
  name: string;
  kind: LandmarkKind;
  /** The point's mirror twin about x = W/2: another point's name, its own name when it lies on the mirror plane, '' for none. */
  twin: string;
  touches: LandmarkFace[];
  leftRight: (typeof LANDMARK_ACROSS)[number];
  frontBack: (typeof LANDMARK_ALONG)[number];
  what: string;
}
/** A point as one photo shows it: 0..1000 of the photo's width (x) and height (y). */
export interface PhotoMark { point: string; at: { x: number; y: number } }

/** An answer's bounds: 24 points, 24 marks a photo, names of 40 characters. */
export const LANDMARK_LIMITS = { points: 24, marks: 24, name: 40 } as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A point's name as the program compares it: lower case, letters, digits and underscores, at most 40 characters. */
export const landmarkNameOf = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, LANDMARK_LIMITS.name) : '';

/** The answer's points, read leniently: the first of each name counts; an unknown kind is a POINT, unknown faces are left out. */
export function landmarksOf(value: unknown): PhotoLandmark[] {
  const out: PhotoLandmark[] = [];
  for (const p of (Array.isArray(value) ? value : []).filter(isObject)) {
    const name = landmarkNameOf(p.name);
    if (!name || out.some((each) => each.name === name)) continue;
    const touches = (Array.isArray(p.touches) ? p.touches : []).filter((face): face is LandmarkFace => LANDMARK_FACES.includes(face as LandmarkFace));
    out.push({
      name,
      kind: LANDMARK_KINDS.find((kind) => kind === p.kind) ?? 'POINT',
      twin: landmarkNameOf(p.twin),
      touches: [...new Set(touches)],
      leftRight: LANDMARK_ACROSS.find((each) => each === p.leftRight) ?? 'MIDDLE',
      frontBack: LANDMARK_ALONG.find((each) => each === p.frontBack) ?? 'MIDDLE',
      what: typeof p.what === 'string' ? p.what.slice(0, 200) : '',
    });
    if (out.length >= LANDMARK_LIMITS.points) break;
  }
  return out;
}

/** One view's marks, read leniently: the first mark of each point counts; a mark far outside the photo is left out (the assembly reports it). */
export function marksOf(value: unknown): PhotoMark[] {
  const out: PhotoMark[] = [];
  for (const m of (Array.isArray(value) ? value : []).filter(isObject).slice(0, 2 * LANDMARK_LIMITS.marks)) {
    const point = landmarkNameOf(m.point);
    if (!point || !finite(m.x) || !finite(m.y) || out.some((each) => each.point === point)) continue;
    out.push({ point, at: { x: m.x, y: m.y } });
    if (out.length >= LANDMARK_LIMITS.marks) break;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------- the solve

/** The closed codes a point (and a bar on it) is refused with, as part 8b's bars. */
export type LandmarkRefusal = 'ONE_VIEW' | 'VIEWS_DISAGREE' | 'OUTSIDE_BOX' | 'TRACE_INVALID';

export interface LandmarkPointFit {
  name: string;
  kind: LandmarkKind;
  /** The fitted photos that mark it. */
  photos: number[];
  /** Where the solve put it (mm), or null when it was not placed. */
  at: Mm3 | null;
  /** Its largest error in any photo, mm at its depth (null when it was not solved). */
  maxErrorMm: number | null;
  refused: LandmarkRefusal | null;
  why: string;
}

export interface LandmarkFit {
  cameras: PhotoCamera[];
  /** Frame-view photos with marks that no camera was solved for, and why. */
  unfit: { photo: number; why: string }[];
  points: LandmarkPointFit[];
  /** What the fix is told besides the refusals: why nothing was solved, photos not fitted, twins that are not mirror images. */
  lines: string[];
  /** Observations (two per mark) minus unknowns (six per camera, each point's free coordinates); null when nothing was solved. */
  redundancy: number | null;
  /** What fixed the solve's size and place: `size: top`, `across: twins`, `depth: faces`, `turn: twins` and so on. */
  anchors: string[];
}

/** At least four marks of solved points in a photo, one on the floor and one off it. */
export const LANDMARK_MARKS_MIN = 4;
/** A photo's marks may miss its camera by this much on average (RMS, mm at their depth): the tolerance (uncalibrated). */
export const landmarkPhotoRmsMaxMm = (toleranceMm: number): number => toleranceMm;
/** The solve must have at least this many observations beyond its unknowns for every photo in it (uncalibrated). */
export const LANDMARK_REDUNDANCY_PER_PHOTO = 2;

/** The robust loss's scale on the marks, in tolerances: errors within it count almost fully, a wrong name's hundreds of mm far less (uncalibrated). */
const LANDMARK_ROBUST_TOLERANCES = 2;
/** Weights of the solve's soft terms, in metres of residual: twins, the lens's pull to 26 mm per unit of ln(f / 26). */
const W_TWIN = 1;
const W_FOCAL = 0.1;
/** A 35 mm-equivalent lens outside 18..60 mm is not a phone photo of the product (a penalty, not a clamp). */
const FOCAL_RANGE_MM = [18, 60] as const;

type Fixed = { x?: number; y?: number; z?: number };

/** The coordinates a point's kind, faces and twin fix; a string when they contradict each other. */
function fixedOf(p: PhotoLandmark, box: BoxMm): Fixed | string {
  const fixed: Fixed = {};
  const set = (axis: keyof Fixed, value: number, what: string): string | null => {
    if (fixed[axis] !== undefined && Math.abs(fixed[axis]! - value) > 1e-9) return `it cannot be ${what} and also where its other faces put it`;
    fixed[axis] = value;
    return null;
  };
  const problems = [
    p.kind === 'FOOT' ? set('y', 0, 'on the floor') : null,
    p.touches.includes('top') ? set('y', box.height, 'at the top') : null,
    p.touches.includes('left') ? set('x', 0, 'on the left face') : null,
    p.touches.includes('right') ? set('x', box.width, 'on the right face') : null,
    p.touches.includes('back') ? set('z', 0, 'on the back face') : null,
    p.touches.includes('front') ? set('z', box.depth, 'on the front face') : null,
    p.twin === p.name ? set('x', box.width / 2, 'on the mirror plane (its own twin)') : null,
  ].filter((problem): problem is string => problem !== null);
  return problems.length ? problems[0]! : fixed;
}

/** Where a point is taken to be before the solve: its fixed coordinates, else its rough place (y half the height). */
function nominalOf(p: PhotoLandmark, fixed: Fixed, box: BoxMm): Mm3 {
  const across = { LEFT: 0.2, MIDDLE: 0.5, RIGHT: 0.8 }[p.leftRight];
  const along = { BACK: 0.2, MIDDLE: 0.5, FRONT: 0.8 }[p.frontBack];
  return { x: fixed.x ?? across * box.width, y: fixed.y ?? 0.5 * box.height, z: fixed.z ?? along * box.depth };
}

/** Levenberg–Marquardt with a forward-difference Jacobian in flat arrays (the solve has up to about 100 unknowns). */
function solveLm(start: readonly number[], residuals: (v: readonly number[]) => number[], iterations = 200): { v: number[]; cost: number } {
  let v = [...start];
  let r = residuals(v);
  let cost = sumSq(r);
  let lambda = 1e-3;
  const n = v.length;
  for (let it = 0; it < iterations && n > 0; it++) {
    const m = r.length;
    const jac = new Float64Array(n * m);
    for (let j = 0; j < n; j++) {
      const w = [...v];
      const h = 1e-6;
      w[j]! += h;
      const rw = residuals(w);
      for (let i = 0; i < m; i++) jac[j * m + i] = (rw[i]! - r[i]!) / h;
    }
    const a: number[][] = [];
    const g: number[] = [];
    for (let j = 0; j < n; j++) {
      const row: number[] = new Array<number>(n).fill(0);
      for (let k = 0; k <= j; k++) {
        let sum = 0;
        for (let i = 0; i < m; i++) sum += jac[j * m + i]! * jac[k * m + i]!;
        row[k] = sum;
      }
      a.push(row);
      let gj = 0;
      for (let i = 0; i < m; i++) gj -= jac[j * m + i]! * r[i]!;
      g.push(gj);
    }
    for (let j = 0; j < n; j++) for (let k = j + 1; k < n; k++) a[j]![k] = a[k]![j]!;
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
          lambda = Math.max(1e-12, lambda / 3);
          if (gain < 1e-13 * Math.max(1e-6, cost)) return { v, cost };
          continue;
        }
      }
      lambda *= 10;
    }
    if (!stepped) break;
  }
  return { v, cost };
}

const imageOf = (at: { x: number; y: number }, aspect: number) => ({ X: (at.x / 1000) * aspect, Y: at.y / 1000 });
const sideOfYaw = (yawDeg: number): PhotoSide => (yawDeg <= -10 ? 'LEFT' : yawDeg >= 10 ? 'RIGHT' : 'NONE');

interface SolveInput {
  box: BoxMm;
  views: readonly PhotoFrameView[];
  points: readonly PhotoLandmark[];
  fixed: ReadonlyMap<string, Fixed>;
  /** Per photo in the solve: its marks of points in the solve. */
  marks: ReadonlyMap<number, readonly PhotoMark[]>;
  twins: readonly [string, string][];
  /** The scale of the robust loss on the marks, mm (the tolerance). */
  robustMm: number;
}

interface Solved { cams: Map<number, PhotoCamera>; at: Map<string, Mm3>; cost: number }

/**
 * A camera from marks of points whose place is roughly known (the start of the solve): yaw, pitch, roll and position on their
 * reprojection, the lens at 26 mm, from the slot's grid of starts. Null when the photo has fewer than three such marks.
 */
function resect(view: PhotoFrameView, marks: readonly PhotoMark[], guess: ReadonlyMap<string, Mm3>, box: BoxMm): number[] | null {
  const known = marks.filter((mark) => guess.has(mark.point)).map((mark) => ({ P: guess.get(mark.point)!, seen: imageOf(mark.at, view.aspect) }));
  if (known.length < 3) return null;
  let spreadImage = 0;
  let spreadBox = 0;
  for (const a of known) {
    for (const b of known) {
      spreadImage = Math.max(spreadImage, Math.hypot(a.seen.X - b.seen.X, a.seen.Y - b.seen.Y));
      spreadBox = Math.max(spreadBox, distance(a.P, b.P));
    }
  }
  const focal = focalOf(PHOTO_FOCAL_MM, view.aspect);
  const dist = spreadImage > 0.02 && spreadBox > 1 ? (focal * spreadBox) / spreadImage : 2000;
  const residuals = (v: readonly number[]) => {
    const cam = cameraOf(v, focal, view.aspect);
    return known.flatMap(({ P, seen }) => {
      const at = projectPoint(cam, P);
      return at.depth > 1 ? [at.X - seen.X, at.Y - seen.Y] : [BEHIND, BEHIND];
    });
  };
  let best: { v: number[]; cost: number } | null = null;
  for (const yaw of slotYawStarts(view.slot)) {
    for (const pitch of PITCH_STARTS) {
      const fit = solveLm(startOf(box, yaw, pitch, dist), residuals, 60);
      if (!best || fit.cost < best.cost - 1e-15) best = fit;
    }
  }
  return best!.v;
}

/** The bundle adjustment from one start: cameras [yaw, pitch, roll, x, y, z, ln(f / f26)], then each point's free coordinates. */
function bundle(input: SolveInput, startCams: ReadonlyMap<number, number[]>, startAt: ReadonlyMap<string, Mm3>): Solved {
  const { box, fixed, marks, twins } = input;
  const photos = [...marks.keys()];
  const viewOf = new Map(input.views.map((view) => [view.photo, view]));
  const names = input.points.map((p) => p.name).filter((name) => startAt.has(name));
  const free = names.map((name) => (['x', 'y', 'z'] as const).filter((axis) => fixed.get(name)![axis] === undefined));
  const camAt = new Map(photos.map((photo, i) => [photo, 7 * i]));
  const pointAt = new Map<string, number>();
  let offset = 7 * photos.length;
  names.forEach((name, i) => {
    pointAt.set(name, offset);
    offset += free[i]!.length;
  });
  const start = [
    ...photos.flatMap((photo) => [...startCams.get(photo)!, 0]),
    ...names.flatMap((name, i) => free[i]!.map((axis) => startAt.get(name)![axis] / 1000)),
  ];
  const pointOf = (v: readonly number[], name: string): Mm3 => {
    const f = fixed.get(name)!;
    const i = names.indexOf(name);
    const base = pointAt.get(name)!;
    const out = { x: f.x ?? 0, y: f.y ?? 0, z: f.z ?? 0 };
    free[i]!.forEach((axis, k) => { out[axis] = v[base + k]! * 1000; });
    return out;
  };
  const camOf = (v: readonly number[], photo: number) => {
    const view = viewOf.get(photo)!;
    const c = camAt.get(photo)!;
    return cameraOf(v.slice(c, c + 6), focalOf(PHOTO_FOCAL_MM, view.aspect) * Math.exp(v[c + 6]!), view.aspect);
  };
  const robustC = input.robustMm / 1000;
  const lnLow = Math.log(FOCAL_RANGE_MM[0] / PHOTO_FOCAL_MM);
  const lnHigh = Math.log(FOCAL_RANGE_MM[1] / PHOTO_FOCAL_MM);
  const residuals = (v: readonly number[]): number[] => {
    const out: number[] = [];
    const at = new Map(names.map((name) => [name, pointOf(v, name)]));
    for (const photo of photos) {
      const cam = camOf(v, photo);
      for (const mark of marks.get(photo)!) {
        const seen = imageOf(mark.at, cam.aspect);
        const p = projectPoint(cam, at.get(mark.point)!);
        if (!(p.depth > 1)) {
          out.push(BEHIND, BEHIND);
          continue;
        }
        // Robust (Cauchy, scale c): a mark far off its point (a wrong name) pulls the cameras much less than one near it, so
        // the solve keeps the others and the check then refuses that point instead of a photo.
        const [ex, ey] = [((p.X - seen.X) * p.depth) / cam.focal / 1000, ((p.Y - seen.Y) * p.depth) / cam.focal / 1000];
        const e = Math.hypot(ex, ey);
        const k = e > 1e-12 ? (robustC * Math.sqrt(Math.log1p((e * e) / (robustC * robustC)))) / e : 1;
        out.push(k * ex, k * ey);
      }
      const ln = v[camAt.get(photo)! + 6]!;
      out.push(W_FOCAL * ln, ln < lnLow ? (lnLow - ln) : ln > lnHigh ? (ln - lnHigh) : 0);
    }
    for (const [a, b] of twins) {
      const [pa, pb] = [at.get(a)!, at.get(b)!];
      out.push((W_TWIN * (pa.x + pb.x - box.width)) / 1000, (W_TWIN * (pa.y - pb.y)) / 1000, (W_TWIN * (pa.z - pb.z)) / 1000);
    }
    return out;
  };
  const fit = solveLm(start, residuals);
  const cams = new Map<number, PhotoCamera>();
  for (const photo of photos) {
    const view = viewOf.get(photo)!;
    const cam = camOf(fit.v, photo);
    const yawDeg = wrapDeg(cam.yawDeg);
    cams.set(photo, {
      photo, slot: view.slot, side: sideOfYaw(yawDeg), ...cam, yawDeg, rollDeg: wrapDeg(cam.rollDeg),
      focalMm: Math.round(focalMmOf(cam.focal, view.aspect) * 10) / 10, fit: 'LANDMARKS', cornerRmsMm: null,
    });
  }
  return { cams, at: new Map(names.map((name) => [name, pointOf(fit.v, name)])), cost: fit.cost };
}

/** The solve from two starts (points triangulated from cameras resected on the rough places; the rough places themselves); the cheaper wins. */
function solveFrom(input: SolveInput): Solved | null {
  const { box, fixed } = input;
  const viewOf = new Map(input.views.map((view) => [view.photo, view]));
  const nominal = new Map(input.points.map((p) => [p.name, nominalOf(p, fixed.get(p.name)!, box)]));
  // Points whose height is known (feet, a point at the top) start the cameras; with fewer than three in a photo, every mark does.
  const heightKnown = new Map([...nominal].filter(([name]) => fixed.get(name)!.y !== undefined));
  const cams = new Map<number, number[]>();
  for (const [photo, marks] of input.marks) {
    const view = viewOf.get(photo)!;
    const v = resect(view, marks, heightKnown, box) ?? resect(view, marks, nominal, box);
    if (!v) return null;
    cams.set(photo, v);
  }
  // Start 1: every point triangulated from those cameras (its fixed coordinates kept); start 2: the rough places.
  const triangulated = new Map<string, Mm3>();
  for (const p of input.points) {
    const obs: { cam: PhotoCamera; seen: { X: number; Y: number } }[] = [];
    for (const [photo, marks] of input.marks) {
      const mark = marks.find((each) => each.point === p.name);
      if (!mark) continue;
      const view = viewOf.get(photo)!;
      const cam = cameraOf(cams.get(photo)!, focalOf(PHOTO_FOCAL_MM, view.aspect), view.aspect);
      obs.push({ cam: { ...cam, photo, slot: view.slot, side: 'NONE', focalMm: PHOTO_FOCAL_MM, fit: 'LANDMARKS', cornerRmsMm: null }, seen: imageOf(mark.at, view.aspect) });
    }
    const t = triangulate(obs);
    const f = fixed.get(p.name)!;
    const inReach = t && t.point.x > -box.width && t.point.x < 2 * box.width && t.point.y > -box.height && t.point.y < 2 * box.height && t.point.z > -box.depth && t.point.z < 2 * box.depth;
    const base = inReach ? t.point : nominal.get(p.name)!;
    triangulated.set(p.name, { x: f.x ?? base.x, y: f.y ?? base.y, z: f.z ?? base.z });
  }
  const one = bundle(input, cams, triangulated);
  const two = bundle(input, cams, nominal);
  return two.cost < one.cost - 1e-12 ? two : one;
}

/**
 * The cameras and the points of a pm-7 answer, solved together and checked: a photo needs four marks of points that two
 * fitted photos mark (one on the floor, one off it); a camera must be its slot's; a photo whose marks miss its camera by
 * more than the tolerance on average is not fitted (and the solve runs again without it); a point that two photos put more
 * than the tolerance apart is refused VIEWS_DISAGREE (and the solve runs again without it). The size must be fixed by a point
 * at the top, or points on two opposite faces; else nothing is solved.
 */
export function solveLandmarkFrame(input: { box: BoxMm; toleranceMm: number; views: readonly PhotoFrameView[]; points: readonly PhotoLandmark[]; marks: ReadonlyMap<number, readonly PhotoMark[]> }): LandmarkFit {
  const { box, toleranceMm: tol } = input;
  const lines: string[] = [];
  const viewOf = new Map(input.views.map((view) => [view.photo, view]));
  const fixed = new Map<string, Fixed>();
  const refusedPoint = new Map<string, { code: LandmarkRefusal; why: string }>();
  for (const p of input.points) {
    const f = fixedOf(p, box);
    if (typeof f === 'string') refusedPoint.set(p.name, { code: 'TRACE_INVALID', why: f });
    else fixed.set(p.name, f);
  }
  // Marks of declared points in frame-view photos; a mark outside the photo is refused with its point.
  const marksIn = new Map<number, PhotoMark[]>();
  for (const [photo, marks] of input.marks) {
    if (!viewOf.has(photo)) continue;
    const kept: PhotoMark[] = [];
    for (const mark of marks) {
      if (!input.points.some((p) => p.name === mark.point)) {
        lines.push(`photo ${photo} marks "${mark.point}", which is not one of your points: name every point once in "points"`);
        continue;
      }
      if (mark.at.x < 0 || mark.at.x > 1000 || mark.at.y < 0 || mark.at.y > 1000) {
        if (!refusedPoint.has(mark.point)) refusedPoint.set(mark.point, { code: 'TRACE_INVALID', why: `its mark in photo ${photo} lies outside 0..1000 (x is 0 to 1000 of the photo's width, y 0 to 1000 of its height, each on its own side; not in pixels)` });
        continue;
      }
      kept.push(mark);
    }
    // The pm-7 trial: on a portrait photo the marks went past y = 1000 (one unit for both axes, the width's). Said plainly.
    const aspect = viewOf.get(photo)!.aspect;
    const over = Math.max(...marks.map((mark) => (aspect < 1 ? mark.at.y : mark.at.x)));
    if (over > 1000 && over <= 1000 * Math.max(aspect, 1 / aspect) + 20) {
      const [axis, side, other] = aspect < 1 ? ['y', 'height', 'width'] : ['x', 'width', 'height'];
      lines.push(`photo ${photo}'s marks reach ${axis} = ${Math.round(over)}: ${axis} runs from 0 to 1000 over the photo's ${side}, not in the units of its ${other}; the ${aspect < 1 ? 'bottom' : 'right'} edge is ${axis} = 1000. Write every mark and trace of this photo again in those units`);
    }
    if (kept.length) marksIn.set(photo, kept);
  }
  const unfit = new Map<number, string>();
  const twinsOf = (inSolve: ReadonlySet<string>): [string, string][] => {
    const out: [string, string][] = [];
    for (const p of input.points) {
      if (!p.twin || p.twin === p.name || !inSolve.has(p.name) || !inSolve.has(p.twin)) continue;
      const pair: [string, string] = p.name < p.twin ? [p.name, p.twin] : [p.twin, p.name];
      if (!out.some(([a, b]) => a === pair[0] && b === pair[1])) out.push(pair);
    }
    return out;
  };

  let result: { solved: Solved; photos: number[]; inSolve: Set<string>; marks: Map<number, PhotoMark[]>; anchors: string[]; redundancy: number } | null = null;
  let failure: string | null = null;
  for (let round = 0; round < 64; round++) {
    // The points two photos still in play mark; the photos with enough marks of them.
    const live = [...marksIn.keys()].filter((photo) => !unfit.has(photo));
    const count = new Map<string, number>();
    for (const photo of live) for (const mark of marksIn.get(photo)!) if (!refusedPoint.has(mark.point)) count.set(mark.point, (count.get(mark.point) ?? 0) + 1);
    const inSolve = new Set([...count].filter(([, n]) => n >= 2).map(([name]) => name));
    const marks = new Map(live.map((photo) => [photo, marksIn.get(photo)!.filter((mark) => inSolve.has(mark.point))]));
    const short = live.find((photo) => {
      const own = marks.get(photo)!;
      const feet = own.filter((mark) => fixed.get(mark.point)?.y === 0).length;
      return own.length < LANDMARK_MARKS_MIN || feet === 0 || feet === own.length;
    });
    if (short !== undefined) {
      const own = marks.get(short)!;
      const feet = own.filter((mark) => fixed.get(mark.point)?.y === 0).length;
      unfit.set(short, `it marks ${own.length} point${own.length === 1 ? '' : 's'} that another fitted photo marks too (${feet} on the floor); a photo needs ${LANDMARK_MARKS_MIN}, at least one on the floor and one off it`);
      continue;
    }
    if (live.length < 2) {
      failure = live.length ? 'only one photo has enough marked points' : null;
      break;
    }
    // The anchors: what fixes the size, the place across, the depth and the turn of the solve.
    const solving = input.points.filter((p) => inSolve.has(p.name));
    const fx = (value: number, axis: keyof Fixed) => solving.filter((p) => fixed.get(p.name)![axis] === value);
    const twins = twinsOf(inSolve);
    const selfTwins = solving.filter((p) => p.twin === p.name);
    const size = fx(box.height, 'y').length > 0 ? 'top' : fx(0, 'x').length && fx(box.width, 'x').length ? 'left and right' : fx(0, 'z').length && fx(box.depth, 'z').length ? 'front and back' : null;
    if (!size) {
      failure = 'no marked point fixes the size: mark the product\'s highest point (touches "top") where it is a fixed point (for a hoop, its top in the middle, on the mirror plane), or two points on opposite faces';
      break;
    }
    const across = twins.length > 0 || selfTwins.length > 0 || solving.some((p) => fixed.get(p.name)!.x !== undefined);
    const depth = solving.some((p) => fixed.get(p.name)!.z !== undefined);
    // The turn about the vertical: a twin pair, or two points whose x is fixed (side faces or the mirror plane: a hoop's top and
    // front in the middle), or two whose z is fixed.
    const yaw = twins.length > 0 || solving.filter((p) => fixed.get(p.name)!.x !== undefined).length >= 2 || solving.filter((p) => fixed.get(p.name)!.z !== undefined).length >= 2;
    // Rule 19: a frame placed by a guess is not measured. What the marks leave free (across, depth, the turn) refuses the solve.
    const free = [
      ...(across ? [] : ['across (name each point\'s twin, or mark a point on the mirror plane or a side face)']),
      ...(depth ? [] : ['in depth (mark a point where the product reaches its front or its back: touches "front" or "back")']),
      ...(yaw ? [] : ['in its turn (name the twins of points on both sides)']),
    ];
    if (free.length) {
      failure = `nothing marked fixes the frame ${free.join(', or ')}`;
      break;
    }
    const anchors = [`size: ${size}`, `across: ${twins.length || selfTwins.length ? 'twins' : 'faces'}`, 'depth: faces', `turn: ${twins.length ? 'twins' : 'faces'}`];
    const unknowns = 6 * live.length + solving.reduce((sum, p) => sum + 3 - Object.keys(fixed.get(p.name)!).length, 0);
    const observations = 2 * [...marks.values()].reduce((sum, own) => sum + own.length, 0);
    const redundancy = observations - unknowns;
    if (redundancy < LANDMARK_REDUNDANCY_PER_PHOTO * live.length) {
      failure = `the marks leave too little to check the cameras (${observations} numbers for ${unknowns} unknowns; at least ${LANDMARK_REDUNDANCY_PER_PHOTO} more a photo are needed): mark more points, in more photos`;
      break;
    }
    const solved = solveFrom({ box, views: input.views, points: solving, fixed, marks, twins, robustMm: LANDMARK_ROBUST_TOLERANCES * tol });
    if (!solved) {
      failure = 'the cameras could not be started from the marks';
      break;
    }
    // Each camera its slot's; each photo's marks near its camera; each point near its marks.
    const errors = new Map<number, { point: string; mm: number }[]>();
    for (const photo of live) {
      const cam = solved.cams.get(photo)!;
      errors.set(photo, marks.get(photo)!.map((mark) => ({ point: mark.point, mm: errorMmOf(cam, solved.at.get(mark.point)!, imageOf(mark.at, cam.aspect)) })));
    }
    const wrongSlot = live.find((photo) => {
      const cam = solved.cams.get(photo)!;
      return !slotYawOk(cam.slot, cam.yawDeg) || cam.pitchDeg < PITCH_RANGE[0] || cam.pitchDeg > PITCH_RANGE[1] || Math.abs(cam.rollDeg) > ROLL_MAX;
    });
    if (wrongSlot !== undefined) {
      const cam = solved.cams.get(wrongSlot)!;
      unfit.set(wrongSlot, `its marks put the camera at ${Math.round(cam.yawDeg)}° round from the front (pitch ${Math.round(cam.pitchDeg)}°, roll ${Math.round(cam.rollDeg)}°), which is not a ${cam.slot.toLowerCase().replace('_', ' ')} photo: check which point each mark is (left is x = 0 as you face the front)`);
      continue;
    }
    const rmsOf = (list: readonly { mm: number }[]) => Math.sqrt(list.reduce((sum, e) => sum + e.mm * e.mm, 0) / Math.max(1, list.length));
    const rmsMax = landmarkPhotoRmsMaxMm(tol);
    const badPhoto = live
      .filter((photo) => {
        const list = [...errors.get(photo)!].sort((a, b) => a.mm - b.mm);
        return rmsOf(list) > rmsMax && rmsOf(list.slice(0, -1)) > rmsMax;
      })
      .sort((a, b) => rmsOf(errors.get(b)!) - rmsOf(errors.get(a)!))[0];
    if (badPhoto !== undefined) {
      unfit.set(badPhoto, `its marks do not fit one camera with the other photos (${Math.round(rmsOf(errors.get(badPhoto)!))} mm off on average; at most ${Math.round(rmsMax)} mm): check which point each mark is`);
      continue;
    }
    const worstOf = (name: string) => Math.max(...live.flatMap((photo) => errors.get(photo)!.filter((e) => e.point === name).map((e) => e.mm)));
    const badPoint = [...inSolve].filter((name) => worstOf(name) > tol).sort((a, b) => worstOf(b) - worstOf(a))[0];
    if (badPoint !== undefined) {
      const each = live.flatMap((photo) => errors.get(photo)!.filter((e) => e.point === badPoint).map((e) => `photo ${photo}: ${Math.round(e.mm)} mm`));
      refusedPoint.set(badPoint, { code: 'VIEWS_DISAGREE', why: `the photos disagree on point ${badPoint} by up to ${Math.round(worstOf(badPoint))} mm (${each.join(', ')}; at most ${tol} mm): its marks may not be on the same place` });
      continue;
    }
    for (const photo of live) solved.cams.get(photo)!.cornerRmsMm = Math.round(rmsOf(errors.get(photo)!) * 10) / 10;
    result = { solved, photos: live, inSolve, marks, anchors, redundancy };
    break;
  }

  if (failure) lines.push(`the program could not solve the cameras from the marked points: ${failure}`);
  const unfitList = [...unfit].map(([photo, why]) => ({ photo, why }));
  if (unfitList.length) lines.push(`the program could not fit photo${unfitList.length === 1 ? '' : 's'} ${unfitList.map((u) => u.photo).join(', ')}: ${unfitList.map((u) => `photo ${u.photo}: ${u.why}`).join('; ')}`);
  const points: LandmarkPointFit[] = input.points.map((p) => {
    const markedIn = [...marksIn].filter(([photo, marks]) => !unfit.has(photo) && marks.some((mark) => mark.point === p.name)).map(([photo]) => photo);
    const refused = refusedPoint.get(p.name);
    if (refused) return { name: p.name, kind: p.kind, photos: markedIn, at: null, maxErrorMm: null, refused: refused.code, why: refused.why };
    const at = result?.solved.at.get(p.name);
    if (!result || !at) {
      const why = result ? `it is marked in ${markedIn.length} fitted photo${markedIn.length === 1 ? '' : 's'} (${markedIn.join(', ') || 'none'}); every point needs two` : 'no camera was solved';
      return { name: p.name, kind: p.kind, photos: markedIn, at: null, maxErrorMm: null, refused: 'ONE_VIEW', why };
    }
    const errs = result.photos.flatMap((photo) => {
      const mark = result!.marks.get(photo)!.find((each) => each.point === p.name);
      const cam = result!.solved.cams.get(photo)!;
      return mark ? [errorMmOf(cam, at, imageOf(mark.at, cam.aspect))] : [];
    });
    const maxErrorMm = Math.round(Math.max(...errs) * 10) / 10;
    if (at.x < -tol || at.x > box.width + tol || at.y < -tol || at.y > box.height + tol || at.z < -tol || at.z > box.depth + tol) {
      return { name: p.name, kind: p.kind, photos: markedIn, at: null, maxErrorMm, refused: 'OUTSIDE_BOX', why: `point ${p.name} falls at (${Math.round(at.x)}, ${Math.round(at.y)}, ${Math.round(at.z)}) mm, more than ${tol} mm outside the measured box` };
    }
    return { name: p.name, kind: p.kind, photos: markedIn, at, maxErrorMm, refused: null, why: '' };
  });
  if (result) {
    // Twins that are not mirror images, and a size the floor's points exceed: told, the solve stands.
    for (const [a, b] of twinsOf(result.inSolve)) {
      const [pa, pb] = [result.solved.at.get(a)!, result.solved.at.get(b)!];
      const off = Math.max(Math.abs(pa.x + pb.x - box.width), Math.abs(pa.y - pb.y), Math.abs(pa.z - pb.z));
      if (off > tol) lines.push(`points ${a} and ${b} are named twins, but the photos put them ${Math.round(off)} mm from mirror images of each other: check that they are twins and marked on the same place`);
    }
  }
  return {
    cameras: result ? result.photos.map((photo) => result!.solved.cams.get(photo)!) : [],
    unfit: unfitList, points, lines,
    redundancy: result ? result.redundancy : null,
    anchors: result ? result.anchors : [],
  };
}
