// S4.5 adjudication witnesses (frozen with protocol.md). PURE analytic geometry, independent of the engine's raster, walkway grid, functional-zoning
// and verify.ts code. Imports nothing. Footprints are oriented rectangles from pose x dimensions with the scene convention
// world = centre + u*(cos r, -sin r) + v*(sin r, cos r), u along the product width, v along its depth, front = +v = (sin r, cos r).
//
// Reachability (protocol Q-a, Q-b) is decided on the configuration space of a disc of diameter w (the clear width):
//   clearance c(p) = min( distance to every obstacle rectangle, distance to every wall segment with the door openings removed ), c < 0 outside the room.
//   c is 1-Lipschitz, so a cell of side h whose centre has c >= r + h/sqrt2 is entirely free at radius r = w/2 (rigorous INNER bound) and a cell with
//   c < r - h/sqrt2 contains no free point (rigorous OUTER bound). A 1 cm coarse field gives a widest-path (maximin) bottleneck for every route with a
//   proven band; routes whose band straddles w +- eps are refined on a fine sub-grid of the ambiguous cells only. A pass is only reported when the INNER
//   connectivity at r = (w + eps)/2 is proven, a fail only when the OUTER connectivity at r = (w - eps)/2 is disproven; everything else is `uncertain`.
export type Verdict = 'pass' | 'fail' | 'uncertain' | 'contradictory' | 'not_applicable';
export type V2 = readonly [number, number];

/** Frozen protocol constants (see protocol.md section 1). */
export const PROTOCOL = Object.freeze({
  /** eps: geometric tolerance of the measured scene. Equals the engine's own pose tolerance (1 mm); product dimensions are nominal to ~1 cm, see protocol limits. */
  epsM: 1e-3,
  /** Noise floor of the pose pipeline (float and q-rounding): below it a pose is "unchanged". */
  poseNoiseM: 1e-6,
  /** Floor coverings up to this height are walked over and are not obstacles / intrusions. */
  flatCoveringMaxHeightM: 0.02,
  /** Overlap areas (m2) up to this value are slivers: uncertain, not a violation. */
  intrusionAreaMinM2: 1e-4,
  /** Rigid-carry error band: pass <= epsM, fail > 5 mm (the engine's published carried tolerance), uncertain in between. */
  carriedFailM: 5e-3,
  /** Door clear strip depth (m) and the depth of the entry mouth on the door line. */
  doorStripDepthM: 0.9,
  doorMouthDepthM: 0.02,
  /** The oracle's single sample point: 0.7 m in from the door centre; compared as a disc of this radius. */
  doorSamplePointM: 0.7,
  doorSampleRadiusM: 0.01,
  /** A standing position counts as access to an item when it lies within r + this slack of the footprint edge. */
  accessSlackM: 0.05,
  /** Coarse cell, fine subdivision, tracked minimum clearance and bucket size of the maximin sweep. */
  coarseCellM: 0.01,
  fineFactor: 32,
  maxFineNodes: 24_000_000,
  trackedMinClearanceM: 0.15,
  bucketM: 0.00025,
});

// ---- primitives ----------------------------------------------------------------------------------------------------------------------
const SQ2 = Math.SQRT1_2;
export interface WOpening { readonly id: string; readonly type: string; readonly wallIndex: number; readonly offset: number; readonly width: number }
export interface WRoom { readonly polygon: readonly V2[]; readonly openings: readonly WOpening[] }
export interface WObstacle { readonly id: string; readonly x: number; readonly z: number; readonly rot: number; readonly width: number; readonly depth: number; readonly height: number }
export interface Region { readonly label: string; /** <= 0 inside; <= delta means within delta of the region (conservative, never underestimates inclusion). */ d(x: number, z: number): number }

export function corners(o: Pick<WObstacle, 'x' | 'z' | 'rot' | 'width' | 'depth'>): V2[] {
  const c = Math.cos(o.rot), s = Math.sin(o.rot), hw = o.width / 2, hd = o.depth / 2;
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([a, b]): V2 => [o.x + a * hw * c + b * hd * s, o.z - a * hw * s + b * hd * c]);
}
export const frontOf = (rot: number): V2 => [Math.sin(rot), Math.cos(rot)];
export function pointInPolygon(x: number, z: number, poly: readonly V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!;
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
export function pointSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}
export function polygonArea(p: readonly V2[]): number { let a = 0; for (let i = 0; i < p.length; i++) { const [x1, z1] = p[i]!, [x2, z2] = p[(i + 1) % p.length]!; a += x1 * z2 - x2 * z1; } return Math.abs(a) / 2; }
const orient = (a: V2, b: V2, c: V2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function segmentsCross(a: V2, b: V2, c: V2, d: V2): boolean { return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0; }
/** Exact Euclidean distance between two shapes given as vertex lists (closed polygons or open polylines/segments). 0 when they cross or one contains the other. */
export function shapeDistance(a: readonly V2[], aClosed: boolean, b: readonly V2[], bClosed: boolean): number {
  const edges = (s: readonly V2[], closed: boolean): [V2, V2][] => { const out: [V2, V2][] = []; for (let i = 0; i < s.length - (closed ? 0 : 1); i++) out.push([s[i]!, s[(i + 1) % s.length]!]); return out; };
  const ea = edges(a, aClosed), eb = edges(b, bClosed);
  for (const [p, q] of ea) for (const [r, s] of eb) if (segmentsCross(p, q, r, s)) return 0;
  if (aClosed && b.some((p) => pointInPolygon(p[0], p[1], a))) return 0;
  if (bClosed && a.some((p) => pointInPolygon(p[0], p[1], b))) return 0;
  let best = Infinity;
  for (const p of a) for (const [r, s] of eb) best = Math.min(best, pointSegment(p[0], p[1], r[0], r[1], s[0], s[1]));
  for (const p of b) for (const [r, s] of ea) best = Math.min(best, pointSegment(p[0], p[1], r[0], r[1], s[0], s[1]));
  return best;
}
/** Sutherland-Hodgman clip of `subject` by the CONVEX `clip` polygon (either winding). */
export function clipConvex(subject: readonly V2[], clip: readonly V2[]): V2[] {
  const sign = orient(clip[0]!, clip[1]!, clip[2]!) >= 0 ? 1 : -1;
  let out: V2[] = [...subject];
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i]!, b = clip[(i + 1) % clip.length]!, input = out; out = [];
    const side = (p: V2): number => sign * orient(a, b, p);
    for (let j = 0; j < input.length; j++) {
      const p = input[j]!, q = input[(j + 1) % input.length]!, sp = side(p), sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
  }
  return out;
}
/** Penetration depth of two CONVEX polygons by SAT: > 0 overlapping (the minimum translation that separates them), <= 0 separated or touching. */
export function penetrationDepth(a: readonly V2[], b: readonly V2[]): number {
  let best = Infinity;
  for (const poly of [a, b]) for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!; const nx = q[1] - p[1], nz = p[0] - q[0], l = Math.hypot(nx, nz); if (l === 0) continue;
    const ux = nx / l, uz = nz / l;
    let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
    for (const v of a) { const d = v[0] * ux + v[1] * uz; amin = Math.min(amin, d); amax = Math.max(amax, d); }
    for (const v of b) { const d = v[0] * ux + v[1] * uz; bmin = Math.min(bmin, d); bmax = Math.max(bmax, d); }
    best = Math.min(best, Math.min(amax, bmax) - Math.max(amin, bmin));
  }
  return best;
}

// ---- walls and doors -----------------------------------------------------------------------------------------------------------------
export interface DoorFrame { readonly id: string; readonly width: number; readonly centre: V2; readonly t: V2; readonly n: V2; readonly a: V2; readonly b: V2; readonly wallIndex: number }
export function doorFrame(room: WRoom, o: WOpening): DoorFrame {
  const a = room.polygon[o.wallIndex]!, b = room.polygon[(o.wallIndex + 1) % room.polygon.length]!;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: V2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const centre: V2 = [a[0] + t[0] * (o.offset + o.width / 2), a[1] + t[1] * (o.offset + o.width / 2)];
  let n: V2 = [-t[1], t[0]];
  if (!pointInPolygon(centre[0] + n[0] * 0.3, centre[1] + n[1] * 0.3, room.polygon)) n = [-n[0], -n[1]];
  return { id: o.id, width: o.width, centre, t, n, a, b, wallIndex: o.wallIndex };
}
/** Wall segments of the room boundary with the DOOR spans removed (windows stay wall). */
export function wallSegments(room: WRoom): [V2, V2][] {
  const out: [V2, V2][] = [];
  const doors = room.openings.filter((o) => o.type === 'DOOR');
  for (let i = 0; i < room.polygon.length; i++) {
    const a = room.polygon[i]!, b = room.polygon[(i + 1) % room.polygon.length]!, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const cuts = doors.filter((d) => d.wallIndex === i).map((d) => [d.offset, d.offset + d.width] as const).sort((x, y) => x[0] - y[0]);
    let s = 0; const at = (u: number): V2 => [a[0] + (b[0] - a[0]) * u / L, a[1] + (b[1] - a[1]) * u / L];
    for (const [c0, c1] of cuts) { if (c0 > s) out.push([at(s), at(c0)]); s = Math.max(s, c1); }
    if (s < L) out.push([at(s), at(L)]);
  }
  return out;
}

// ---- regions -------------------------------------------------------------------------------------------------------------------------
export function doorRegion(frame: DoorFrame, kind: 'mouth' | 'strip' | 'sample'): Region {
  const { centre: c, t, n, width } = frame;
  if (kind === 'sample') {
    const px = c[0] + n[0] * PROTOCOL.doorSamplePointM, pz = c[1] + n[1] * PROTOCOL.doorSamplePointM;
    return { label: `${frame.id}:sample`, d: (x, z) => Math.hypot(x - px, z - pz) - PROTOCOL.doorSampleRadiusM };
  }
  const depthMax = kind === 'mouth' ? PROTOCOL.doorMouthDepthM : PROTOCOL.doorStripDepthM;
  return { label: `${frame.id}:${kind}`, d: (x, z) => { const lat = (x - c[0]) * t[0] + (z - c[1]) * t[1], dep = (x - c[0]) * n[0] + (z - c[1]) * n[1]; return Math.max(Math.abs(lat) - width / 2, dep - depthMax, -dep); } };
}
/** Standing positions at an item: within r + slack of the footprint; with a `side` only the points on the outer half-plane of that edge. Front = +v = (sin r, cos r). */
export function accessRegion(o: WObstacle, radiusM: number, side: 'any' | 'front' | 'back' | 'left' | 'right'): Region {
  const c = Math.cos(o.rot), s = Math.sin(o.rot), hw = o.width / 2, hd = o.depth / 2, reach = radiusM + PROTOCOL.accessSlackM;
  return { label: `${o.id}:${side}`, d: (x, z) => {
    const dx = x - o.x, dz = z - o.z, u = dx * c - dz * s, v = dx * s + dz * c;
    if (side === 'any') return Math.hypot(Math.max(Math.abs(u) - hw, 0), Math.max(Math.abs(v) - hd, 0)) - reach;
    const e = side === 'front' ? v - hd : side === 'back' ? -v - hd : side === 'right' ? u - hw : -u - hw;
    const lat = side === 'front' || side === 'back' ? Math.max(Math.abs(u) - hw, 0) : Math.max(Math.abs(v) - hd, 0);
    return Math.hypot(Math.max(e, 0), lat) - reach + Math.max(-e, 0);
  } };
}
export function segmentRegion(label: string, a: V2, b: V2, radiusM: number): Region {
  return { label, d: (x, z) => pointSegment(x, z, a[0], a[1], b[0], b[1]) - (radiusM + PROTOCOL.accessSlackM) };
}
export function polygonRegion(label: string, poly: readonly V2[]): Region {
  return { label, d: (x, z) => pointInPolygon(x, z, poly) ? -1 : (() => { let best = Infinity; for (let i = 0; i < poly.length; i++) { const p = poly[i]!, q = poly[(i + 1) % poly.length]!; best = Math.min(best, pointSegment(x, z, p[0], p[1], q[0], q[1])); } return best; })() };
}

// ---- free space ----------------------------------------------------------------------------------------------------------------------
export interface PairBound { /** Bottleneck clearance (m) of the widest path lies in [low, high). */ readonly low: number; readonly high: number; readonly at: V2 }
export class FreeSpace {
  readonly nx: number; readonly nz: number; readonly x0: number; readonly z0: number;
  private readonly walls: [V2, V2][];
  private readonly obb: { id: string; x: number; z: number; c: number; s: number; hw: number; hd: number }[];
  private f?: Float32Array;
  constructor(readonly room: WRoom, readonly obstacles: readonly WObstacle[], readonly h: number = PROTOCOL.coarseCellM) {
    const xs = room.polygon.map((p) => p[0]), zs = room.polygon.map((p) => p[1]);
    this.x0 = Math.min(...xs); this.z0 = Math.min(...zs);
    this.nx = Math.ceil((Math.max(...xs) - this.x0) / h); this.nz = Math.ceil((Math.max(...zs) - this.z0) / h);
    this.walls = wallSegments(room);
    this.obb = obstacles.map((o) => ({ id: o.id, x: o.x, z: o.z, c: Math.cos(o.rot), s: Math.sin(o.rot), hw: o.width / 2, hd: o.depth / 2 }));
  }
  /** Exact analytic clearance of a disc centre at (x, z): -1 outside the room. */
  clearance(x: number, z: number): number {
    if (!pointInPolygon(x, z, this.room.polygon)) return -1;
    let best = Infinity;
    for (const o of this.obb) {
      const dx = x - o.x, dz = z - o.z, u = dx * o.c - dz * o.s, v = dx * o.s + dz * o.c;
      const ox = Math.abs(u) - o.hw, oz = Math.abs(v) - o.hd, d = ox > 0 || oz > 0 ? Math.hypot(Math.max(ox, 0), Math.max(oz, 0)) : 0;
      if (d < best) best = d;
    }
    for (const [a, b] of this.walls) { const d = pointSegment(x, z, a[0], a[1], b[0], b[1]); if (d < best) best = d; }
    return best;
  }
  /** The two nearest features at a point (obstacle ids or `wall:i`), for pinch reporting. */
  nearestFeatures(x: number, z: number): { id: string; d: number }[] {
    const out: { id: string; d: number }[] = [];
    for (const o of this.obb) { const dx = x - o.x, dz = z - o.z, u = dx * o.c - dz * o.s, v = dx * o.s + dz * o.c; out.push({ id: o.id, d: Math.hypot(Math.max(Math.abs(u) - o.hw, 0), Math.max(Math.abs(v) - o.hd, 0)) }); }
    this.walls.forEach(([a, b], i) => out.push({ id: `wall:${i}`, d: pointSegment(x, z, a[0], a[1], b[0], b[1]) }));
    return out.sort((p, q) => p.d - q.d).slice(0, 2);
  }
  featureShape(id: string): { pts: V2[]; closed: boolean } | undefined {
    if (id.startsWith('wall:')) { const [a, b] = this.walls[Number(id.slice(5))]!; return { pts: [a, b], closed: false }; }
    const o = this.obstacles.find((q) => q.id === id); return o ? { pts: corners(o), closed: true } : undefined;
  }
  get field(): Float32Array {
    if (this.f) return this.f;
    const f = new Float32Array(this.nx * this.nz);
    for (let i = 0; i < this.nx; i++) for (let j = 0; j < this.nz; j++) f[i * this.nz + j] = this.clearance(this.x0 + (i + 0.5) * this.h, this.z0 + (j + 0.5) * this.h);
    return (this.f = f);
  }
  private centre(k: number): V2 { return [this.x0 + (Math.floor(k / this.nz) + 0.5) * this.h, this.z0 + ((k % this.nz) + 0.5) * this.h]; }

  /** Widest-path (Kruskal over descending clearance, 8-neighbour) between every (source, destination) pair. mode 'in' labels cells whose CENTRE is in a region
   * (lower bound of the true bottleneck minus h/sqrt2), 'out' labels every cell within the cell half-diagonal (upper bound plus h/sqrt2). */
  bottlenecks(regions: readonly Region[], pairs: readonly (readonly [number, number])[], mode: 'in' | 'out'): (PairBound | null)[] {
    if (regions.length > 31) throw new Error('too many regions');
    const { nx, nz, h } = this, f = this.field, N = nx * nz, q = PROTOCOL.bucketM, delta = mode === 'in' ? 0 : SQ2 * h;
    let maxB = 0; const bucket = new Int32Array(N).fill(-1);
    for (let k = 0; k < N; k++) if (f[k]! >= PROTOCOL.trackedMinClearanceM) { const b = Math.floor(f[k]! / q); bucket[k] = b; if (b > maxB) maxB = b; }
    const counts = new Int32Array(maxB + 2);
    for (let k = 0; k < N; k++) if (bucket[k]! >= 0) counts[bucket[k]! + 1]!++;
    for (let b = 1; b < counts.length; b++) counts[b]! += counts[b - 1]!;
    const order = new Int32Array(counts[counts.length - 1]!), fill = counts.slice();
    for (let k = 0; k < N; k++) if (bucket[k]! >= 0) order[fill[bucket[k]!]!++] = k;
    const parent = new Int32Array(N).fill(-1), mask = new Uint32Array(N);
    const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]!]!; a = parent[a]!; } return a; };
    const result: (PairBound | null)[] = pairs.map(() => null);
    let open = pairs.length;
    const record = (m: number, b: number, k: number): void => {
      for (let p = 0; p < pairs.length; p++) if (!result[p] && (m >> pairs[p]![0] & 1) && (m >> pairs[p]![1] & 1)) { result[p] = { low: b * q, high: (b + 1) * q, at: this.centre(k) }; open--; }
    };
    for (let idx = order.length - 1; idx >= 0 && open > 0; idx--) {
      const k = order[idx]!, b = bucket[k]!, i = Math.floor(k / nz), j = k % nz, [cx, cz] = this.centre(k);
      parent[k] = k; let m = 0;
      for (let r = 0; r < regions.length; r++) if (regions[r]!.d(cx, cz) <= delta) m |= 1 << r;
      mask[k] = m; if (m) record(m, b, k);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        if (!di && !dj) continue;
        const a = i + di, c = j + dj; if (a < 0 || c < 0 || a >= nx || c >= nz) continue;
        const nb = a * nz + c; if (parent[nb]! < 0) continue;
        const ra = find(k), rb = find(nb); if (ra === rb) continue;
        parent[rb] = ra; const merged = (mask[ra]! | mask[rb]!) >>> 0;
        if (merged !== mask[ra] || merged !== mask[rb]) { mask[ra] = merged; record(merged, b, k); } else mask[ra] = merged;
      }
    }
    return result;
  }

  /**
   * Connectivity of the free space F_r on the refined grid. mode 'inner' proves connection (a true result is a proof); mode 'outer' can only
   * disprove it (a false result is a proof of disconnection). `dsts` are tested against ONE source region. Fine sub-grid only inside ambiguous cells.
   */
  connectivityAt(r: number, mode: 'inner' | 'outer', src: Region, dsts: readonly Region[]): { connected: boolean[]; fineCellM: number } {
    const { nx, nz, h } = this, f = this.field, N = nx * nz, m1 = SQ2 * h, outer = mode === 'outer';
    const cls = new Uint8Array(N), midIdx = new Int32Array(N).fill(-1); let nMid = 0;
    for (let k = 0; k < N; k++) { const c = f[k]!; if (c >= r + m1) cls[k] = 1; else if (c >= r - m1) { cls[k] = 2; midIdx[k] = nMid++; } }
    let F: number = PROTOCOL.fineFactor; while (F > 4 && nMid * F * F > PROTOCOL.maxFineNodes) F = Math.floor(F / 2);
    const hf = h / F, m2 = SQ2 * hf, FF = F * F;
    const usable = new Uint8Array(nMid * FF);
    const midCells = new Int32Array(nMid);
    for (let k = 0; k < N; k++) if (midIdx[k]! >= 0) midCells[midIdx[k]!] = k;
    for (let m = 0; m < nMid; m++) {
      const k = midCells[m]!, i = Math.floor(k / nz), j = k % nz, bx = this.x0 + i * h, bz = this.z0 + j * h;
      for (let u = 0; u < F; u++) for (let v = 0; v < F; v++) {
        const c = this.clearance(bx + (u + 0.5) * hf, bz + (v + 0.5) * hf);
        if (outer ? c >= r - m2 : c >= r + m2) usable[m * FF + u * F + v] = 1;
      }
    }
    const total = N + nMid * FF, parent = new Int32Array(total); for (let a = 0; a < total; a++) parent[a] = a;
    const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]!]!; a = parent[a]!; } return a; };
    const union = (a: number, b: number): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
    const nbrs: (readonly [number, number])[] = outer ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const sub = (m: number, u: number, v: number): number => N + m * FF + u * F + v;
    for (let k = 0; k < N; k++) {
      const i = Math.floor(k / nz), j = k % nz;
      if (cls[k] === 1) {
        for (const [di, dj] of nbrs) {
          const a = i + di, c = j + dj; if (a < 0 || c < 0 || a >= nx || c >= nz) continue;
          const nb = a * nz + c;
          if (cls[nb] === 1) { if (nb > k) union(k, nb); continue; }
          if (cls[nb] !== 2) continue;
          const m = midIdx[nb]!;
          // sub-cells of the neighbour that touch the shared edge / corner
          if (di !== 0 && dj !== 0) { const u = di > 0 ? 0 : F - 1, v = dj > 0 ? 0 : F - 1; if (usable[m * FF + u * F + v]) union(k, sub(m, u, v)); }
          else if (di !== 0) { const u = di > 0 ? 0 : F - 1; for (let v = 0; v < F; v++) if (usable[m * FF + u * F + v]) union(k, sub(m, u, v)); }
          else { const v = dj > 0 ? 0 : F - 1; for (let u = 0; u < F; u++) if (usable[m * FF + u * F + v]) union(k, sub(m, u, v)); }
        }
      } else if (cls[k] === 2) {
        const m = midIdx[k]!;
        for (let u = 0; u < F; u++) for (let v = 0; v < F; v++) {
          if (!usable[m * FF + u * F + v]) continue;
          for (const [du, dv] of (outer ? [[1, 0], [0, 1], [1, 1], [1, -1]] : [[1, 0], [0, 1]]) as (readonly [number, number])[]) {
            const a = u + du, c = v + dv;
            if (a >= 0 && a < F && c >= 0 && c < F) { if (usable[m * FF + a * F + c]) union(sub(m, u, v), sub(m, a, c)); continue; }
            const ci = i + (a >= F ? 1 : a < 0 ? -1 : 0), cj = j + (c >= F ? 1 : c < 0 ? -1 : 0);
            if (ci < 0 || cj < 0 || ci >= nx || cj >= nz) continue;
            const nb = ci * nz + cj; if (cls[nb] !== 2) continue; // FULL neighbours are united from their own side
            const na = ((a % F) + F) % F, nc = ((c % F) + F) % F, m2i = midIdx[nb]!;
            if (usable[m2i * FF + na * F + nc]) union(sub(m, u, v), sub(m2i, na, nc));
          }
        }
      }
    }
    // membership of the regions
    const dC = outer ? SQ2 * h : 0, dF = outer ? SQ2 * hf : 0;
    const srcRoots = new Set<number>(), reached = dsts.map(() => false), dstRoots = dsts.map(() => new Set<number>());
    const visit = (id: number, x: number, z: number, delta: number): void => {
      if (src.d(x, z) <= delta) srcRoots.add(find(id));
      for (let d = 0; d < dsts.length; d++) if (dsts[d]!.d(x, z) <= delta) dstRoots[d]!.add(find(id));
    };
    for (let k = 0; k < N; k++) if (cls[k] === 1) { const [x, z] = this.centre(k); visit(k, x, z, dC); }
    for (let m = 0; m < nMid; m++) {
      const k = midCells[m]!, i = Math.floor(k / nz), j = k % nz, bx = this.x0 + i * h, bz = this.z0 + j * h;
      for (let u = 0; u < F; u++) for (let v = 0; v < F; v++) if (usable[m * FF + u * F + v]) visit(sub(m, u, v), bx + (u + 0.5) * hf, bz + (v + 0.5) * hf, dF);
    }
    // roots may have moved: re-find after all unions
    const srcSet = new Set([...srcRoots].map(find));
    dstRoots.forEach((s, d) => { for (const root of s) if (srcSet.has(find(root))) { reached[d] = true; break; } });
    return { connected: reached, fineCellM: hf };
  }
}

// ---- route classification ------------------------------------------------------------------------------------------------------------
export interface Route { readonly id: string; readonly klass: 'hard' | 'advisory'; readonly kind: string; readonly from: Region; readonly to: Region }
export interface RouteResult {
  readonly id: string; readonly klass: 'hard' | 'advisory'; readonly kind: string; readonly verdict: Verdict;
  /** Proven band (m) of the maximum passable width of the widest path, from the coarse sweep: [lo, hi]. */
  readonly widthLoM: number | null; readonly widthHiM: number | null; readonly refined: boolean;
  readonly pinch?: { readonly at: V2; readonly between: readonly string[]; readonly exactGapM: number | null };
}
const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;
/** Classifies routes at clear width w. Pass: clearance >= w + eps proven. Fail: clearance < w - eps proven. Otherwise uncertain. */
export function classifyRoutes(space: FreeSpace, widthM: number, routes: readonly Route[]): RouteResult[] {
  const regions: Region[] = [], idx = new Map<string, number>();
  const reg = (r: Region): number => { let i = idx.get(r.label); if (i === undefined) { i = regions.length; idx.set(r.label, i); regions.push(r); } return i; };
  const pairs = routes.map((r) => [reg(r.from), reg(r.to)] as const);
  const lo = space.bottlenecks(regions, pairs, 'in'), hi = space.bottlenecks(regions, pairs, 'out');
  const m1 = SQ2 * space.h, eps = PROTOCOL.epsM;
  const state = routes.map((route, p) => {
    const a = lo[p], b = hi[p];
    const widthLo = a ? 2 * (a.low - m1) : 0, widthHi = b ? 2 * (b.high + m1) : 2 * (PROTOCOL.trackedMinClearanceM + m1);
    const verdict: Verdict | null = widthLo >= widthM + eps ? 'pass' : widthHi < widthM - eps ? 'fail' : null;
    return { route, widthLo, widthHi, verdict: verdict as Verdict | null, at: (b ?? a)?.at };
  });
  const ambiguous = state.filter((s) => s.verdict === null);
  const refinedIds = new Set<string>();
  if (ambiguous.length) {
    const bySource = new Map<string, typeof ambiguous>();
    for (const s of ambiguous) bySource.set(s.route.from.label, [...(bySource.get(s.route.from.label) ?? []), s]);
    for (const group of bySource.values()) {
      const src = group[0]!.route.from, dsts = group.map((s) => s.route.to);
      const inner = space.connectivityAt((widthM + eps) / 2, 'inner', src, dsts), outer = space.connectivityAt((widthM - eps) / 2, 'outer', src, dsts);
      group.forEach((s, g) => { s.verdict = inner.connected[g] ? 'pass' : !outer.connected[g] ? 'fail' : 'uncertain'; refinedIds.add(s.route.id); });
    }
  }
  return state.map((s) => {
    let pinch: RouteResult['pinch'];
    if (s.at && s.verdict !== 'pass') {
      const near = space.nearestFeatures(s.at[0], s.at[1]), a = space.featureShape(near[0]!.id), b = near[1] ? space.featureShape(near[1].id) : undefined;
      pinch = { at: [r6(s.at[0]), r6(s.at[1])], between: near.map((n) => n.id), exactGapM: a && b ? r6(shapeDistance(a.pts, a.closed, b.pts, b.closed)) : null };
    }
    return { id: s.route.id, klass: s.route.klass, kind: s.route.kind, verdict: s.verdict!, widthLoM: r6(Math.max(0, s.widthLo)), widthHiM: r6(Math.max(0, s.widthHi)), refined: refinedIds.has(s.route.id), ...(pinch ? { pinch } : {}) };
  });
}
export function aggregateVerdicts(vs: readonly Verdict[]): Verdict {
  const real = vs.filter((v) => v !== 'not_applicable');
  if (!real.length) return 'not_applicable';
  if (real.includes('fail')) return 'fail';
  if (real.includes('contradictory')) return 'contradictory';
  if (real.includes('uncertain')) return 'uncertain';
  return 'pass';
}

// ---- scene-level witnesses -----------------------------------------------------------------------------------------------------------
export interface WItem { readonly id: string; readonly productId: string; readonly slug: string; readonly x: number; readonly z: number; readonly rot: number; readonly width: number; readonly depth: number; readonly height: number; readonly y: number; readonly anchor: string; readonly parentItemId?: string | null; readonly hostSlotId?: string | null }
export interface WScene { readonly room: WRoom; readonly items: readonly WItem[]; readonly seatIds: readonly string[]; readonly deskIds: readonly string[]; readonly zones: readonly { readonly id: string; readonly polygon: readonly V2[] }[] }
export const isFlat = (i: Pick<WItem, 'height'>): boolean => i.height <= PROTOCOL.flatCoveringMaxHeightM;
const obstacleOf = (i: WItem): WObstacle => ({ id: i.id, x: i.x, z: i.z, rot: i.rot, width: i.width, depth: i.depth, height: i.height });

/** The fixed destination set of protocol 2.2: HARD = every door x every seat and bed (any side); ADVISORY = door-door, desks, window approach, zone-zone, seat front. */
export function routesOf(scene: WScene, widthM: number): Route[] {
  const r = widthM / 2, routes: Route[] = [];
  const doors = scene.room.openings.filter((o) => o.type === 'DOOR').map((o) => doorFrame(scene.room, o));
  const byId = new Map(scene.items.map((i) => [i.id, i]));
  const targets = scene.items.filter((i) => scene.seatIds.includes(i.id) || i.slug === 'yatak');
  for (const d of doors) {
    const mouth = doorRegion(d, 'mouth');
    for (const t of targets) routes.push({ id: `${d.id}>${t.id}`, klass: 'hard', kind: scene.seatIds.includes(t.id) ? 'door-seat' : 'door-bed', from: mouth, to: accessRegion(obstacleOf(t), r, 'any') });
    for (const t of targets.filter((x) => scene.seatIds.includes(x.id))) routes.push({ id: `${d.id}>${t.id}#front`, klass: 'advisory', kind: 'door-seat-front', from: mouth, to: accessRegion(obstacleOf(t), r, 'front') });
    for (const id of scene.deskIds) { const t = byId.get(id); if (t) routes.push({ id: `${d.id}>${id}`, klass: 'advisory', kind: 'door-desk', from: mouth, to: accessRegion(obstacleOf(t), r, 'any') }); }
    for (const w of scene.room.openings.filter((o) => o.type === 'WINDOW')) {
      const fw = doorFrame(scene.room, w), a: V2 = [fw.centre[0] - fw.t[0] * w.width / 2, fw.centre[1] - fw.t[1] * w.width / 2], b: V2 = [fw.centre[0] + fw.t[0] * w.width / 2, fw.centre[1] + fw.t[1] * w.width / 2];
      routes.push({ id: `${d.id}>${w.id}`, klass: 'advisory', kind: 'door-window', from: mouth, to: segmentRegion(`${w.id}:approach`, a, b, r) });
    }
  }
  for (let i = 0; i < doors.length; i++) for (let j = i + 1; j < doors.length; j++) routes.push({ id: `${doors[i]!.id}~${doors[j]!.id}`, klass: 'advisory', kind: 'door-door', from: doorRegion(doors[i]!, 'mouth'), to: doorRegion(doors[j]!, 'mouth') });
  for (let i = 0; i < scene.zones.length; i++) for (let j = i + 1; j < scene.zones.length; j++) routes.push({ id: `zone:${scene.zones[i]!.id}~${scene.zones[j]!.id}`, klass: 'advisory', kind: 'zone-zone', from: polygonRegion(`zone:${scene.zones[i]!.id}`, scene.zones[i]!.polygon), to: polygonRegion(`zone:${scene.zones[j]!.id}`, scene.zones[j]!.polygon) });
  return routes;
}

export interface ReachabilityWitness {
  readonly widthM: number; readonly verdict: Verdict; readonly hardVerdict: Verdict; readonly advisoryVerdict: Verdict;
  /** Weaker reading: a destination is served when ANY door reaches it. */
  readonly hardAnyDoorVerdict: Verdict;
  readonly routes: readonly RouteResult[];
  /** (a) comparison per door: the strip-entry truth versus the single sample point and the loose strip without entry, to every hard destination. */
  readonly doorComparison: readonly { readonly door: string; readonly entry: Verdict; readonly stripAny: Verdict; readonly sample: Verdict }[];
}
const spaceCache = new Map<string, FreeSpace>();
export function freeSpaceOf(scene: WScene, key?: string): FreeSpace {
  const k = key ?? JSON.stringify([scene.room, scene.items.filter((i) => !isFlat(i)).map((i) => [i.id, i.x, i.z, i.rot, i.width, i.depth])]);
  let s = spaceCache.get(k); if (!s) { if (spaceCache.size > 64) spaceCache.clear(); s = new FreeSpace(scene.room, scene.items.filter((i) => !isFlat(i)).map(obstacleOf)); spaceCache.set(k, s); }
  return s;
}
export function witnessReachability(scene: WScene, widthM: number, space: FreeSpace = freeSpaceOf(scene)): ReachabilityWitness {
  const routes = routesOf(scene, widthM), r = widthM / 2;
  // doors with their comparison variants, to hard destinations only
  const doors = scene.room.openings.filter((o) => o.type === 'DOOR').map((o) => doorFrame(scene.room, o));
  const targets = scene.items.filter((i) => scene.seatIds.includes(i.id) || i.slug === 'yatak');
  const variants: Route[] = [];
  for (const d of doors) for (const t of targets) for (const v of ['strip', 'sample'] as const)
    variants.push({ id: `${d.id}>${t.id}@${v}`, klass: 'hard', kind: `variant-${v}`, from: doorRegion(d, v), to: accessRegion(obstacleOf(t), r, 'any') });
  const results = classifyRoutes(space, widthM, [...routes, ...variants]);
  const main = results.slice(0, routes.length), extra = new Map(results.slice(routes.length).map((x) => [x.id, x]));
  const hard = main.filter((x) => x.klass === 'hard'), adv = main.filter((x) => x.klass === 'advisory');
  const hardAny = targets.map((t) => { const vs = hard.filter((x) => x.id.endsWith(`>${t.id}`)).map((x) => x.verdict); return vs.includes('pass') ? 'pass' as Verdict : vs.includes('uncertain') ? 'uncertain' as Verdict : vs.length ? 'fail' as Verdict : 'not_applicable' as Verdict; });
  const hardVerdict = aggregateVerdicts(hard.map((x) => x.verdict)), advisoryVerdict = aggregateVerdicts(adv.map((x) => x.verdict));
  return {
    widthM, hardVerdict, advisoryVerdict, hardAnyDoorVerdict: aggregateVerdicts(hardAny), verdict: hardVerdict, routes: main,
    doorComparison: doors.map((d) => ({
      door: d.id, entry: aggregateVerdicts(hard.filter((x) => x.id.startsWith(`${d.id}>`)).map((x) => x.verdict)),
      stripAny: aggregateVerdicts(targets.map((t) => extra.get(`${d.id}>${t.id}@strip`)!.verdict)), sample: aggregateVerdicts(targets.map((t) => extra.get(`${d.id}>${t.id}@sample`)!.verdict)),
    })),
  };
}

// ---- protected regions (Q-c, Q-d) --------------------------------------------------------------------------------------------------
export interface IntrusionRow { readonly region: number; readonly item: string; readonly areaM2: number; readonly penetrationM: number; readonly verdict: Verdict; readonly note: string }
export interface RegionsWitness { readonly verdict: Verdict; readonly rows: readonly IntrusionRow[] }
export function witnessProtectedRegions(items: readonly WItem[], regions: readonly (readonly V2[])[], protectedUnmovedIds: ReadonlySet<string>): RegionsWitness {
  const rows: IntrusionRow[] = [];
  for (const it of items) regions.forEach((poly, ri) => {
    const fp = corners(it);
    const pen = penetrationDepth(fp, poly), area = pen > 0 ? polygonArea(clipConvex(fp, poly)) : 0;
    if (isFlat(it)) { if (pen > 0) rows.push({ region: ri, item: it.id, areaM2: r6(area), penetrationM: r6(pen), verdict: 'not_applicable', note: 'flat floor covering' }); return; }
    if (pen <= PROTOCOL.epsM) { if (pen > -0.05) rows.push({ region: ri, item: it.id, areaM2: r6(area), penetrationM: r6(pen), verdict: 'pass', note: pen > 0 ? 'contact within eps' : 'boundary contact or near' }); return; }
    const intr: Verdict = area > PROTOCOL.intrusionAreaMinM2 ? 'fail' : 'uncertain';
    if (protectedUnmovedIds.has(it.id)) rows.push({ region: ri, item: it.id, areaM2: r6(area), penetrationM: r6(pen), verdict: intr === 'fail' ? 'contradictory' : 'uncertain', note: intr === 'fail' ? 'protected and unmoved object lies inside a protected region' : 'protected unmoved object slivers into a protected region' });
    else rows.push({ region: ri, item: it.id, areaM2: r6(area), penetrationM: r6(pen), verdict: intr, note: intr === 'fail' ? 'positive-area intrusion' : 'sliver intrusion' });
  });
  return { verdict: aggregateVerdicts(rows.map((x) => x.verdict).concat(['pass'])), rows };
}

// ---- protected poses -----------------------------------------------------------------------------------------------------------------
export interface PoseRow { readonly id: string; readonly cornerShiftM: number; readonly verdict: Verdict }
export function witnessProtectedPoses(base: readonly WItem[], cand: readonly WItem[], ids: readonly string[]): { verdict: Verdict; rows: PoseRow[] } {
  const bm = new Map(base.map((i) => [i.id, i])), cm = new Map(cand.map((i) => [i.id, i]));
  const rows = ids.map((id): PoseRow => {
    const a = bm.get(id), b = cm.get(id); if (!a || !b) return { id, cornerShiftM: Infinity, verdict: 'fail' };
    const ca = corners(a), cb = corners(b); const shift = Math.max(...ca.map((p, k) => Math.hypot(p[0] - cb[k]![0], p[1] - cb[k]![1])), Math.abs(a.y - b.y));
    return { id, cornerShiftM: shift, verdict: shift <= PROTOCOL.poseNoiseM ? 'pass' : shift > PROTOCOL.epsM ? 'fail' : 'uncertain' };
  });
  return { verdict: aggregateVerdicts(rows.map((x) => x.verdict).concat(['pass'])), rows };
}

// ---- carried / support (Q-e) ---------------------------------------------------------------------------------------------------------
export type Basis = 'scene_link' | 'trusted_declaration' | 'geometric_support' | 'not_established';
export interface CarriedRow { readonly host: string; readonly child: string; readonly basis: Basis; readonly contained: boolean; readonly restingGapM: number; readonly rigidErrorM: number | null; readonly verdict: Verdict }
export function carriedBasis(host: WItem, child: WItem, trustedDeclared: boolean): { basis: Basis; contained: boolean; restingGapM: number } {
  const hp = corners(host), contained = corners(child).every((p) => pointInPolygon(p[0], p[1], hp) || shapeDistance([p], false, hp, true) <= PROTOCOL.epsM) ;
  const restingGapM = Math.abs(child.y - (host.y + host.height));
  const link = child.parentItemId === host.id || child.hostSlotId === host.id;
  const basis: Basis = link ? 'scene_link' : trustedDeclared ? 'trusted_declaration' : contained && restingGapM <= PROTOCOL.epsM && child.anchor !== 'FLOOR' ? 'geometric_support' : 'not_established';
  return { basis, contained, restingGapM };
}
/** `pairs` are candidate relations; `trusted` marks those whose declaration has provenance (scene link or an explicit user/server declaration). */
export function witnessCarried(base: readonly WItem[], cand: readonly WItem[], pairs: readonly { host: string; child: string; trusted: boolean }[]): { verdict: Verdict; rows: CarriedRow[] } {
  const bm = new Map(base.map((i) => [i.id, i])), cm = new Map(cand.map((i) => [i.id, i]));
  const rows = pairs.map((p): CarriedRow => {
    const hb = bm.get(p.host), cb = bm.get(p.child), hn = cm.get(p.host), cn = cm.get(p.child);
    if (!hb || !cb || !hn || !cn) return { host: p.host, child: p.child, basis: 'not_established', contained: false, restingGapM: Infinity, rigidErrorM: null, verdict: 'not_applicable' };
    const { basis, contained, restingGapM } = carriedBasis(hb, cb, p.trusted);
    if (basis === 'not_established') return { host: p.host, child: p.child, basis, contained, restingGapM: r6(restingGapM), rigidErrorM: null, verdict: 'not_applicable' };
    const d = hn.rot - hb.rot, cos = Math.cos(d), sin = Math.sin(d), dx = cb.x - hb.x, dz = cb.z - hb.z;
    const ex = hn.x + dx * cos + dz * sin, ez = hn.z - dx * sin + dz * cos;
    const err = Math.max(Math.hypot(cn.x - ex, cn.z - ez), Math.abs(Math.atan2(Math.sin(cn.rot - (cb.rot + d)), Math.cos(cn.rot - (cb.rot + d)))) * Math.max(cb.width, cb.depth) / 2);
    return { host: p.host, child: p.child, basis, contained, restingGapM: r6(restingGapM), rigidErrorM: r6(err), verdict: err <= PROTOCOL.epsM ? 'pass' : err > PROTOCOL.carriedFailM ? 'fail' : 'uncertain' };
  });
  return { verdict: aggregateVerdicts(rows.map((x) => x.verdict)), rows };
}

// ---- functional floor: measured values only (advisory class, protocol 4) ------------------------------------------------------------------
export function measureSeatFocal(items: readonly WItem[], seatIds: readonly string[], focalId: string): { seat: string; distanceM: number; angleDeg: number }[] {
  const f = items.find((i) => i.id === focalId); if (!f) return [];
  return seatIds.flatMap((id) => {
    const s = items.find((i) => i.id === id); if (!s) return [];
    const dx = f.x - s.x, dz = f.z - s.z, dist = Math.hypot(dx, dz), fr = frontOf(s.rot);
    return [{ seat: id, distanceM: r6(dist), angleDeg: r6(Math.acos(Math.max(-1, Math.min(1, (dx * fr[0] + dz * fr[1]) / (dist || 1)))) * 180 / Math.PI) }];
  });
}
