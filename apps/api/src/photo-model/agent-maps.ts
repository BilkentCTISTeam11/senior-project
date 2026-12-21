/**
 * OC-30 step 5 (`sc-5b`): six orthographic depth-and-part maps of a build (front, back, left, right, top, bottom), what the
 * attributes of `agent-readings.ts` are read from. Glass is a surface here (a door's pane is its face). Bounded in pixel tests
 * and in wall clock: past either, null. Axes are the script's (mm, X width, Y depth with the front at −y, Z up). Pure: no I/O.
 */
import type { PartMesh } from './agent-thickness';

export type MapSide = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
/** The maps' longer side, px, over the build's longest extent. */
export const MAP_PX = 768;
export const MAP_MAX_PIXEL_TESTS = 60_000_000;
/**
 * A backstop only (code review: at 1.5 s a loaded API gave no reading where a quiet one did): `MAP_MAX_PIXEL_TESTS` is the bound
 * that counts, and it does not depend on the machine's load.
 */
export const MAP_BUDGET_MS = 4_000;

/** For each side: the axis across (u), the axis up (v), the axis looked along (d) and whether the nearest surface has the smallest d. */
const SIDES: Record<MapSide, { u: 0 | 1; v: 1 | 2; d: 0 | 1 | 2; low: boolean }> = {
  front: { u: 0, v: 2, d: 1, low: true }, back: { u: 0, v: 2, d: 1, low: false }, left: { u: 1, v: 2, d: 0, low: true }, right: { u: 1, v: 2, d: 0, low: false },
  top: { u: 0, v: 1, d: 2, low: false }, bottom: { u: 0, v: 1, d: 2, low: true },
};

export interface SideMap {
  side: MapSide;
  w: number;
  h: number;
  /** mm a pixel; pixel (i, j) is centred at u0 + (i + 0.5)·px, v0 + (j + 0.5)·px (v goes up). */
  px: number;
  u0: number;
  v0: number;
  /** The world coordinate along the looked axis of the surface seen; NaN where nothing is. */
  at: Float32Array;
  /** The part seen (its index in the meshes given), −1 where nothing is. */
  id: Int16Array;
}
export type BuildMaps = Record<MapSide, SideMap>;

function drawSide(side: MapSide, meshes: readonly PartMesh[], lo: readonly number[], hi: readonly number[], px: number, budget: { tests: number; deadline: number }): SideMap | null {
  const { u, v, d, low } = SIDES[side];
  const w = Math.max(1, Math.ceil((hi[u]! - lo[u]!) / px)), h = Math.max(1, Math.ceil((hi[v]! - lo[v]!) / px));
  const at = new Float32Array(w * h).fill(NaN);
  const id = new Int16Array(w * h).fill(-1);
  for (const [k, mesh] of meshes.entries()) {
    const t = mesh.tri;
    for (let i = 0; i < t.length; i += 9) {
      if ((i & 0x7ff) === 0 && Date.now() > budget.deadline) return null;
      const ax = (t[i + u]! - lo[u]!) / px, ay = (t[i + v]! - lo[v]!) / px, bx = (t[i + 3 + u]! - lo[u]!) / px, by = (t[i + 3 + v]! - lo[v]!) / px;
      const cx = (t[i + 6 + u]! - lo[u]!) / px, cy = (t[i + 6 + v]! - lo[v]!) / px;
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (!(Math.abs(area) > 1e-9)) continue;
      const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), y1 = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
      for (let y = y0; y <= y1; y++) {
        const qy = y + 0.5;
        let s0 = Infinity, s1 = -Infinity;
        for (const [px0, py0, px1, py1] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]] as const) {
          if ((py0 - qy) * (py1 - qy) > 0 || py0 === py1) continue;
          const x = px0 + ((qy - py0) / (py1 - py0)) * (px1 - px0);
          s0 = Math.min(s0, x); s1 = Math.max(s1, x);
        }
        if (!(s1 >= s0)) continue;
        const x0 = Math.max(0, Math.ceil(s0 - 0.5)), x1 = Math.min(w - 1, Math.floor(s1 - 0.5));
        if (x1 < x0) continue;
        budget.tests += x1 - x0 + 1;
        if (budget.tests > MAP_MAX_PIXEL_TESTS) return null;
        for (let x = x0; x <= x1; x++) {
          const qx = x + 0.5;
          const l0 = ((bx - qx) * (cy - qy) - (by - qy) * (cx - qx)) / area, l1 = ((cx - qx) * (ay - qy) - (cy - qy) * (ax - qx)) / area;
          const value = l0 * t[i + d]! + l1 * t[i + 3 + d]! + (1 - l0 - l1) * t[i + 6 + d]!;
          const cell = y * w + x, seen = at[cell]!;
          if (Number.isNaN(seen) || (low ? value < seen : value > seen)) { at[cell] = value; id[cell] = k; }
        }
      }
    }
  }
  return { side, w, h, px, u0: lo[u]!, v0: lo[v]!, at, id };
}

/** The six maps of a build; null past a bound or for an empty build. */
export function buildMaps(meshes: readonly PartMesh[], budgetMs = MAP_BUDGET_MS): BuildMaps | null {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, mesh.min[k]!); hi[k] = Math.max(hi[k]!, mesh.max[k]!); }
  const longest = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  if (!(longest > 0) || !Number.isFinite(longest) || meshes.length > 30_000) return null;
  const budget = { tests: 0, deadline: Date.now() + budgetMs };
  const out: Partial<BuildMaps> = {};
  for (const side of Object.keys(SIDES) as MapSide[]) {
    const map = drawSide(side, meshes, lo, hi, longest / MAP_PX, budget);
    if (!map) return null;
    out[side] = map;
  }
  return out as BuildMaps;
}

/** One pixel by world position: its surface coordinate and part, NaN and −1 outside or where nothing is. */
export function mapAt(map: SideMap, u: number, v: number): { at: number; id: number } {
  const i = Math.floor((u - map.u0) / map.px), j = Math.floor((v - map.v0) / map.px);
  if (i < 0 || j < 0 || i >= map.w || j >= map.h) return { at: NaN, id: -1 };
  return { at: map.at[j * map.w + i]!, id: map.id[j * map.w + i]! };
}

/** A line of a map: positions along it (mm), the depth away from the viewer (mm, NaN where nothing is) and the part seen. */
export interface MapLine { pos: number[]; depth: number[]; id: number[] }
export function mapLine(map: SideMap, along: 'u' | 'v', fixed: number, from: number, to: number): MapLine {
  const sign = SIDES[map.side].low ? 1 : -1;
  const out: MapLine = { pos: [], depth: [], id: [] };
  const origin = along === 'u' ? map.u0 : map.v0, count = along === 'u' ? map.w : map.h;
  for (let n = 0; n < count; n++) {
    const p = origin + (n + 0.5) * map.px;
    if (p < from || p > to) continue;
    const { at, id } = along === 'u' ? mapAt(map, p, fixed) : mapAt(map, fixed, p);
    out.pos.push(p); out.depth.push(sign * at); out.id.push(id);
  }
  return out;
}
