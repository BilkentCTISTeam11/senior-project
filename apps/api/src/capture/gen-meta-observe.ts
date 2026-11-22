/**
 * RS-01: data-quality rules for GEN photo metadata, in OBSERVATION mode only. The manifest PUT runs them after its writes and logs
 * counts (no ids, no values); nothing is ever rejected or changed because of them. The rules are the research report's DQ-01...DQ-10
 * (s04b section 5) plus DQ-03b (intrinsics are in the stored JPEG's pixels) and DQ-07 (the box re-projected through the metadata's own
 * pose and intrinsics lands on `objectRectInCrop`: the server-side check of the crop/resize intrinsics, hypothesis H3).
 * Conventions (RoomCropGen.swift): matrices are 16 numbers, column-major; the camera is the "upright camera" (x right, y up, looking
 * along -z): u = cx + fx * x / -z, v = cy - fy * y / -z; the box is centred on `boxToWorld` with extents +-boxSize / 2.
 */
export const GEN_DQ_RULES = [
  'DQ01_missing',
  'DQ02_matrix',
  'DQ03_intrinsics',
  'DQ03b_intrinsics_size',
  'DQ04_object_rect',
  'DQ05_quadrant_repeat',
  'DQ06_azimuth_quadrant',
  'DQ07_reprojection',
  'DQ07_behind_camera',
  'DQ09_unknown_keys',
  'DQ10_over_device_cap',
] as const;
export type GenDqRule = (typeof GEN_DQ_RULES)[number];

/** Keys RoomGenView.json writes (RoomCropGen.swift); anything else is schema drift (DQ-09). */
export const GEN_META_KEYS: ReadonlySet<string> = new Set([
  'kind', 'quadrant', 'azimuthDeg', 'matrixOrder', 'cameraToWorld', 'boxToWorld', 'boxSize', 'intrinsics', 'objectRectInCrop', 'lightEstimate',
  'frameTime', 'sharpness', 'visibility', 'score', 'cameraDistance', 'fitApplied',
]);
export const GEN_LONG_SIDE = 1536;
/** The phone's own JPEG cap (RoomGenLimits.maxBytes); the API accepts up to GEN_MAX_BYTES. */
export const GEN_DEVICE_MAX_BYTES = 1_000_000;
/**
 * Provisional (calibrate on the pilot): below this IoU the re-projected box and objectRectInCrop disagree. Both come from the same pose
 * on the phone, so consistent metadata re-projects at >= 0.98 (rounding only); a missing crop offset or resize scale drops it to
 * 0.36-0.77 in the unit tests. Neither bug is visible when the region starts at the frame corner and is not resized.
 */
export const DQ07_MIN_IOU = 0.9;

export interface StoredCrop {
  width: number;
  height: number;
  bytes: number;
}

export interface GenMetaCheck {
  rules: GenDqRule[];
  /** DQ-07 IoU when it could be computed. */
  iou: number | null;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nums = (v: unknown, n: number): number[] | null => (Array.isArray(v) && v.length === n && v.every(isNum) ? (v as number[]) : null);

/** Column-major 4x4: element (row r, column c) is m[c * 4 + r]. */
const at = (m: readonly number[], r: number, c: number) => m[c * 4 + r]!;

function rigidOk(m: readonly number[]): boolean {
  if (Math.abs(at(m, 3, 0)) > 1e-4 || Math.abs(at(m, 3, 1)) > 1e-4 || Math.abs(at(m, 3, 2)) > 1e-4 || Math.abs(at(m, 3, 3) - 1) > 1e-4) return false;
  // Columns 0..2 orthonormal (the values are rounded to 5 decimals on the phone).
  for (let a = 0; a < 3; a++) {
    for (let b = a; b < 3; b++) {
      const dot = at(m, 0, a) * at(m, 0, b) + at(m, 1, a) * at(m, 1, b) + at(m, 2, a) * at(m, 2, b);
      if (Math.abs(dot - (a === b ? 1 : 0)) > 1e-3) return false;
    }
  }
  return true;
}

/** Inverse of a rigid column-major 4x4 (rotation transpose, -R^T t). */
function invertRigid(m: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[c * 4 + r] = at(m, c, r);
  for (let r = 0; r < 3; r++) out[12 + r] = -(at(m, 0, r) * at(m, 0, 3) + at(m, 1, r) * at(m, 1, 3) + at(m, 2, r) * at(m, 2, 3));
  out[15] = 1;
  return out;
}

const apply = (m: readonly number[], p: readonly [number, number, number]): [number, number, number] => [
  at(m, 0, 0) * p[0] + at(m, 0, 1) * p[1] + at(m, 0, 2) * p[2] + at(m, 0, 3),
  at(m, 1, 0) * p[0] + at(m, 1, 1) * p[1] + at(m, 1, 2) * p[2] + at(m, 1, 3),
  at(m, 2, 0) * p[0] + at(m, 2, 1) * p[1] + at(m, 2, 2) * p[2] + at(m, 2, 3),
];

export interface Intrinsics { fx: number; fy: number; cx: number; cy: number; width: number; height: number }

/**
 * The box's 8 corners projected through the metadata's camera, as a normalised [x, y, w, h] rectangle clipped to the crop
 * (objectRectInCrop is the clipped box rectangle). null when a corner is behind the camera or nothing is inside the crop.
 */
export function projectBoxRect(cameraToWorld: readonly number[], boxToWorld: readonly number[], boxSize: readonly number[], k: Intrinsics): [number, number, number, number] | null {
  const toCamera = invertRigid(cameraToWorld);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const world = apply(boxToWorld, [(sx * boxSize[0]!) / 2, (sy * boxSize[1]!) / 2, (sz * boxSize[2]!) / 2]);
    const p = apply(toCamera, world);
    if (!(p[2] < -1e-6)) return null;
    const u = k.cx + (k.fx * p[0]) / -p[2];
    const v = k.cy - (k.fy * p[1]) / -p[2];
    u0 = Math.min(u0, u); v0 = Math.min(v0, v); u1 = Math.max(u1, u); v1 = Math.max(v1, v);
  }
  const x0 = Math.max(0, u0 / k.width), y0 = Math.max(0, v0 / k.height), x1 = Math.min(1, u1 / k.width), y1 = Math.min(1, v1 / k.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return [x0, y0, x1 - x0, y1 - y0];
}

export function rectIou(a: readonly number[], b: readonly number[]): number {
  const ix = Math.max(0, Math.min(a[0]! + a[2]!, b[0]! + b[2]!) - Math.max(a[0]!, b[0]!));
  const iy = Math.max(0, Math.min(a[1]! + a[3]!, b[1]! + b[3]!) - Math.max(a[1]!, b[1]!));
  const inter = ix * iy;
  const union = a[2]! * a[3]! + b[2]! * b[3]! - inter;
  return union > 0 ? inter / union : 0;
}

/** The phone rounds azimuthDeg to 0.1 deg after choosing the quadrant: allow that rounding at the quadrant edges (89.96 -> 90.0, 359.96 -> 360). */
function azimuthInQuadrant(azimuth: number, quadrant: number): boolean {
  const a = ((azimuth % 360) + 360) % 360;
  return [a, a - 0.05, a + 0.05].some((x) => Math.floor((((x % 360) + 360) % 360) / 90) === quadrant);
}

/** Per-crop rules (DQ-05 needs the object's other crops: see `observeGenManifest`). Never throws. */
export function checkGenMeta(meta: unknown, stored?: StoredCrop): GenMetaCheck {
  const rules = new Set<GenDqRule>();
  let iou: number | null = null;
  const m = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>;
  const k = (m.intrinsics && typeof m.intrinsics === 'object' ? m.intrinsics : {}) as Record<string, unknown>;
  const c2w = nums(m.cameraToWorld, 16), b2w = nums(m.boxToWorld, 16), size = nums(m.boxSize, 3), rect = nums(m.objectRectInCrop, 4);
  const intrinsics = ['fx', 'fy', 'cx', 'cy', 'width', 'height'].every((key) => isNum(k[key])) ? (k as unknown as Intrinsics) : null;
  if (!c2w || !b2w || !size || !rect || !intrinsics || !isNum(m.quadrant) || !isNum(m.azimuthDeg)) rules.add('DQ01_missing');
  if (m.matrixOrder !== 'column-major' || (c2w && !rigidOk(c2w)) || (b2w && !rigidOk(b2w))) rules.add('DQ02_matrix');
  if (intrinsics) {
    const { fx, fy, width, height } = intrinsics;
    // The principal point may lie outside the crop (cx = (cx_full - region.x) * sx for an off-centre object): no cx/cy bounds.
    if (!(fx > 0 && fy > 0 && width > 0 && height > 0 && Math.max(width, height) <= GEN_LONG_SIDE)) rules.add('DQ03_intrinsics');
    if (stored && (stored.width !== width || stored.height !== height)) rules.add('DQ03b_intrinsics_size');
  }
  if (size && !size.every((v) => v > 0)) rules.add('DQ03_intrinsics');
  if (rect && !(rect[0]! >= -1e-4 && rect[1]! >= -1e-4 && rect[2]! > 0 && rect[3]! > 0 && rect[0]! + rect[2]! <= 1 + 1e-4 && rect[1]! + rect[3]! <= 1 + 1e-4)) rules.add('DQ04_object_rect');
  if (isNum(m.azimuthDeg) && isNum(m.quadrant) && !azimuthInQuadrant(m.azimuthDeg, m.quadrant)) rules.add('DQ06_azimuth_quadrant');
  if (c2w && b2w && size && rect && intrinsics && !rules.has('DQ02_matrix') && !rules.has('DQ03_intrinsics')) {
    const projected = projectBoxRect(c2w, b2w, size, intrinsics);
    if (!projected) rules.add('DQ07_behind_camera');
    else {
      iou = rectIou(projected, rect);
      if (iou < DQ07_MIN_IOU) rules.add('DQ07_reprojection');
    }
  }
  if (Object.keys(m).some((key) => !GEN_META_KEYS.has(key))) rules.add('DQ09_unknown_keys');
  if (stored && stored.bytes > GEN_DEVICE_MAX_BYTES) rules.add('DQ10_over_device_cap');
  return { rules: GEN_DQ_RULES.filter((r) => rules.has(r)), iou };
}

export interface GenObservation {
  /** GEN entries with a stored row (the ones setManifest updates). */
  crops: number;
  /** GEN entries of the manifest without a stored row (skipped by setManifest, not checked); only counted when `stored` is given. */
  unstored: number;
  clean: number;
  rules: Partial<Record<GenDqRule, number>>;
  /** DQ-07 IoU distribution (null when no crop could be projected). */
  iouMin: number | null;
  iouP50: number | null;
}

/**
 * Observation over one manifest: counts per rule. `stored` maps `${objectRef}/${index}` (lower-case ref) to the stored JPEG's size; when it
 * is given, entries without a stored row are counted as `unstored` and not checked (setManifest skips them too).
 * DQ-05: a quadrant used by two GEN views of one object (a borrowed runner-up shows up like this; legitimate, but counted).
 */
export function observeGenManifest(
  objects: ReadonlyArray<{ objectRef: string; crops: ReadonlyArray<{ kind?: string; index: number; meta: unknown }> }>,
  stored?: ReadonlyMap<string, StoredCrop>,
): GenObservation {
  const counts: Partial<Record<GenDqRule, number>> = {};
  const ious: number[] = [];
  let crops = 0;
  let clean = 0;
  let unstored = 0;
  for (const o of objects) {
    const quadrants = new Map<number, number>();
    const perCrop: GenDqRule[][] = [];
    const gens = o.crops.filter((c) => c.kind === 'GEN');
    for (const c of gens) {
      const row = stored?.get(`${o.objectRef.toLowerCase()}/${c.index}`);
      if (stored && !row) { unstored++; continue; }
      const r = checkGenMeta(c.meta, row);
      if (r.iou !== null) ious.push(r.iou);
      perCrop.push(r.rules);
      const q = (c.meta as { quadrant?: unknown } | null)?.quadrant;
      if (isNum(q)) quadrants.set(q, (quadrants.get(q) ?? 0) + 1);
    }
    const repeated = [...quadrants.values()].some((n) => n > 1);
    perCrop.forEach((rules) => {
      const all = repeated ? [...rules, 'DQ05_quadrant_repeat' as const] : rules;
      crops++;
      if (!all.length) clean++;
      for (const rule of all) counts[rule] = (counts[rule] ?? 0) + 1;
    });
  }
  ious.sort((a, b) => a - b);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return { crops, unstored, clean, rules: counts, iouMin: ious.length ? r3(ious[0]!) : null, iouP50: ious.length ? r3(ious[Math.floor((ious.length - 1) / 2)]!) : null };
}
