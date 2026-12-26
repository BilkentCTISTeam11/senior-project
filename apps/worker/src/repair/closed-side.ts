/**
 * OC-07 07e: the closed-side flag. Apple's reconstruction can close a side the camera never saw with a made-up surface; the
 * mesh then has no opening and scan repair v2, which starts from one, does nothing. This module says when a side is suspected
 * of being such a surface. It never repairs anything: the record goes to the admin, the judge and (as advice) the vendor.
 *
 * Two bases (docs/tasks/capture/OC-07-scan-repair-v2.md "07e"):
 *  - the phone's own fact (strong): `captureFacts.userCompletedScanPass === false`;
 *  - the file alone (for apps without the facts): a closed mesh with a side that is off the floor at a corner while its
 *    opposite side stands, AND much coarser, AND much plainer than its opposite. All four must agree on one side.
 *
 * CALIBRATION WARNING: every threshold below comes from ONE real scan (the owner's hallway chair, 2026-11-15, OC-07-eval.md
 * "Case 2026-11-15"). Measured by this module: unseen back vs front 5.08x the triangle density and 0.59x the texture
 * contrast; the SEEN left vs right 3.50x and 0.58x; rear corners 18 cm and 1.5 cm off the floor, front corners on it. So on
 * this scan contrast does not tell a seen side from an unseen one; the density ratio (5.08 vs 3.50, threshold 4) and the
 * corners do, and contrast only keeps a textured, detailed side from being flagged. All four signals must agree on one side
 * (under-flagging). Measure on more real scans (the recon-1 scans, complete scans) before trusting it (OC-00 rule 18).
 */
import { Primitive, type Document, type Texture } from '@gltf-transform/core';
import sharp from 'sharp';
import { VIEW_DIRECTIONS } from './contracts.js';

/** Welding distance for the closedness test, as analyse.py's EPS. */
export const CLOSED_SIDE_WELD_M = 1e-5;
/** At most this many welded boundary edges count as closed. Zero: one open edge is not "closed by the reconstruction". */
export const CLOSED_SIDE_MAX_BOUNDARY_EDGES = 0;
/** A corner stands on the floor when its lowest point is at most max(1 cm, 1 % of the height) above the model's lowest. */
export const CLOSED_SIDE_TOUCH_M = 0.01;
export const CLOSED_SIDE_TOUCH_SHARE = 0.01;
/** A corner is off the floor when its lowest point is at least 10 % of the height up (chair: 18 % at the rear right). */
export const CLOSED_SIDE_LIFT_SHARE = 0.10;
/** The opposite side has at least this many times the side's triangles per m² (chair: 5.08 at the back; 3.50 on a seen side). */
export const CLOSED_SIDE_DENSITY_RATIO = 4.0;
/**
 * The side's texture contrast is at most this share of its opposite's (chair: 0.59 at the back, but also 0.58 on the seen left
 * side: this signal does not separate them on its own; it only rules out a side as detailed as its opposite).
 */
export const CLOSED_SIDE_CONTRAST_RATIO = 0.70;
/** Both sides of a pair must carry at least this share of the horizontal-facing area, or the pair is not compared. */
export const CLOSED_SIDE_MIN_AREA_SHARE = 0.05;
/** The contrast probe: pixels this far away in each direction (as the eval measured it). */
export const CLOSED_SIDE_CONTRAST_PX = 3;
/** Bigger inputs are not measured (no file signal; the phone's fact still decides). */
export const CLOSED_SIDE_MAX_TRIANGLES = 600_000;
export const CLOSED_SIDE_MAX_TEXTURE_PX = 4096 * 4096;

export const CLOSED_SIDE_CODE = 'CLOSED_SIDE_SUSPECTED';
export type Side = 'front' | 'back' | 'left' | 'right';
export type Corner = 'front-left' | 'front-right' | 'back-left' | 'back-right';
const SIDES: readonly Side[] = ['front', 'back', 'left', 'right'];
/**
 * A side is named after the review render whose camera looks at it (`VIEW_DIRECTIONS`, the one table `render.py`'s cameras
 * follow): the face whose outward normal is glTF -Z is the one the render called "front" shows, so it is "front" here too,
 * whatever the product's own front is. The admin's line and the judge's "the side that faces the render called X" then point
 * at the render that shows it. (Before 2026-11-16 this module called +Z "front", the inverse of the renders; the eval's own
 * probe renders of OC-07-eval.md "Case 2026-11-15" use +Z = front and are not the review renders.)
 */
function sideFacing(axis: 0 | 2, sign: 1 | -1): Side {
  const side = SIDES.find((view) => VIEW_DIRECTIONS[view][axis] === sign && VIEW_DIRECTIONS[view].every((value, i) => i === axis || value === 0));
  if (!side) throw new Error(`closed-side: no review render looks along axis ${axis} sign ${sign}`);
  return side;
}
/** The sides facing +Z, -Z, +X and -X of the footprint frame. Front and back lie on Z and left and right on X (pinned in the tests). */
export const SIDE_OF = { posZ: sideFacing(2, 1), negZ: sideFacing(2, -1), posX: sideFacing(0, 1), negX: sideFacing(0, -1) } as const;
const cornerOf = (u: number, w: number, uc: number, wc: number) => `${w > wc ? SIDE_OF.posZ : SIDE_OF.negZ}-${u > uc ? SIDE_OF.posX : SIDE_OF.negX}` as Corner;
const OPPOSITE: Readonly<Record<Side, Side>> = { front: 'back', back: 'front', left: 'right', right: 'left' };
const CORNERS_OF: Readonly<Record<Side, readonly [Corner, Corner]>> = {
  front: ['front-left', 'front-right'], back: ['back-left', 'back-right'], left: ['front-left', 'back-left'], right: ['front-right', 'back-right'],
};

export interface SideMeasure {
  /** m² of triangles facing this way (in the footprint frame). */
  area: number;
  triangles: number;
  trianglesPerM2: number | null;
  /** Area-weighted mean absolute luminance difference to the pixels 3 px away, at each triangle's UV centroid; null untextured. */
  contrast: number | null;
}
export interface FileSignals {
  closed: boolean;
  boundaryEdgeCount: number;
  /** Radians about +Y from the file's axes to the footprint frame (|yaw| <= 45°). */
  yaw: number;
  height: number;
  /** Lowest point of each footprint quarter above the model's lowest point, in metres. */
  corners: Record<Corner, number>;
  sides: Record<Side, SideMeasure>;
}

type Vec3 = [number, number, number];
interface Triangle { a: Vec3; b: Vec3; c: Vec3; ids: [number, number, number]; uv: [number, number] | null; texture: Texture | null }

/** Every triangle of the default scene in world space, with welded vertex ids and its base-colour UV centroid. */
function triangles(doc: Document): Triangle[] | null {
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  if (!scene) return null;
  const weld = new Map<string, number>();
  const out: Triangle[] = [];
  let tooMany = false;
  let points = 0;
  scene.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh || tooMany) return;
    const m = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const mode = prim.getMode();
      if (mode !== Primitive.Mode.TRIANGLES) continue;
      const position = prim.getAttribute('POSITION');
      if (!position) continue;
      const material = prim.getMaterial();
      const texture = material?.getBaseColorTexture() ?? null;
      const uvSet = material?.getBaseColorTextureInfo()?.getTexCoord() ?? 0;
      const uvs = texture ? prim.getAttribute(`TEXCOORD_${uvSet}`) : null;
      const indices = prim.getIndices();
      const count = indices?.getCount() ?? position.getCount();
      points += position.getCount();
      if (out.length + count / 3 > CLOSED_SIDE_MAX_TRIANGLES || points > 3 * CLOSED_SIDE_MAX_TRIANGLES) { tooMany = true; return; }
      const raw = [0, 0, 0];
      const uvRaw = [0, 0];
      const world: Vec3[] = [];
      const welded: number[] = [];
      for (let i = 0; i < position.getCount(); i++) {
        position.getElement(i, raw);
        const [x, y, z] = raw as Vec3;
        const p: Vec3 = [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
        world.push(p);
        const key = p.map((value) => Math.round(value / CLOSED_SIDE_WELD_M)).join(',');
        let id = weld.get(key);
        if (id === undefined) { id = weld.size; weld.set(key, id); }
        welded.push(id);
      }
      for (let t = 0; t + 2 < count; t += 3) {
        const v = [0, 1, 2].map((k) => (indices ? indices.getScalar(t + k) : t + k)) as [number, number, number];
        let uv: [number, number] | null = null;
        if (uvs) {
          let u = 0, w = 0;
          for (const index of v) { uvs.getElement(index, uvRaw); u += uvRaw[0]!; w += uvRaw[1]!; }
          uv = [u / 3, w / 3];
        }
        out.push({ a: world[v[0]]!, b: world[v[1]]!, c: world[v[2]]!, ids: [welded[v[0]]!, welded[v[1]]!, welded[v[2]]!], uv, texture: uv ? texture : null });
      }
    }
  });
  return tooMany ? null : out;
}

/** Welded edges used by exactly one non-degenerate triangle. */
function boundaryEdges(list: readonly Triangle[]): number {
  const edges = new Map<number, number>();
  for (const { ids: [a, b, c] } of list) {
    if (a === b || b === c || a === c) continue;
    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
      const key = Math.min(p, q) * 2 ** 26 + Math.max(p, q);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let boundary = 0;
  for (const uses of edges.values()) if (uses === 1) boundary++;
  return boundary;
}

/** Monotone-chain convex hull of x/z points. */
function hull(points: [number, number][]): [number, number][] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (sorted.length <= 2) return sorted;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]) => {
    const h: [number, number][] = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, p) <= 0) h.pop();
      h.push(p);
    }
    return h;
  };
  const lower = half(sorted);
  const upper = half([...sorted].reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The turn (|yaw| <= 45°) whose axes are the edges of the footprint's smallest enclosing rectangle. */
function footprintYaw(points: [number, number][]): number {
  const h = hull(points);
  let best: { area: number; yaw: number } | null = null;
  for (let i = 0; i < h.length; i++) {
    const p = h[i]!, q = h[(i + 1) % h.length]!;
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (length <= 1e-9) continue;
    const angle = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const c = Math.cos(angle), s = Math.sin(angle);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, z] of h) {
      const along = x * c + z * s, across = -x * s + z * c;
      a0 = Math.min(a0, along); a1 = Math.max(a1, along); b0 = Math.min(b0, across); b1 = Math.max(b1, across);
    }
    // The same rectangle every quarter turn: the smallest turn from the file's axes.
    let yaw = ((angle % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (yaw > Math.PI / 4) yaw -= Math.PI / 2;
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best.area - 1e-12 || (Math.abs(area - best.area) <= 1e-12 && Math.abs(yaw) < Math.abs(best.yaw))) best = { area, yaw };
  }
  return best?.yaw ?? 0;
}

interface Pixels { data: Buffer; width: number; height: number; channels: number }
async function decode(texture: Texture): Promise<Pixels | null> {
  const image = texture.getImage();
  const mime = texture.getMimeType();
  if (!image || !['image/png', 'image/jpeg', 'image/webp'].includes(mime)) return null;
  const input = Buffer.from(image);
  // The size limit is read from the header before anything is decoded: a too-large texture has no contrast (null), and the
  // other signals are still measured. `limitInputPixels` is the guard should the header understate the image.
  const meta = await sharp(input).metadata();
  if (!meta.width || !meta.height || meta.width * meta.height > CLOSED_SIDE_MAX_TEXTURE_PX) return null;
  const { data, info } = await sharp(input, { limitInputPixels: CLOSED_SIDE_MAX_TEXTURE_PX }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width * info.height > CLOSED_SIDE_MAX_TEXTURE_PX) return null;
  return { data, width: info.width, height: info.height, channels: info.channels };
}
function luminance(px: Pixels, row: number, col: number): number {
  const r = Math.min(px.height - 1, Math.max(0, row)), c = Math.min(px.width - 1, Math.max(0, col));
  const i = (r * px.width + c) * px.channels;
  return (0.2126 * px.data[i]! + 0.7152 * px.data[i + 1]! + 0.0722 * px.data[i + 2]!) / 255;
}
/** Mean absolute luminance difference to the four pixels CLOSED_SIDE_CONTRAST_PX away (UVs clamped, as the eval did). */
function localContrast(px: Pixels, [u, v]: [number, number]): number {
  const row = Math.min(px.height - 1, Math.max(0, Math.floor(v * px.height)));
  const col = Math.min(px.width - 1, Math.max(0, Math.floor(u * px.width)));
  const d = CLOSED_SIDE_CONTRAST_PX;
  const centre = luminance(px, row, col);
  return (Math.abs(luminance(px, row + d, col) - centre) + Math.abs(luminance(px, row - d, col) - centre)
    + Math.abs(luminance(px, row, col + d) - centre) + Math.abs(luminance(px, row, col - d) - centre)) / 4;
}

/**
 * The file's measurements, on the normalised model (Y up, on the floor). Null when there is nothing to measure or the input is
 * larger than the limits. Throws only on an unreadable texture; the caller treats any throw as "no file signal".
 */
export async function measureClosedSide(doc: Document): Promise<FileSignals | null> {
  const list = triangles(doc);
  if (!list || list.length === 0) return null;
  const all: Vec3[] = list.flatMap((t) => [t.a, t.b, t.c]);
  const yaw = footprintYaw(all.map((p) => [p[0], p[2]]));
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  // The footprint frame: u along the rotated X, w along the rotated Z (sides named by `SIDE_OF`).
  const frame = (p: Vec3): [number, number] => [p[0] * cy + p[2] * sy, -p[0] * sy + p[2] * cy];
  let u0 = Infinity, u1 = -Infinity, w0 = Infinity, w1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of all) {
    const [u, w] = frame(p);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); w0 = Math.min(w0, w); w1 = Math.max(w1, w);
    y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
  }
  const height = y1 - y0;
  const uc = (u0 + u1) / 2, wc = (w0 + w1) / 2;
  const corners: Record<Corner, number> = { 'front-left': height, 'front-right': height, 'back-left': height, 'back-right': height };
  for (const p of all) {
    const [u, w] = frame(p);
    const corner = cornerOf(u, w, uc, wc);
    corners[corner] = Math.min(corners[corner], p[1] - y0);
  }
  const textures = new Map<Texture, Pixels | null>();
  const sums = Object.fromEntries(SIDES.map((side) => [side, { area: 0, triangles: 0, contrastArea: 0, contrast: 0 }])) as Record<Side, { area: number; triangles: number; contrastArea: number; contrast: number }>;
  for (const t of list) {
    const e1: Vec3 = [t.b[0] - t.a[0], t.b[1] - t.a[1], t.b[2] - t.a[2]];
    const e2: Vec3 = [t.c[0] - t.a[0], t.c[1] - t.a[1], t.c[2] - t.a[2]];
    const n: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const length = Math.hypot(...n);
    if (length <= 1e-14) continue;
    const area = length / 2;
    const [nu, nw] = frame(n);
    const ny = n[1];
    if (Math.abs(ny) >= Math.abs(nu) && Math.abs(ny) >= Math.abs(nw)) continue; // top and bottom are not compared
    const side: Side = Math.abs(nw) >= Math.abs(nu) ? (nw > 0 ? SIDE_OF.posZ : SIDE_OF.negZ) : (nu > 0 ? SIDE_OF.posX : SIDE_OF.negX);
    const sum = sums[side];
    sum.area += area; sum.triangles += 1;
    if (t.texture && t.uv) {
      if (!textures.has(t.texture)) textures.set(t.texture, await decode(t.texture));
      const px = textures.get(t.texture);
      if (px) { sum.contrast += area * localContrast(px, t.uv); sum.contrastArea += area; }
    }
  }
  const sides = Object.fromEntries(SIDES.map((side) => {
    const s = sums[side];
    return [side, { area: s.area, triangles: s.triangles, trianglesPerM2: s.area > 0 ? s.triangles / s.area : null,
      contrast: s.contrastArea > 0 ? s.contrast / s.contrastArea : null }];
  })) as Record<Side, SideMeasure>;
  const boundary = boundaryEdges(list);
  return { closed: boundary <= CLOSED_SIDE_MAX_BOUNDARY_EDGES, boundaryEdgeCount: boundary, yaw, height, corners, sides };
}

/** The one side the file alone suspects, or null. Two sides at once is not a pattern this rule knows: null (under-flag). */
export function fileSuspectedSide(signals: FileSignals): Side | null {
  if (!signals.closed || !(signals.height > 0)) return null;
  const touch = Math.max(CLOSED_SIDE_TOUCH_M, CLOSED_SIDE_TOUCH_SHARE * signals.height);
  const lift = CLOSED_SIDE_LIFT_SHARE * signals.height;
  const horizontal = SIDES.reduce((sum, side) => sum + signals.sides[side].area, 0);
  const found = SIDES.filter((side) => {
    const opposite = OPPOSITE[side];
    const a = signals.sides[side], b = signals.sides[opposite];
    if (a.area < CLOSED_SIDE_MIN_AREA_SHARE * horizontal || b.area < CLOSED_SIDE_MIN_AREA_SHARE * horizontal) return false;
    const offFloor = CORNERS_OF[side].some((corner) => signals.corners[corner] >= lift);
    const oppositeStands = CORNERS_OF[opposite].every((corner) => signals.corners[corner] <= touch);
    const coarse = a.trianglesPerM2 !== null && b.trianglesPerM2 !== null && b.trianglesPerM2 >= CLOSED_SIDE_DENSITY_RATIO * a.trianglesPerM2;
    const plain = a.contrast !== null && b.contrast !== null && b.contrast > 0 && a.contrast <= CLOSED_SIDE_CONTRAST_RATIO * b.contrast;
    return offFloor && oppositeStands && coarse && plain;
  });
  return found.length === 1 ? found[0]! : null;
}

export type PhoneFact = 'NO_SCAN_PASS' | 'SCAN_PASS' | 'UNKNOWN';
/**
 * The phone's fact from `assets_3d.capture_facts` (validated by the API; read defensively here). Absent is UNKNOWN.
 * Versions 1 and 2 carry the same `userCompletedScanPass`; version 2 (OC-11 poses spike, 474dd073) only adds the frame poses.
 */
export function phoneFact(captureFacts: unknown): PhoneFact {
  if (captureFacts === null || typeof captureFacts !== 'object' || Array.isArray(captureFacts)) return 'UNKNOWN';
  const facts = captureFacts as Record<string, unknown>;
  if ((facts.schemaVersion !== 1 && facts.schemaVersion !== 2) || typeof facts.userCompletedScanPass !== 'boolean') return 'UNKNOWN';
  return facts.userCompletedScanPass ? 'SCAN_PASS' : 'NO_SCAN_PASS';
}

export interface ClosedSideRecord {
  schemaVersion: 1;
  code: typeof CLOSED_SIDE_CODE | null;
  basis: ('PHONE_NO_SCAN_PASS' | 'FILE_SIGNALS')[];
  side: Side | null;
  phone: PhoneFact;
  file: FileSignals | null;
}

const rounded = (value: number) => Number(value.toPrecision(6));
function storable(signals: FileSignals): FileSignals {
  return {
    ...signals, yaw: rounded(signals.yaw), height: rounded(signals.height),
    corners: Object.fromEntries(Object.entries(signals.corners).map(([k, v]) => [k, rounded(v)])) as Record<Corner, number>,
    sides: Object.fromEntries(Object.entries(signals.sides).map(([k, s]) => [k, { area: rounded(s.area), triangles: s.triangles,
      trianglesPerM2: s.trianglesPerM2 === null ? null : rounded(s.trianglesPerM2), contrast: s.contrast === null ? null : rounded(s.contrast) }])) as Record<Side, SideMeasure>,
  };
}

/** The record `repair_metadata.closedSide` holds: the phone's fact is the strong basis, the file's the stop-gap. */
export function closedSideRecord(signals: FileSignals | null, captureFacts: unknown): ClosedSideRecord {
  const phone = phoneFact(captureFacts);
  const side = signals ? fileSuspectedSide(signals) : null;
  const basis: ClosedSideRecord['basis'] = [...(phone === 'NO_SCAN_PASS' ? ['PHONE_NO_SCAN_PASS' as const] : []), ...(side ? ['FILE_SIGNALS' as const] : [])];
  return { schemaVersion: 1, code: basis.length ? CLOSED_SIDE_CODE : null, basis, side, phone, file: signals ? storable(signals) : null };
}
