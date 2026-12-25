import pc from 'polygon-clipping';

/**
 * Union, difference and intersection of polygons, robust against nearly equal edges. The only module of the engine that may import
 * `polygon-clipping`; it has the same calls and the same shapes, so a caller uses it in the library's place.
 *
 * Rooms that share a wall have the same edge twice, and once each room is turned by its own scan frame the two copies differ in the last
 * digits. The library compares such edges exactly, and its result can then have a line that runs out and back, lack a piece, or be an error.
 *
 * - No corner of the input is near another corner or an edge without being exactly on it, and no edge is almost along an axis: the library's
 *   result, unchanged.
 * - The only such differences are float noise along an axis (`NOISE`): the coordinates are made equal, and the library runs once on that,
 *   so its numbers can differ from those of the input as given in the last digits.
 * - Otherwise the operation is computed twice: on the input as given, and on the input with near-equal corners and edges joined (a grid of
 *   one micrometre). Where both describe the same rings (area and perimeter) the result of the input as given is returned; where they do not,
 *   the result of the joined input, in which corners of the input keep their coordinates and only new corners are on the grid.
 *
 * An error of the library on the input as given is answered from the joined input too. When both fail that error is thrown, and the callers'
 * fallbacks apply.
 */

type Pair = [number, number];
type Ring = Pair[];
type Polygon = Ring[];
type MultiPolygon = Polygon[];
type Geom = Polygon | MultiPolygon;
type Operation = 'union' | 'difference' | 'intersection';

/** Grid steps per metre: micrometres. */
const GRID = 1e6;
/** Corners this near (grid steps, per axis) are one corner; a corner this near to an edge becomes a corner of that edge. */
const JOIN = 2;
/** Side of a search cell (grid steps); at least `JOIN`, so the neighbours of a corner are in its cell or the eight around it. */
const CELL = 8;
/** A corner within this distance (m) of the straight line between its neighbours carries no shape: the joining leaves corners up to 1 grid step off. */
const STRAIGHT = 1.5e-6;
/** Coordinates of one axis this near (m) differ by float noise only. */
const NOISE = 1e-12;
/** Two rings are the same when their perimeters differ by at most this (m): a line that runs out and back makes a ring longer. */
const SAME_LENGTH = 1e-4;
/** And their areas by at most this per metre of perimeter (m2): what moving the edges by a few micrometres can change. */
const SAME_AREA = 5e-6;

const isMulti = (g: Geom): g is MultiPolygon => Array.isArray(g[0]?.[0]?.[0]);
const polygonsOf = (g: Geom): MultiPolygon => (g.length === 0 ? [] : isMulti(g) ? g : [g as Polygon]);

interface Joined {
  /** The geometries in whole grid steps; rings closed, rings without an area left out. */
  geoms: MultiPolygon[];
  /** Corners that are not the same but near, a corner beside an edge, or an edge almost along an axis. */
  near: boolean;
  /** A point of a result on the joined input, in metres: the input coordinates of a corner of the input, else the grid point. */
  inMetres: (p: Pair) => Pair;
}

/** The input with near-equal corners joined and corners lying on an edge added to it. Null when a coordinate is not finite. */
export function joinNearEdges(geoms: readonly Geom[]): Joined | null {
  interface Corner { at: Pair; origin: Pair }
  const corners: Corner[] = [];
  const cells = new Map<number, Corner[]>();
  // Unique while a coordinate stays under about 500 km; beyond it cells only share a list, and the distance test decides.
  const cellKey = (cx: number, cz: number) => cx * 67108864 + cz;
  let finite = true, near = false;
  const cornerAt = (p: Pair): Corner => {
    const x = Math.round(p[0] * GRID) + 0, z = Math.round(p[1] * GRID) + 0;
    if (!Number.isFinite(x) || !Number.isFinite(z)) finite = false;
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const cell = cells.get(cellKey(cx + i, cz + j));
        if (!cell) continue;
        for (const q of cell) {
          if (Math.abs(q.at[0] - x) > JOIN || Math.abs(q.at[1] - z) > JOIN) continue;
          if (q.origin[0] !== p[0] || q.origin[1] !== p[1]) near = true;
          return q;
        }
      }
    }
    const corner: Corner = { at: [x, z], origin: [p[0], p[1]] };
    corners.push(corner);
    const key = cellKey(cx, cz);
    const cell = cells.get(key);
    if (cell) cell.push(corner);
    else cells.set(key, [corner]);
    return corner;
  };
  // Every ring as references to the shared corners, open.
  const joined = geoms.map((g) => polygonsOf(g).map((poly) => poly.map((ring) => {
    const out: Corner[] = [];
    for (const p of ring) {
      const c = cornerAt(p);
      if (out[out.length - 1] !== c) out.push(c);
    }
    while (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
    return out;
  })));
  if (!finite) return null;

  const byX = [...corners].sort((p, q) => p.at[0] - q.at[0]);
  /** The first place in `byX` with an x of at least `x`. */
  const from = (x: number): number => {
    let lo = 0, hi = byX.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byX[mid]!.at[0] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const withCornersOnEdges = (ring: readonly Corner[]): Ring => {
    const out: Ring = [];
    ring.forEach((ca, i) => {
      const cb = ring[(i + 1) % ring.length]!;
      const a = ca.at, b = cb.at;
      out.push([a[0], a[1]]);
      const dx = b[0] - a[0], dz = b[1] - a[1];
      // An edge almost along an axis: the library can lose it, whatever is beside it.
      if ((Math.abs(dx) <= JOIN && ca.origin[0] !== cb.origin[0]) || (Math.abs(dz) <= JOIN && ca.origin[1] !== cb.origin[1])) near = true;
      const length = Math.hypot(dx, dz);
      const x1 = Math.max(a[0], b[0]) + JOIN, z0 = Math.min(a[1], b[1]) - JOIN, z1 = Math.max(a[1], b[1]) + JOIN;
      const on: { at: number; corner: Corner }[] = [];
      for (let k = from(Math.min(a[0], b[0]) - JOIN); k < byX.length; k++) {
        const c = byX[k]!, p = c.at;
        if (p[0] > x1) break;
        if (p[1] < z0 || p[1] > z1 || c === ca || c === cb) continue;
        const at = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (length * length);
        if (at > 0 && at < 1 && Math.abs((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / length <= JOIN) on.push({ at, corner: c });
      }
      if (on.length === 0) return;
      on.sort((p, q) => p.at - q.at);
      for (const { corner } of on) {
        out.push([corner.at[0], corner.at[1]]);
        // Exactly on it only when the edge runs along an axis and the corner has the same coordinate; anything else counts as near.
        const exact = [0, 1].some((k) => ca.origin[k] === cb.origin[k] && corner.origin[k] === ca.origin[k]);
        if (!exact) near = true;
      }
    });
    out.push([out[0]![0], out[0]![1]]);
    return out;
  };
  const result = joined.map((g) => g
    .map((poly) => (poly[0] && poly[0].length >= 3 ? poly.filter((r) => r.length >= 3) : []).map(withCornersOnEdges))
    .filter((poly) => poly.length > 0));
  let origins: Map<string, Pair> | null = null;
  const inMetres = ([x, z]: Pair): Pair => {
    origins ??= new Map(corners.map((c) => [`${c.at[0]},${c.at[1]}`, c.origin]));
    const corner = origins.get(`${x},${z}`);
    return corner ? [corner[0], corner[1]] : [x / GRID, z / GRID];
  };
  return { geoms: result, near, inMetres };
}

const offLine = (p: Pair, a: Pair, b: Pair): number => {
  const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
  return l < 1e-12 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / l;
};
const between = (p: Pair, a: Pair, b: Pair): boolean => {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  return (p[0] - a[0]) * dx + (p[1] - a[1]) * dz > 0 && (b[0] - p[0]) * dx + (b[1] - p[1]) * dz > 0;
};

/**
 * A closed ring without the corners that lie on the straight line between the corners kept beside them (`STRAIGHT`; every corner left out
 * is measured against the final edge). It starts at the first kept corner of the input: `simplifyRing` depends on where a ring starts.
 */
export function straighten(closed: Ring): Ring {
  const ring = closed.slice(0, -1);
  const n = ring.length;
  if (n < 4) return closed;
  const at = (i: number): Pair => ring[((i % n) + n) % n]!;
  // Walk from the corner that is farthest off its neighbours' line: it stays for certain.
  let start = 0, farthest = -1;
  for (let i = 0; i < n; i++) {
    const d = offLine(at(i), at(i - 1), at(i + 1));
    if (d > farthest) {
      farthest = d;
      start = i;
    }
  }
  const kept: number[] = [start];
  for (let from = start; from < start + n; ) {
    let to = from + 1;
    while (to < start + n) {
      const a = at(from), b = at(to + 1);
      let straight = true;
      for (let k = from + 1; k <= to && straight; k++) straight = offLine(at(k), a, b) <= STRAIGHT && between(at(k), a, b);
      if (!straight) break;
      to++;
    }
    if (to < start + n) kept.push(to % n);
    from = to;
  }
  if (kept.length < 3) return closed;
  const out = kept.sort((a, b) => a - b).map((i) => ring[i]!);
  return [...out, out[0]!];
}

/** Area (m2) and perimeter (m) of a closed ring. */
function measure(ring: Ring): { area: number; length: number } {
  const [ox, oz] = ring[0] ?? [0, 0];
  let twice = 0, length = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const [ax, az] = ring[i]!, [bx, bz] = ring[i + 1]!;
    twice += (ax - ox) * (bz - oz) - (bx - ox) * (az - oz);
    length += Math.hypot(bx - ax, bz - az);
  }
  return { area: Math.abs(twice) / 2, length };
}

/** Whether both have the same polygons, each with the same rings by area and perimeter, in any order. */
function sameRings(a: MultiPolygon, b: MultiPolygon): boolean {
  if (a.length !== b.length) return false;
  type Size = ReturnType<typeof measure>;
  const same = (p: Size, q: Size) => Math.abs(p.length - q.length) <= SAME_LENGTH && Math.abs(p.area - q.area) <= SAME_AREA * (1 + q.length);
  const rest = b.map((poly) => poly.map(measure));
  return a.every((poly) => {
    const [outer, ...holes] = poly.map(measure);
    const at = rest.findIndex((o) => o.length === poly.length && same(outer!, o[0]!) && holes.every((h) => o.slice(1).some((q) => same(h, q))));
    if (at < 0) return false;
    rest.splice(at, 1);
    return true;
  });
}

const run = (op: Operation, geoms: readonly Geom[]): MultiPolygon => pc[op](geoms[0]!, ...geoms.slice(1));

/** The operation on the joined input, in metres; null when the library fails on it. */
function runJoined(op: Operation, { geoms, inMetres }: Joined): MultiPolygon | null {
  const [first, ...others] = geoms;
  let input: MultiPolygon[];
  if (op === 'intersection') {
    if (geoms.some((g) => g.length === 0)) return [];
    input = geoms;
  } else if (op === 'difference') {
    if (!first || first.length === 0) return [];
    input = [first, ...others.filter((g) => g.length > 0)];
  } else {
    input = geoms.filter((g) => g.length > 0);
    if (input.length === 0) return [];
  }
  try {
    return run(op, input).map((poly) => poly.map((ring) => straighten(ring.map(inMetres))));
  } catch {
    return null;
  }
}

/** The input with coordinates that differ by float noise only (`NOISE`) made equal, per axis; the input itself when there are none. */
function withoutAxisNoise(geoms: readonly Geom[]): readonly Geom[] {
  const equal = [0, 1].map((k) => {
    const values = geoms.flatMap((g) => polygonsOf(g).flatMap((poly) => poly.flatMap((ring) => ring.map((p) => p[k]!)))).sort((a, b) => a - b);
    const to = new Map<number, number>();
    for (let i = 1, first = values[0]!; i < values.length; i++) {
      const v = values[i]!;
      if (v !== first && v - first <= NOISE) to.set(v, first);
      else first = v;
    }
    return to;
  });
  if (equal[0]!.size === 0 && equal[1]!.size === 0) return geoms;
  const value = (v: number, k: number) => equal[k]!.get(v) ?? v;
  return geoms.map((g) => polygonsOf(g).map((poly) => poly.map((ring) => ring.map((p): Pair => [value(p[0], 0), value(p[1], 1)]))));
}

function clip(op: Operation, input: readonly Geom[]): MultiPolygon {
  let geoms = input;
  let joined = joinNearEdges(geoms);
  if (joined?.near) {
    const exact = withoutAxisNoise(geoms);
    const again = exact === geoms ? null : joinNearEdges(exact);
    if (again && !again.near) {
      geoms = exact;
      joined = again;
    }
  }
  if (!joined) return run(op, geoms);
  let given: MultiPolygon;
  try {
    given = run(op, geoms);
  } catch (e) {
    const other = runJoined(op, joined);
    if (other) return other;
    throw e;
  }
  if (!joined.near) return given;
  const other = runJoined(op, joined);
  return !other || sameRings(given, other) ? given : other;
}

const polygonClip = {
  union: (geom: Geom, ...geoms: Geom[]): MultiPolygon => clip('union', [geom, ...geoms]),
  /** `subject` minus every one of `clips`. */
  difference: (subject: Geom, ...clips: Geom[]): MultiPolygon => clip('difference', [subject, ...clips]),
  intersection: (geom: Geom, ...geoms: Geom[]): MultiPolygon => clip('intersection', [geom, ...geoms]),
};
export default polygonClip;
