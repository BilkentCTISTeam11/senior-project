import type { Vec2 } from '@keyif/scene-schema';
import { signedArea } from './polygon';
import type { StairFlight, StairInput, StairLayout } from './stairs';

/**
 * P3-6h h1.1: where the outer sides of a stair stand against a wall. Pure; home frame (x, z in metres).
 *
 * The sides that can touch a wall are sampled every `WALL_CONTACT_STEP` (5 cm): the left and the right edge of each
 * flight (at the full stair width, along the nosing line), the outer boundary of the winders (the chain the railing code
 * uses) and the outline of a flat MID landing. A sample is "on wall" when it is within `WALL_CONTACT_TOLERANCE` of a wall
 * segment, the wall faces the side (`dot(inward normal of the wall, outward direction of the side) < -0.9`; a wall that
 * runs across the side does not count) and the sample is not inside a gap of the wall (a door). Runs of samples are merged
 * across gaps shorter than `WALL_CONTACT_MIN_GAP` and runs shorter than `WALL_CONTACT_MIN_RUN` are dropped.
 *
 * The walls are plain faces: use `stairContactWalls` to turn placed rooms (home-frame polygon, either winding, plus the
 * door openings) into faces. Radial stairs (spiral, helical) have no contact (all lists empty).
 *
 * "left" / "right" are the left / right of each flight's walking direction (the same convention as `wallSide`).
 */
export const WALL_CONTACT_TOLERANCE = 0.09;
export const WALL_CONTACT_STEP = 0.05;
export const WALL_CONTACT_MIN_GAP = 0.25;
export const WALL_CONTACT_MIN_RUN = 0.3;
const FACING = -0.9;
const EPS = 1e-9;

/** One inner wall face. `inward` is the unit normal pointing into the room (toward the stair). `gaps` are door ranges, metres from `a` along the wall. */
export interface StairContactWall {
  a: Vec2;
  b: Vec2;
  inward: Vec2;
  /** P3-6m: the room (space) the face belongs to. */
  spaceId?: string;
  /** P3-6m: the wall index of the room's wall mesh (`extrudeRoom`, counter-clockwise polygon); absent for a face without a room. */
  wallIndex?: number;
  /** P3-6m: true when the mesh wall runs from `b` to `a` (a clockwise polygon), so `u` of the mesh is `length - t`. */
  reversed?: boolean;
  gaps?: readonly (readonly [number, number])[];
}

export interface StairContactRoom {
  /** P3-6m: carried onto the faces (`StairContactWall.spaceId`). */
  spaceId?: string;
  /** The room's floor polygon in the home frame, in its stored vertex order (an opening's `wallIndex` is the edge wallIndex to wallIndex + 1). */
  polygon: readonly Vec2[];
  /** Outer-wall openings (doors, windows): edge index, offset from the edge start, width. Their range carries no contact. */
  openings?: readonly { wallIndex: number; offset: number; width: number }[];
}

/** Inner wall faces of rooms; the inward normal comes from the signed area, so clockwise and counter-clockwise polygons both work. */
export function stairContactWalls(rooms: readonly StairContactRoom[]): StairContactWall[] {
  const out: StairContactWall[] = [];
  for (const room of rooms) {
    const poly = room.polygon;
    const n = poly.length;
    if (n < 3) continue;
    const ccw = signedArea(poly) > 0;
    for (let i = 0; i < n; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % n]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!(len > EPS)) continue;
      const dx = (b[0] - a[0]) / len;
      const dz = (b[1] - a[1]) / len;
      const inward: Vec2 = ccw ? [-dz, dx] : [dz, -dx];
      const gaps = (room.openings ?? []).filter((o) => o.wallIndex === i).map((o): [number, number] => [o.offset, o.offset + o.width]);
      out.push({
        a: [a[0], a[1]],
        b: [b[0], b[1]],
        inward,
        ...(room.spaceId !== undefined ? { spaceId: room.spaceId, wallIndex: ccw ? i : (n - 2 - i + n) % n, reversed: !ccw } : {}),
        ...(gaps.length > 0 ? { gaps } : {}),
      });
    }
  }
  return out;
}

/** A stretch of a stair side against a wall: a polyline along the stair edge (walking order) with the walking surface at each vertex. */
/** P3-6m: the part of a room's wall mesh a range stands against: `u` metres from the mesh wall's start. */
export interface StairWallSpan {
  spaceId: string;
  wallIndex: number;
  u0: number;
  u1: number;
}
export interface StairWallRange {
  /** P3-6m: the room walls (index, extent along them) this range stands against; absent when the faces carry no room. */
  spans?: StairWallSpan[];
  pts: Vec2[];
  /** Walking surface height at each point. */
  surface: number[];
  /** Unit plan direction from the stair toward the wall, one per segment (`pts.length - 1`). */
  outward: Vec2[];
  length: number;
}
export interface StairWallContact {
  /** Per flight (same order as `layout.flights`). */
  flights: { left: StairWallRange[]; right: StairWallRange[] }[];
  /** Along the outer boundary of the winders. */
  winders: StairWallRange[];
  /** Along the outline of a flat MID landing. */
  landings: StairWallRange[];
  /** True when any range exists. */
  any: boolean;
}

/** Every range of a contact, flat. */
export function stairWallRanges(c: StairWallContact): StairWallRange[] {
  return [...c.flights.flatMap((f) => [...f.left, ...f.right]), ...c.winders, ...c.landings];
}

const dot2 = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
export const leftOfFlight = (f: StairFlight): Vec2 => [f.dir[1], -f.dir[0]];
export const flightPoint = (f: StairFlight, u: number, lat: number): Vec2 => [f.start[0] + u * f.dir[0] + lat * f.perp[0], f.start[1] + u * f.dir[1] + lat * f.perp[1]];
const EPS_LINE = 1e-9;

/** Nosing line of a flight: (distance along, tread surface y) per riser top, plus the ends of flats. */
export function flightNosingLine(f: StairFlight, nosing: number): { u: number; y: number }[] {
  const nos = f.treads.length > 0 ? nosing : 0;
  const items: { u: number; y: number; order: number }[] = f.risers.map((r) => ({ u: r.u - nos, y: r.y1, order: r.u }));
  for (let k = 1; k < f.profile.length; k++) {
    const a = f.profile[k - 1]!;
    const b = f.profile[k]!;
    if (Math.abs(a.y - b.y) < EPS_LINE && Math.abs(a.u1 - b.u0) < EPS_LINE) {
      items.push({ u: b.u0, y: b.y, order: b.u0 + 1e-7 }, { u: b.u1 - nos, y: b.y, order: b.u1 - 1e-7 });
    }
  }
  return items.sort((p, q) => p.order - q.order);
}

/** The outer boundary of the winders as the railing code walks it: [point, surface]; the last point of each winder takes the next winder's height (the rail ramps there). */
export function winderOuterChain(layout: StairLayout): { q: Vec2; s: number; corner: boolean }[] {
  const ws = layout.winders;
  const f2 = layout.flights[1];
  if (ws.length === 0 || !f2) return [];
  const raw: { q: Vec2; s: number; corner: boolean }[] = [];
  ws.forEach((wd, j) => {
    wd.outer.forEach((q, k) => {
      if (k === 0 && j > 0) return; // the same point as the previous winder's last
      const last = k === wd.outer.length - 1;
      if (last) raw.push({ q, s: j + 1 < ws.length ? ws[j + 1]!.y : f2.risers[0]!.y1, corner: false });
      else raw.push({ q, s: wd.y, corner: k > 0 });
    });
  });
  return raw;
}

interface SamplePath {
  pts: Vec2[];
  surface: number[];
  outward: Vec2[];
  closed: boolean;
}

const segDist = (p: Vec2, a: Vec2, b: Vec2): { d: number; t: number } => {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return { d: Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz)), t: t * Math.sqrt(l2) };
};

function onWall(p: Vec2, outward: Vec2, walls: readonly StairContactWall[]): boolean {
  for (const w of walls) {
    if (dot2(w.inward, outward) >= FACING) continue;
    const { d, t } = segDist(p, w.a, w.b);
    if (d > WALL_CONTACT_TOLERANCE) continue;
    if (w.gaps?.some((g) => t > g[0] + EPS && t < g[1] - EPS)) continue;
    return true;
  }
  return false;
}

/** Builds a path without repeated points (a repeated point keeps the later surface). */
function samplePath(pts: readonly Vec2[], surface: readonly number[], outward: (a: Vec2, b: Vec2) => Vec2, closed: boolean): SamplePath | null {
  const p: Vec2[] = [];
  const s: number[] = [];
  pts.forEach((q, i) => {
    const last = p[p.length - 1];
    if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) < 1e-9) {
      s[s.length - 1] = surface[i]!;
      return;
    }
    p.push(q);
    s.push(surface[i]!);
  });
  if (closed && p.length > 1 && Math.hypot(p[0]![0] - p[p.length - 1]![0], p[0]![1] - p[p.length - 1]![1]) < 1e-9) {
    p.pop();
    s.pop();
  }
  const n = p.length;
  if (n < 2) return null;
  const segs = closed ? n : n - 1;
  const out: Vec2[] = [];
  for (let i = 0; i < segs; i++) out.push(outward(p[i]!, p[(i + 1) % n]!));
  return { pts: closed ? [...p, p[0]!] : p, surface: closed ? [...s, s[0]!] : s, outward: out, closed };
}

function rangesOf(path: SamplePath, walls: readonly StairContactWall[]): StairWallRange[] {
  const { pts, surface, outward } = path;
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const total = cum[cum.length - 1]!;
  if (!(total > EPS)) return [];
  const at = (sPos: number): { p: Vec2; y: number; seg: number } => {
    let i = 0;
    while (i < pts.length - 2 && cum[i + 1]! < sPos - EPS) i++;
    const len = cum[i + 1]! - cum[i]!;
    const t = len < EPS ? 0 : Math.min(1, Math.max(0, (sPos - cum[i]!) / len));
    const a = pts[i]!;
    const b = pts[i + 1]!;
    return { p: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], y: surface[i]! + t * (surface[i + 1]! - surface[i]!), seg: i };
  };
  // Sample positions: every step, and the end (closed loops: the end is the start again, left out).
  const ss: number[] = [];
  for (let k = 0; k * WALL_CONTACT_STEP < total - EPS; k++) ss.push(k * WALL_CONTACT_STEP);
  if (!path.closed) ss.push(total);
  const on = ss.map((sPos) => {
    const q = at(sPos);
    return onWall(q.p, outward[q.seg]!, walls);
  });
  // Runs of on-samples: [first s, last s].
  let runs: [number, number][] = [];
  for (let k = 0; k < ss.length; k++) {
    if (!on[k]) continue;
    const last = runs[runs.length - 1];
    if (last && k > 0 && on[k - 1]) last[1] = ss[k]!;
    else runs.push([ss[k]!, ss[k]!]);
  }
  // Merge across short gaps (a closed loop also across the start).
  const merged: [number, number][] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] < WALL_CONTACT_MIN_GAP - EPS) last[1] = r[1];
    else merged.push([r[0], r[1]]);
  }
  runs = merged;
  if (path.closed && runs.length > 1) {
    const first = runs[0]!;
    const last = runs[runs.length - 1]!;
    if (first[0] + total - last[1] < WALL_CONTACT_MIN_GAP - EPS) {
      last[1] = first[1] + total;
      runs.shift();
    }
  }
  const out: StairWallRange[] = [];
  for (const [s0, s1] of runs) {
    if (s1 - s0 < WALL_CONTACT_MIN_RUN - EPS) continue;
    const range = extract(path, cum, total, s0, s1);
    const spans = spansOf(range, walls);
    if (spans.length > 0) range.spans = spans;
    out.push(range);
  }
  return out;
}

/** P3-6m: which room walls (and where along them) a range stands against; the same facing / tolerance / door-gap rule as `onWall`. */
function spansOf(range: StairWallRange, walls: readonly StairContactWall[]): StairWallSpan[] {
  const acc = new Map<string, StairWallSpan>();
  const visit = (p: Vec2, outward: Vec2): void => {
    let best: { w: StairContactWall; d: number; t: number } | null = null;
    for (const w of walls) {
      if (w.wallIndex === undefined || w.spaceId === undefined || dot2(w.inward, outward) >= FACING) continue;
      const { d, t } = segDist(p, w.a, w.b);
      if (d > WALL_CONTACT_TOLERANCE) continue;
      if (w.gaps?.some((g) => t > g[0] + EPS && t < g[1] - EPS)) continue;
      if (!best || d < best.d) best = { w, d, t };
    }
    if (!best) return;
    const { w, t } = best;
    const u = w.reversed ? Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) - t : t;
    const key = `${w.spaceId}:${w.wallIndex}`;
    const cur = acc.get(key);
    if (cur) {
      cur.u0 = Math.min(cur.u0, u);
      cur.u1 = Math.max(cur.u1, u);
    } else acc.set(key, { spaceId: w.spaceId!, wallIndex: w.wallIndex!, u0: u, u1: u });
  };
  for (let i = 0; i + 1 < range.pts.length; i++) {
    const a = range.pts[i]!;
    const b = range.pts[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / WALL_CONTACT_STEP));
    for (let k = 0; k <= n; k++) visit([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n], range.outward[i]!);
  }
  return [...acc.values()];
}

function extract(path: SamplePath, cum: number[], total: number, s0: number, s1: number): StairWallRange {
  const { pts, surface, outward } = path;
  const interp = (sPos: number): { p: Vec2; y: number; seg: number } => {
    const wrapped = path.closed ? ((sPos % total) + total) % total : sPos;
    let i = 0;
    while (i < pts.length - 2 && cum[i + 1]! < wrapped - EPS) i++;
    const len = cum[i + 1]! - cum[i]!;
    const t = len < EPS ? 0 : Math.min(1, Math.max(0, (wrapped - cum[i]!) / len));
    const a = pts[i]!;
    const b = pts[i + 1]!;
    return { p: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], y: surface[i]! + t * (surface[i + 1]! - surface[i]!), seg: i };
  };
  const outPts: Vec2[] = [];
  const outSurf: number[] = [];
  const outDir: Vec2[] = [];
  const push = (p: Vec2, y: number) => {
    const last = outPts[outPts.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 1e-9) return;
    outPts.push(p);
    outSurf.push(y);
  };
  const first = interp(s0);
  push(first.p, first.y);
  // Interior vertices (one extra lap for a loop that wraps past its start).
  const laps = path.closed ? [0, total] : [0];
  const verts: { s: number; i: number }[] = [];
  for (const lap of laps) for (let i = 1; i < pts.length - 1; i++) verts.push({ s: cum[i]! + lap, i });
  if (path.closed) verts.push({ s: total, i: 0 });
  for (const v of verts.sort((a, b) => a.s - b.s)) if (v.s > s0 + 1e-7 && v.s < s1 - 1e-7) push(pts[v.i]!, surface[v.i]!);
  const end = interp(s1);
  push(end.p, end.y);
  for (let k = 0; k + 1 < outPts.length; k++) {
    const mid: Vec2 = [(outPts[k]![0] + outPts[k + 1]![0]) / 2, (outPts[k]![1] + outPts[k + 1]![1]) / 2];
    // The segment of the path the middle lies on.
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      const d = segDist(mid, pts[i]!, pts[i + 1]!).d;
      if (d < bd - 1e-9) {
        bd = d;
        best = i;
      }
    }
    outDir.push(outward[best]!);
  }
  return { pts: outPts, surface: outSurf, outward: outDir, length: s1 - s0 };
}

/** Wall contact of a linear stair. `walls` are the inner faces of the rooms on the stair's lower level (and any level strictly between the two). */
export function stairWallContact(layout: StairLayout, params: Pick<StairInput, 'width' | 'nosing'>, walls: readonly StairContactWall[]): StairWallContact {
  const empty: StairWallContact = { flights: layout.flights.map(() => ({ left: [], right: [] })), winders: [], landings: [], any: false };
  if (layout.radial || walls.length === 0) return layout.radial ? { flights: [], winders: [], landings: [], any: false } : empty;
  const hw = params.width / 2;
  const nosing = params.nosing ?? 0;
  const out = empty;

  layout.flights.forEach((f, fi) => {
    const line = flightNosingLine(f, nosing);
    if (line.length < 2) return;
    const lft = leftOfFlight(f);
    const sgnLeft = dot2(lft, f.perp) > 0 ? 1 : -1;
    for (const side of ['left', 'right'] as const) {
      const sgn = side === 'left' ? sgnLeft : -sgnLeft;
      const dir: Vec2 = side === 'left' ? lft : [-lft[0], -lft[1]];
      const sp = samplePath(
        line.map((q) => flightPoint(f, q.u, sgn * hw)),
        line.map((q) => q.y),
        () => dir,
        false,
      );
      if (sp) out.flights[fi]![side].push(...rangesOf(sp, walls));
    }
  });

  const chain = winderOuterChain(layout);
  if (chain.length >= 2) {
    const pivot = layout.winders[0]!.pivot;
    const sp = samplePath(
      chain.map((e) => e.q),
      chain.map((e) => e.s),
      (a, b) => {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const n: Vec2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
        return dot2(n, [pivot[0] - a[0], pivot[1] - a[1]]) > 0 ? [-n[0], -n[1]] : n;
      },
      false,
    );
    if (sp) out.winders.push(...rangesOf(sp, walls));
  }

  for (const l of layout.landings) {
    if (l.kind !== 'MID' || l.polygon.length < 3) continue;
    const ccw = signedArea(l.polygon) > 0;
    const sp = samplePath(
      l.polygon,
      l.polygon.map(() => l.y),
      (a, b) => {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const dx = (b[0] - a[0]) / len;
        const dz = (b[1] - a[1]) / len;
        return ccw ? [dz, -dx] : [-dz, dx];
      },
      true,
    );
    if (sp) out.landings.push(...rangesOf(sp, walls));
  }

  out.any = stairWallRanges(out).length > 0;
  return out;
}

/** True when a plan point lies within `tol` of any range's polyline. */
export function nearWallContact(c: StairWallContact, p: Vec2, tol = 0.06): boolean {
  for (const r of stairWallRanges(c)) for (let i = 0; i + 1 < r.pts.length; i++) if (segDist(p, r.pts[i]!, r.pts[i + 1]!).d <= tol) return true;
  return false;
}
