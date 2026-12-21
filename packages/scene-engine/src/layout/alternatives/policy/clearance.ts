/**
 * Exact clearance field and an adaptive quadtree over it. The field c(p) is the exact Euclidean distance from p to the nearest
 * obstacle footprint or wall segment (door spans removed), negative (-1) outside the room. It is 1-Lipschitz where it matters, so a leaf
 * of half-diagonal hd around centre value c0 is entirely free at radius r when c0 - hd >= r and entirely blocked when c0 + hd < r. The
 * raster therefore never decides near a threshold: ambiguous leaves are subdivided (only where a pinch needs it) or stay uncertain.
 */
import type { Vec2 } from '@keyif/scene-schema';
import { distPointSegment, pointInPoly, squareIntersectsConvex } from './geometry';

const APRON_M = 0.1;
export interface DoorSpec { readonly id: string; readonly wallIndex: number; readonly offset: number; readonly width: number }
export interface WallLike { readonly start: Vec2; readonly end: Vec2; readonly length: number; readonly dir: Vec2; readonly inwardNormal: Vec2 }
export interface DoorGeometry { readonly id: string; readonly widthM: number; readonly line: readonly Vec2[]; readonly valid: boolean }

interface Obstacle { readonly poly: readonly Vec2[]; readonly minx: number; readonly maxx: number; readonly minz: number; readonly maxz: number }

export class ClearanceField {
  readonly walls: [Vec2, Vec2][] = [];
  readonly aprons: Vec2[][] = [];
  readonly doors: DoorGeometry[] = [];
  private readonly obstacles: Obstacle[];
  constructor(readonly polygon: readonly Vec2[], wallList: readonly WallLike[], doors: readonly DoorSpec[], obstacles: readonly (readonly Vec2[])[]) {
    for (const wall of wallList) {
      const here = doors.filter((d) => d.wallIndex === wallList.indexOf(wall) && Number.isFinite(d.offset) && Number.isFinite(d.width) && d.width > 0 && d.offset >= 0 && d.offset + d.width <= wall.length + 1e-6)
        .sort((a, b) => a.offset - b.offset);
      const at = (t: number): Vec2 => [wall.start[0] + wall.dir[0] * t, wall.start[1] + wall.dir[1] * t];
      let cursor = 0;
      for (const d of here) {
        if (d.offset > cursor) this.walls.push([at(cursor), at(d.offset)]);
        cursor = Math.max(cursor, d.offset + d.width);
        const p1 = at(d.offset), p2 = at(d.offset + d.width), n = wall.inwardNormal;
        this.aprons.push([p1, p2, [p2[0] - n[0] * APRON_M, p2[1] - n[1] * APRON_M], [p1[0] - n[0] * APRON_M, p1[1] - n[1] * APRON_M]]);
        // the door line: a degenerate rectangle on the wall plane (the mouth); a route starts anywhere along it
        this.doors.push({ id: d.id, widthM: d.width, line: [p1, p2, [p2[0] + n[0] * 1e-9, p2[1] + n[1] * 1e-9], [p1[0] + n[0] * 1e-9, p1[1] + n[1] * 1e-9]], valid: true });
      }
      if (cursor < wall.length) this.walls.push([at(cursor), at(wall.length)]);
    }
    for (const d of doors) if (!this.doors.some((g) => g.id === d.id)) this.doors.push({ id: d.id, widthM: d.width, line: [], valid: false });
    this.obstacles = obstacles.map((poly) => ({ poly, minx: Math.min(...poly.map((p) => p[0])), maxx: Math.max(...poly.map((p) => p[0])),
      minz: Math.min(...poly.map((p) => p[1])), maxz: Math.max(...poly.map((p) => p[1])) }));
  }
  /** The two nearest distinct features (wall segments or obstacle footprints) to a point, with their exact distances and polygons. */
  nearestFeatures(x: number, z: number): { id: string; distanceM: number; polygon: readonly Vec2[] }[] {
    const all: { id: string; distanceM: number; polygon: readonly Vec2[] }[] = [];
    this.walls.forEach((w, i) => all.push({ id: `wall:${i}`, distanceM: distPointSegment(x, z, w[0], w[1]), polygon: w }));
    this.obstacles.forEach((o, i) => all.push({ id: `obstacle:${i}`, distanceM: pointInPoly(x, z, o.poly) ? 0 : Math.min(...o.poly.map((p, k) => distPointSegment(x, z, p, o.poly[(k + 1) % o.poly.length]!))), polygon: o.poly }));
    return all.sort((a, b) => a.distanceM - b.distanceM).slice(0, 2);
  }
  inside(x: number, z: number): boolean { return pointInPoly(x, z, this.polygon) || this.aprons.some((a) => pointInPoly(x, z, a)); }
  /** Exact clearance of a disc centre at (x, z): distance to the nearest wall segment or obstacle footprint; -1 outside the room. */
  c(x: number, z: number): number {
    if (!this.inside(x, z)) return -1;
    let d = Infinity;
    for (const [a, b] of this.walls) d = Math.min(d, distPointSegment(x, z, a, b));
    for (const o of this.obstacles) {
      const lb = Math.hypot(Math.max(o.minx - x, 0, x - o.maxx), Math.max(o.minz - z, 0, z - o.maxz));
      if (lb >= d) continue;
      if (pointInPoly(x, z, o.poly)) return 0;
      for (let i = 0; i < o.poly.length; i++) d = Math.min(d, distPointSegment(x, z, o.poly[i]!, o.poly[(i + 1) % o.poly.length]!));
    }
    return d;
  }
}

export interface Leaf { readonly id: number; readonly x: number; readonly z: number; readonly s: number; readonly c: number; readonly lv: number; kids?: Leaf[]; nbrs?: Leaf[] }
export type Mode = 'inner' | 'outer';

export class LeafTree {
  readonly roots: Leaf[] = [];
  private nextId = 0;
  private live = 0;
  private linked = false;
  readonly nx: number; readonly nz: number; readonly x0: number; readonly z0: number;
  constructor(private readonly field: ClearanceField, readonly h0: number, readonly maxLevels: number, readonly maxLeaves: number, private readonly maxRefines = Infinity) {
    const xs = field.polygon.map((p) => p[0]), zs = field.polygon.map((p) => p[1]);
    this.x0 = Math.min(...xs); this.z0 = Math.min(...zs);
    this.nx = Math.max(1, Math.ceil((Math.max(...xs) - this.x0) / h0)); this.nz = Math.max(1, Math.ceil((Math.max(...zs) - this.z0) / h0));
    if (this.nx * this.nz <= maxLeaves) for (let i = 0; i < this.nx; i++) for (let j = 0; j < this.nz; j++) this.roots.push(this.make(this.x0 + i * h0, this.z0 + j * h0, h0, 0));
    this.live = this.roots.length;
  }
  private refines = 0;
  private limit = Infinity;
  /** Per-query allowance: this query may refine at most `n` more leaves (and never beyond the global budget). */
  allow(n: number): void { this.limit = this.refines + n; }
  get refinesUsed(): number { return this.refines; }
  get refinesLeft(): number { return Math.max(0, this.maxRefines - this.refines); }
  /** True once the current query's allowance or the global per-verification refinement budget is spent. */
  get refineExhausted(): boolean { return this.refines >= Math.min(this.maxRefines, this.limit); }
  get overBudget(): boolean { return this.nx * this.nz > this.maxLeaves; }
  get leafCount(): number { return this.live; }
  private make(x: number, z: number, s: number, lv: number): Leaf { return { id: this.nextId++, x, z, s, lv, c: this.field.c(x + s / 2, z + s / 2) }; }
  get minSize(): number { return this.h0 / 2 ** this.maxLevels; }
  /** Current (unrefined) leaves in tree order. */
  leaves(): Leaf[] {
    const out: Leaf[] = [];
    const walk = (l: Leaf) => { if (l.kids) l.kids.forEach(walk); else out.push(l); };
    this.roots.forEach(walk);
    return out;
  }
  private collect(x: number, z: number, s: number, into: (l: Leaf) => void): void {
    const t = 1e-12;
    const i0 = Math.max(0, Math.floor((x - t - this.x0) / this.h0)), i1 = Math.min(this.nx - 1, Math.floor((x + s + t - this.x0) / this.h0));
    const j0 = Math.max(0, Math.floor((z - t - this.z0) / this.h0)), j1 = Math.min(this.nz - 1, Math.floor((z + s + t - this.z0) / this.h0));
    const visit = (l: Leaf) => {
      if (l.x > x + s + t || l.x + l.s < x - t || l.z > z + s + t || l.z + l.s < z - t) return;
      if (l.kids) l.kids.forEach(visit); else into(l);
    };
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) visit(this.roots[i * this.nz + j]!);
  }
  /** Leaves whose closed square intersects the closed box. */
  leavesIn(minx: number, minz: number, maxx: number, maxz: number): Leaf[] {
    const out: Leaf[] = [];
    this.collect(minx, minz, Math.max(maxx - minx, maxz - minz), (l) => { if (l.x <= maxx && l.x + l.s >= minx && l.z <= maxz && l.z + l.s >= minz) out.push(l); });
    return out;
  }
  leavesIntersecting(poly: readonly Vec2[]): Leaf[] {
    if (!poly.length) return [];
    const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
    return this.leavesIn(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)).filter((l) => squareIntersectsConvex(l.x, l.z, l.s, poly));
  }
  /** Leaves whose closed squares touch this leaf (corners included). Built once, then maintained incrementally by `refine`. */
  neighbors(leaf: Leaf): readonly Leaf[] {
    if (!this.linked) {
      this.linked = true;
      const all = this.leaves();
      for (const l of all) l.nbrs = [];
      for (const l of all) this.collect(l.x, l.z, l.s, (m) => { if (m.id > l.id) { l.nbrs!.push(m); m.nbrs!.push(l); } });
    }
    return leaf.nbrs!;
  }
  /** Splits a leaf into four and returns them (undefined at the finest level, over budget, or when already split). */
  refine(leaf: Leaf): Leaf[] | undefined {
    if (leaf.kids || leaf.lv >= this.maxLevels || this.live + 3 > this.maxLeaves || this.refines >= Math.min(this.maxRefines, this.limit)) return undefined;
    this.refines++;
    if (!this.linked) this.neighbors(leaf);
    const h = leaf.s / 2;
    const kids = [this.make(leaf.x, leaf.z, h, leaf.lv + 1), this.make(leaf.x + h, leaf.z, h, leaf.lv + 1), this.make(leaf.x, leaf.z + h, h, leaf.lv + 1), this.make(leaf.x + h, leaf.z + h, h, leaf.lv + 1)];
    for (const n of leaf.nbrs!) n.nbrs = n.nbrs!.filter((x) => x !== leaf);
    leaf.nbrs = [];
    leaf.kids = kids;
    this.live += 3;
    for (const k of kids) k.nbrs = [];
    for (const k of kids) this.collect(k.x, k.z, k.s, (m) => { if (m !== k && !k.nbrs!.includes(m)) { k.nbrs!.push(m); if (!m.nbrs!.includes(k)) m.nbrs!.push(k); } });
    return kids;
  }
}
/** Half diagonal of a leaf. */
export const halfDiagonal = (l: Leaf): number => l.s * Math.SQRT1_2;
/** Entirely free at radius r (inner) / possibly containing a free point at radius r (outer). */
export const freeAt = (l: Leaf, r: number, mode: Mode): boolean => mode === 'inner' ? l.c - halfDiagonal(l) >= r : l.c + halfDiagonal(l) >= r;
