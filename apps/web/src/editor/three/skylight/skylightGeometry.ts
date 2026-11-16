import { CEILING_EDGE_THICKNESS, ceilingOpeningWell, type MeshData, type ResolvedCeilingOpening } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';

/**
 * LV-8g-2 (spec §4.2): the pure render helpers of a skylight. Nothing here imports three; `toGeometry` (meshData.ts) turns the results into buffers.
 *
 * Geometry model (spec §4.1 headroom assumption): the ceiling slab is `CEILING_EDGE_THICKNESS` thick, its underside is the ceiling plane at
 * `ceilingHeight`. The slab cut (`cutCeilingForStairwell` given the opening rings) already builds the vertical sides through the slab; this file adds
 * the well ABOVE the slab top: side faces from the slab-top ring (the hole polygon) to the ring at the glass (the hole grown by `splay`), and the
 * glass pane at `ceilingOpeningWell(...).glassY` (ceiling + slab + `wellDepth`). With `wellDepth` 0 the glass is flush with the slab top (no side faces).
 */
export const SKYLIGHT_SLAB_THICKNESS = CEILING_EDGE_THICKNESS;
/** Below this well height (m) the shaft has no side faces and the glass lies on the hole polygon. */
export const SKYLIGHT_MIN_WELL = 1e-3;

/** The hole polygons of the openings, in opening order (the rings handed to the slab cut). */
export const skylightRings = (openings: readonly ResolvedCeilingOpening[]): Vec2[][] => openings.map((o) => o.polygon.map(([x, z]) => [x, z] as Vec2));

/**
 * The rings the ceiling cut (`cutCeilingForStairwell`) receives. A stairwell ring and a recessed-spot hole cannot share a plane (the engine cut is
 * all-or-nothing, spec §4.2.2): with any recess hole the stair rings are left out and the dev warning fires; the skylight rings are always cut.
 * Without a skylight the result holds the stair rings only, exactly what the shell cut before 8g.
 */
export function ceilingCutRings(
  stairRings: readonly (readonly Vec2[])[],
  openingRings: readonly (readonly Vec2[])[],
  recessHoleCount: number,
): { rings: (readonly Vec2[])[]; stairLeftUncut: boolean } {
  const stair = recessHoleCount > 0 ? [] : stairRings;
  return { rings: [...stair, ...openingRings], stairLeftUncut: recessHoleCount > 0 && stairRings.length > 0 };
}

class MeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];
  /** A planar quad (or the degenerate triangle) `a b c d`, normal flipped to point at `toward` (xz). */
  quad(a: number[], b: number[], c: number[], d: number[], toward?: Vec2, up = false): void {
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [d[0]! - a[0]!, d[1]! - a[1]!, d[2]! - a[2]!];
    let n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    let len = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (len < 1e-12) {
      // a splayed trapezoid's first edge pair can be collinear only when degenerate: use the opposite corner
      const w = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
      len = Math.hypot(n[0]!, n[1]!, n[2]!);
      if (len < 1e-12) return;
    }
    n = n.map((x) => x / len);
    if (up) n = [0, 1, 0];
    else if (toward) {
      const cx = (a[0]! + b[0]! + c[0]! + d[0]!) / 4;
      const cz = (a[2]! + b[2]! + c[2]! + d[2]!) / 4;
      if (n[0]! * (toward[0] - cx) + n[2]! * (toward[1] - cz) < 0) n = n.map((x) => -x);
    }
    const base = this.positions.length / 3;
    for (const p of [a, b, c, d]) {
      this.positions.push(p[0]!, p[1]!, p[2]!);
      this.normals.push(n[0]!, n[1]!, n[2]!);
      this.uvs.push(p[0]! + p[2]!, p[1]!);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  build(): MeshData | null {
    if (this.indices.length === 0) return null;
    return { positions: new Float32Array(this.positions), normals: new Float32Array(this.normals), uvs: new Float32Array(this.uvs), indices: new Uint32Array(this.indices) };
  }
}

export interface SkylightMeshes {
  /** The shaft's side faces (opaque, ceiling finish), all openings merged; null when no opening has a well height. */
  wells: MeshData | null;
  /** The glass panes, all openings merged; null without openings. */
  glass: MeshData | null;
}

/** Number of side faces of one well: 0 for a flush glass, else one per edge of the hole polygon (4 for a rectangle). */
export const wellFaceCount = (o: Pick<ResolvedCeilingOpening, 'wellDepth' | 'polygon'>): number => (o.wellDepth >= SKYLIGHT_MIN_WELL ? o.polygon.length : 0);

/** Pure: the well side faces and glass panes of every opening (room metres, world y). A room without openings returns `{ wells: null, glass: null }`. */
export function skylightMeshes(room: Pick<RoomDocument, 'ceilingHeight'>, openings: readonly ResolvedCeilingOpening[]): SkylightMeshes {
  if (openings.length === 0) return { wells: null, glass: null };
  const wells = new MeshBuilder();
  const glass = new MeshBuilder();
  for (const o of openings) {
    const w = ceilingOpeningWell(room, o, SKYLIGHT_SLAB_THICKNESS);
    const slabTopY = w.bottomY + SKYLIGHT_SLAB_THICKNESS;
    const centre: Vec2 = [o.x, o.z];
    const hasWell = o.wellDepth >= SKYLIGHT_MIN_WELL;
    if (hasWell) {
      const n = w.bottom.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const [ax, az] = w.bottom[i]!;
        const [bx, bz] = w.bottom[j]!;
        const [cx, cz] = w.top[j]!;
        const [dx, dz] = w.top[i]!;
        wells.quad([ax, slabTopY, az], [bx, slabTopY, bz], [cx, w.glassY, cz], [dx, w.glassY, dz], centre);
      }
    }
    const ring = hasWell ? w.top : w.bottom;
    // The glass faces up (the pane is double-sided in the material).
    const g = ring.map(([x, z]) => [x, w.glassY, z]);
    glass.quad(g[0]!, g[1]!, g[2]!, g[3]!, undefined, true);
  }
  return { wells: wells.build(), glass: glass.build() };
}
