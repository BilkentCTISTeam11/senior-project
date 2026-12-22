/**
 * OC-30 step 4 (`sc-5a`, V1 "hidden part"): which parts of a build can be seen from outside, read on the build's GLB with no
 * photo, no camera and no Blender. The build is drawn from 14 directions (the 6 axis views and the 8 corner diagonals) with an
 * orthographic part-id and depth buffer; transparent parts (glass) are drawn in a second pass that does not write depth, so a
 * part seen only through glass counts as seen. A part with no pixel in any view is hidden.
 *
 * For a hidden part the reading also says what hides it and how deep: per view, on the pixels the part itself covers, the
 * depth of its own nearest surface under the surface seen there, and which part is seen there. A part lying just under one
 * other part's face (the M09 display 0.5 mm inside the body's front) differs from a part legitimately inside the build (a hub
 * inside a shade, a core behind reeds, a drawer box behind its front) by that depth and by lying inside that part's solid.
 *
 * Axes are the script's (mm, X width, Y depth with the front at −y, Z up). Pure: no I/O.
 */
import type { PartMesh } from './agent-thickness';

/** The 14 view directions (towards the viewer, from the build): 6 axes, then the 8 diagonals. */
export const VISIBILITY_VIEWS: readonly { name: string; d: readonly [number, number, number] }[] = [
  { name: 'front', d: [0, -1, 0] }, { name: 'back', d: [0, 1, 0] }, { name: 'left', d: [-1, 0, 0] }, { name: 'right', d: [1, 0, 0] },
  { name: 'top', d: [0, 0, 1] }, { name: 'bottom', d: [0, 0, -1] },
  ...[-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => ({ name: `${y < 0 ? 'front' : 'back'}-${x < 0 ? 'left' : 'right'}-${z > 0 ? 'top' : 'bottom'}`, d: [x / Math.sqrt(3), y / Math.sqrt(3), z / Math.sqrt(3)] as const })))),
];
/** The raster's longer side, px (about 2.5 mm a pixel on a 600 mm build, 9 mm on a 2.2 m bed). */
export const VISIBILITY_RASTER_PX = 256;
/** Two surfaces this close in depth (mm) are one: a face flush with another's counts as seen. */
export const VISIBILITY_TIE_MM = 0.1;
/** The most pixel tests one reading may make over all views (a build of many long slivers is not read). */
export const VISIBILITY_MAX_PIXEL_TESTS = 40_000_000;
/** The most wall-clock time one reading may take on the API's thread, ms: past it, not read (batch 1's slowest: about 700 ms). */
export const VISIBILITY_BUDGET_MS = 1_500;
/** A hidden part's view counts for `under` only when the part covers at least this many of its pixels. */
export const VISIBILITY_UNDER_MIN_PX = 8;

/** One part's reading. */
export interface PartSight {
  part: string;
  /** Pixels where the part is the surface seen (or seen through glass), summed over the views, and in the view where it shows most. */
  visiblePx: number;
  bestView: string | null;
  bestViewPx: number;
  /** The pixels the part covers in the view where it covers most (seen or not): too few, and nothing is said about it. */
  coverPx: number;
  /**
   * For a hidden part: the view where it lies nearest under the surface seen, the share of its pixels there within
   * `skinMm` under it, the median depth under it (mm, 0.1), and the part seen over most of them.
   */
  under?: { view: string; share: number; medianMm: number; over: string | null };
  /** For a hidden part: the part seen over most of its pixels, in the view where it covers most. */
  hiddenBy?: string | null;
}

export interface VisibilityReading {
  parts: PartSight[];
  /** mm a pixel. */
  pixelMm: number;
}

type Vec3 = readonly [number, number, number];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): [number, number, number] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): [number, number, number] => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };

/** The image axes of a view: right and up, perpendicular to the direction (up is +z, or +y for the top and bottom views). */
function axesOfView(d: Vec3): { r: [number, number, number]; u: [number, number, number] } {
  const up: Vec3 = Math.abs(d[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
  const r = unit(cross(up, d));
  const u = unit(cross(d, r));
  return { r, u };
}

/**
 * Every part's reading (see the module's note). `transparent`: the names of the parts drawn without depth (glass). `skinMm`:
 * how deep under the surface seen a hidden part still counts as lying just under it. Null past `VISIBILITY_MAX_PIXEL_TESTS`.
 */
export function partVisibility(meshes: readonly PartMesh[], transparent: ReadonlySet<string> = new Set(), skinMm = 5, edge = VISIBILITY_RASTER_PX, budgetMs = VISIBILITY_BUDGET_MS): VisibilityReading | null {
  const deadline = Date.now() + budgetMs;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, mesh.min[k]!); hi[k] = Math.max(hi[k]!, mesh.max[k]!); }
  const centre: Vec3 = [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2];
  const radius = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2;
  if (!(radius > 0)) return null;
  const pixelMm = (2 * radius) / edge;
  const size = edge;
  const n = meshes.length;
  const visible = new Float64Array(n), best = new Float64Array(n);
  const bestView: (string | null)[] = new Array(n).fill(null);
  let tests = 0;
  /** Draws one mesh in one view: `into(pixel, depth)` for each pixel it covers. False past the test bound. */
  const draw = (view: (typeof VISIBILITY_VIEWS)[number], mesh: PartMesh, into: (at: number, z: number) => void): boolean => {
    const { r, u } = axesOfView(view.d);
    // Depth: distance along −d from a plane in front of the build (smaller is nearer the viewer).
    const project = (x: number, y: number, z: number): [number, number, number] => {
      const p: Vec3 = [x - centre[0], y - centre[1], z - centre[2]];
      return [(dot(p, r) + radius) / pixelMm, (radius - dot(p, u)) / pixelMm, radius - dot(p, view.d)];
    };
    const t = mesh.tri;
    for (let i = 0; i < t.length; i += 9) {
      if ((i & 0x7ff) === 0 && Date.now() > deadline) return false;
      const a = project(t[i]!, t[i + 1]!, t[i + 2]!), b = project(t[i + 3]!, t[i + 4]!, t[i + 5]!), c = project(t[i + 6]!, t[i + 7]!, t[i + 8]!);
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (!(Math.abs(area) > 1e-12)) continue;
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(size - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
      for (let y = y0; y <= y1; y++) {
        const qy = y + 0.5;
        // The row's span inside the triangle (a scanline: the tests are about the pixels covered, not the triangle's box).
        let sx0 = Infinity, sx1 = -Infinity;
        for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
          if ((p[1] - qy) * (q[1] - qy) > 0) continue;
          if (p[1] === q[1]) { sx0 = Math.min(sx0, p[0], q[0]); sx1 = Math.max(sx1, p[0], q[0]); continue; }
          const x = p[0] + ((qy - p[1]) / (q[1] - p[1])) * (q[0] - p[0]);
          sx0 = Math.min(sx0, x); sx1 = Math.max(sx1, x);
        }
        if (!(sx1 >= sx0)) continue;
        const x0 = Math.max(0, Math.floor(sx0 - 0.5)), x1 = Math.min(size - 1, Math.ceil(sx1 - 0.5));
        if (x1 < x0) continue;
        tests += x1 - x0 + 1;
        if (tests > VISIBILITY_MAX_PIXEL_TESTS) return false;
        for (let x = x0; x <= x1; x++) {
          const qx = x + 0.5;
          const w0 = ((b[0] - qx) * (c[1] - qy) - (b[1] - qy) * (c[0] - qx)) / area;
          const w1 = ((c[0] - qx) * (a[1] - qy) - (c[1] - qy) * (a[0] - qx)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          into(y * size + x, w0 * a[2] + w1 * b[2] + w2 * c[2]);
        }
      }
    }
    return true;
  };
  const mine = new Float64Array(size * size);
  /** One part's own nearest depth per pixel in a view (into the shared buffer `mine`). */
  const ownOf = (view: (typeof VISIBILITY_VIEWS)[number], mesh: PartMesh): boolean => {
    mine.fill(Infinity);
    return draw(view, mesh, (at, z) => { if (z < mine[at]!) mine[at] = z; });
  };
  const perView: { view: (typeof VISIBILITY_VIEWS)[number]; zb: Float64Array; id: Int32Array }[] = [];
  for (const view of VISIBILITY_VIEWS) {
    const zb = new Float64Array(size * size).fill(Infinity);
    const id = new Int32Array(size * size).fill(-1);
    // Pass 1: the opaque parts write depth and their number; transparent ones (glass) do not.
    for (const [k, mesh] of meshes.entries()) {
      if (transparent.has(mesh.name)) continue;
      if (!draw(view, mesh, (at, z) => { if (z < zb[at]!) { zb[at] = z; id[at] = k; } })) return null;
    }
    const counts = new Float64Array(n);
    for (let at = 0; at < id.length; at++) {
      const k = id[at]!;
      if (k >= 0) counts[k] = counts[k]! + 1;
    }
    for (let k = 0; k < n; k++) {
      visible[k] = visible[k]! + counts[k]!;
      if (counts[k]! > best[k]!) { best[k] = counts[k]!; bestView[k] = view.name; }
    }
    perView.push({ view, zb, id });
  }
  // Pass 2, only for the parts no pixel showed: seen where their own nearest surface is the surface seen within the tie (a
  // face flush with another's that lost the draw order), and glass where it lies in front; and what hides the others.
  const parts: PartSight[] = [];
  for (const [k, mesh] of meshes.entries()) {
    if (visible[k]! > 0) { parts.push({ part: mesh.name, visiblePx: visible[k]!, bestView: bestView[k]!, bestViewPx: best[k]!, coverPx: best[k]! }); continue; }
    let under: PartSight['under'] | undefined;
    let seenPx = 0, coverPx = 0, bestPx = 0;
    let seenView: string | null = null;
    let hiddenBy: { name: string | null; cover: number } | null = null;
    for (const { view, zb, id } of perView) {
      if (!ownOf(view, mesh)) return null;
      const gaps: number[] = [];
      const over = new Map<number, number>();
      const by = new Map<number, number>();
      let near = 0, seen = 0;
      for (let at = 0; at < mine.length; at++) {
        const z = mine[at]!;
        if (z === Infinity) continue;
        const gap = z - zb[at]!;
        gaps.push(gap);
        by.set(id[at]!, (by.get(id[at]!) ?? 0) + 1);
        if (gap <= VISIBILITY_TIE_MM) seen += 1;
        if (gap <= skinMm) { near += 1; over.set(id[at]!, (over.get(id[at]!) ?? 0) + 1); }
      }
      coverPx = Math.max(coverPx, gaps.length);
      seenPx += seen;
      if (seen > bestPx) { bestPx = seen; seenView = view.name; }
      if (gaps.length > 0 && (!hiddenBy || gaps.length > hiddenBy.cover)) {
        const most = [...by.entries()].sort((p, q) => q[1] - p[1])[0]!;
        hiddenBy = { name: most[0] >= 0 ? meshes[most[0]]!.name : null, cover: gaps.length };
      }
      if (gaps.length < VISIBILITY_UNDER_MIN_PX || seenPx > 0) continue;
      const share = near / gaps.length;
      if (under && share <= under.share) continue;
      gaps.sort((p, q) => p - q);
      const top = [...over.entries()].sort((p, q) => q[1] - p[1])[0];
      under = { view: view.name, share: Math.round(share * 1000) / 1000, medianMm: Math.round(gaps[Math.floor(gaps.length / 2)]! * 10) / 10, over: top && top[0] >= 0 ? meshes[top[0]]!.name : null };
    }
    parts.push({ part: mesh.name, visiblePx: seenPx, bestView: seenView, bestViewPx: bestPx, coverPx, ...(seenPx === 0 && under ? { under } : {}), ...(seenPx === 0 && hiddenBy ? { hiddenBy: hiddenBy.name } : {}) });
  }
  return { parts, pixelMm };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** A material name that says it is see-through (a word of its own: `clearcoat_oak` or `lacquer` is not glass). */
const SEE_THROUGH = /(^|[^a-z])(glass|acrylic|perspex|transparent|clear)([^a-z]|$)/i;

/**
 * The parts of a GLB drawn without depth: a node whose mesh has a material that blends with alpha under 1, has transmission,
 * or is named as glass. Read from the file's JSON only; an unreadable file gives none (then glass occludes: a part behind it
 * may read hidden, which only ever adds a line). `seeThroughName`: another reading of the names (`sc-5e`: `isSeeThroughName`).
 */
export function glbTransparentParts(glb: Uint8Array | null, seeThroughName: (name: string, alpha: number, roughness: number) => boolean = (name) => SEE_THROUGH.test(name)): Set<string> {
  const out = new Set<string>();
  if (!glb) return out;
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  if (bytes.length < 20 || bytes.toString('latin1', 0, 4) !== 'glTF' || bytes.readUInt32LE(16) !== 0x4e4f534a) return out;
  const length = bytes.readUInt32LE(12);
  if (length > bytes.length - 20 || length > 8 * 1024 * 1024) return out;
  let json: unknown;
  try { json = JSON.parse(bytes.toString('utf8', 20, 20 + length)); } catch { return out; }
  if (!isRecord(json)) return out;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const clear = list(json.materials).map((raw) => {
    if (!isRecord(raw)) return false;
    const pbr = isRecord(raw.pbrMetallicRoughness) ? raw.pbrMetallicRoughness : {};
    const alpha = Array.isArray(pbr.baseColorFactor) && typeof pbr.baseColorFactor[3] === 'number' ? pbr.baseColorFactor[3] : 1;
    const extensions = isRecord(raw.extensions) ? raw.extensions : {};
    return (raw.alphaMode === 'BLEND' && alpha < 1) || 'KHR_materials_transmission' in extensions || (typeof raw.name === 'string' && seeThroughName(raw.name, alpha, typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 1));
  });
  const meshes = list(json.meshes);
  for (const [at, node] of list(json.nodes).entries()) {
    if (!isRecord(node) || typeof node.mesh !== 'number') continue;
    const mesh = meshes[node.mesh];
    if (!isRecord(mesh)) continue;
    const name = typeof node.name === 'string' && node.name.length > 0 ? node.name : typeof mesh.name === 'string' && mesh.name.length > 0 ? mesh.name : `node${at}`;
    if (list(mesh.primitives).some((primitive) => isRecord(primitive) && typeof primitive.material === 'number' && clear[primitive.material] === true)) out.add(name);
  }
  return out;
}
