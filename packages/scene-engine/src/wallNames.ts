import { effectiveOpeningKind, type RoomOpening, type Vec2 } from '@keyif/scene-schema';

/**
 * LV-8b §2: wall names and the distance labels of a handle. Pure, derived from the CURRENT room document each time and never
 * stored: `walls[i]` / `wallIndex` are positional, and the server can re-index walls on a polygon edit, so a name always
 * follows the index of the document it was computed from (the memo below is keyed by the identities of `floorPolygon`,
 * `openings` and `walls`, so a changed polygon never reuses an old name).
 *
 * The engine returns structured data (wall index, kind, number, centimetres); the web layer turns it into the
 * `editor.wallName.*` strings.
 */
export type WallKind = 'door' | 'window' | 'passage';

/** Above this many walls the labels fall back to number-only ("3. duvardan 120 cm"). */
export const WALL_NAME_LIMIT = 12;
/** Two walls whose directions differ by more than ~15 degrees (|sin| > 0.26) count as non-parallel. */
export const NON_PARALLEL_SIN = 0.26;
/** A point closer than this (metres) to a wall is "on" it. */
export const ON_WALL_TOLERANCE = 0.01;

export interface WallNameRoom {
  floorPolygon: readonly Vec2[];
  openings?: readonly Pick<RoomOpening, 'wallIndex' | 'type' | 'kind'>[];
  walls?: readonly unknown[];
}

export interface WallName {
  /** 0-based wall index (wall i runs polygon[i] -> polygon[i+1]). */
  index: number;
  /** Wall number as the Ölçüler tab shows it (index + 1). */
  number: number;
  /** door wins a mixed wall, then window, then passage; null = no opening. */
  kind: WallKind | null;
  /** The same kind is derived for more than one wall: the label appends "(Duvar N)". */
  numbered: boolean;
  /** More than 12 walls: number-only, no door/window names. */
  numberOnly: boolean;
}

const KIND_OF: Record<string, WallKind> = {
  DOOR: 'door',
  SLIDING_DOOR: 'door',
  WINDOW: 'window',
  FIXED_GLAZING: 'window',
  FOLDING_GLAZING: 'window',
  PASSAGE: 'passage',
};
const RANK: Record<WallKind, number> = { door: 0, window: 1, passage: 2 };

/** The names of every wall of a room (O(walls + openings)). There is deliberately no "balcony" name (no such opening kind). */
export function wallNames(room: WallNameRoom): WallName[] {
  const n = room.floorPolygon.length;
  const numberOnly = n > WALL_NAME_LIMIT;
  const kinds: (WallKind | null)[] = new Array(n).fill(null);
  if (!numberOnly) {
    for (const o of room.openings ?? []) {
      if (o.wallIndex < 0 || o.wallIndex >= n) continue;
      const k = KIND_OF[effectiveOpeningKind(o)];
      if (!k) continue;
      const cur = kinds[o.wallIndex];
      if (cur === null || cur === undefined || RANK[k] < RANK[cur]) kinds[o.wallIndex] = k;
    }
  }
  const count = new Map<WallKind, number>();
  for (const k of kinds) if (k) count.set(k, (count.get(k) ?? 0) + 1);
  return kinds.map((kind, index) => ({
    index,
    number: index + 1,
    kind,
    numbered: kind !== null && (count.get(kind) ?? 0) > 1,
    numberOnly,
  }));
}

interface WallGeom {
  a: Vec2;
  b: Vec2;
  len: number;
  dir: Vec2;
}

/** Built ONCE per gesture (pointer down): wall geometry, names and, per wall, the non-parallel walls in index order. */
export interface WallIndex {
  walls: WallGeom[];
  names: WallName[];
  /** partners[i] = walls whose direction is non-parallel to wall i (|sin| > 0.26), ascending index. */
  partners: number[][];
}

export function createWallIndex(room: WallNameRoom): WallIndex {
  const poly = room.floorPolygon;
  const n = poly.length;
  const walls: WallGeom[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    walls.push({ a, b, len, dir: len > 0 ? [(b[0] - a[0]) / len, (b[1] - a[1]) / len] : [1, 0] });
  }
  const partners: number[][] = walls.map((w, i) => {
    const out: number[] = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const o = walls[j]!;
      if (Math.abs(w.dir[0] * o.dir[1] - w.dir[1] * o.dir[0]) > NON_PARALLEL_SIN) out.push(j);
    }
    return out;
  });
  return { walls, names: wallNames(room), partners };
}

let memo: { poly: unknown; openings: unknown; walls: unknown; index: WallIndex } | null = null;
/**
 * `createWallIndex` memoised on (single module-level entry; the editor should hold a per-gesture `createWallIndex` itself, this is a convenience for
 * static labels). Memoised on the identities of `floorPolygon`, `openings` and `walls` (single entry). */
export function cachedWallIndex(room: WallNameRoom): WallIndex {
  if (memo && memo.poly === room.floorPolygon && memo.openings === room.openings && memo.walls === room.walls) return memo.index;
  const index = createWallIndex(room);
  memo = { poly: room.floorPolygon, openings: room.openings, walls: room.walls, index };
  return index;
}

/** One dimension line: from the handle `from` to `to` on wall `wall`, `cm` whole centimetres. */
export interface DistanceLabel {
  wall: number;
  name: WallName;
  cm: number;
  from: Vec2;
  to: Vec2;
}

export type HandleLabels =
  /** Interior point: the nearest wall, then the nearest wall non-parallel to it (absent in a degenerate room). */
  | { kind: 'interior'; labels: DistanceLabel[] }
  /** On a wall: "<host wall>, <named wall> N cm", measured ALONG the host to its nearer end. `along` is null for a 1-wall oddity. */
  | { kind: 'onWall'; host: WallName; along: DistanceLabel | null }
  /** On a room corner: the two walls that meet there. */
  | { kind: 'corner'; walls: [WallName, WallName] };

function closest(w: WallGeom, p: Vec2): { d: number; at: Vec2; t: number } {
  const t = w.len === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - w.a[0]) * w.dir[0] + (p[1] - w.a[1]) * w.dir[1]) / w.len));
  const at: Vec2 = [w.a[0] + w.dir[0] * w.len * t, w.a[1] + w.dir[1] * w.len * t];
  return { d: Math.hypot(p[0] - at[0], p[1] - at[1]), at, t };
}
const cmOf = (m: number) => Math.round(m * 100);

/**
 * LV-8b §2.2: what to print at a handle point. Costs O(walls) per call against a `WallIndex` built once per gesture.
 * Ties go to the lower wall index.
 */
export function labelsFor(index: WallIndex, p: Vec2): HandleLabels {
  const n = index.walls.length;
  let w1 = -1;
  let d1 = Infinity;
  let at1: Vec2 = p;
  let t1 = 0;
  const dists: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = closest(index.walls[i]!, p);
    dists[i] = c.d;
    if (c.d < d1 - 1e-12) {
      d1 = c.d;
      w1 = i;
      at1 = c.at;
      t1 = c.t;
    }
  }
  if (w1 < 0) return { kind: 'interior', labels: [] };
  const nameOf = (i: number) => index.names[i]!;

  if (d1 <= ON_WALL_TOLERANCE) {
    // A corner: within 1 cm of the shared vertex of two walls.
    for (let i = 0; i < n; i++) {
      const prev = (i + n - 1) % n;
      const v = index.walls[i]!.a;
      if (Math.hypot(p[0] - v[0], p[1] - v[1]) <= ON_WALL_TOLERANCE) return { kind: 'corner', walls: [nameOf(prev), nameOf(i)] };
    }
    const host = index.walls[w1]!;
    // The nearer end of the host wall; the wall adjacent there is the named one, skipping parallel / collinear walls.
    const towardEnd = t1 >= 0.5;
    const endPoint = towardEnd ? host.b : host.a;
    let named = -1;
    for (let k = 1; k < n; k++) {
      const cand = towardEnd ? (w1 + k) % n : (w1 - k + n * 2) % n;
      const g = index.walls[cand]!;
      if (Math.abs(host.dir[0] * g.dir[1] - host.dir[1] * g.dir[0]) > NON_PARALLEL_SIN) {
        named = cand;
        break;
      }
    }
    if (named < 0) return { kind: 'onWall', host: nameOf(w1), along: null };
    const along = Math.hypot(p[0] - endPoint[0], p[1] - endPoint[1]);
    return {
      kind: 'onWall',
      host: nameOf(w1),
      along: { wall: named, name: nameOf(named), cm: cmOf(along), from: p, to: endPoint },
    };
  }

  const labels: DistanceLabel[] = [{ wall: w1, name: nameOf(w1), cm: cmOf(d1), from: p, to: at1 }];
  let w2 = -1;
  let d2 = Infinity;
  for (const j of index.partners[w1]!) {
    if (dists[j]! < d2 - 1e-12) {
      d2 = dists[j]!;
      w2 = j;
    }
  }
  if (w2 >= 0) {
    const c = closest(index.walls[w2]!, p);
    labels.push({ wall: w2, name: nameOf(w2), cm: cmOf(c.d), from: p, to: c.at });
  }
  return { kind: 'interior', labels };
}

/** The angle (degrees, 0..90) between a chord and the wall its end `p` sits on, and the chord length in metres. */
export function chordInfo(index: WallIndex, chord: readonly [Vec2, Vec2]): { lengthM: number; angleDeg: number; hostWall: number } {
  const [p, q] = chord;
  const dx = q[0] - p[0];
  const dz = q[1] - p[1];
  const lengthM = Math.hypot(dx, dz);
  let host = 0;
  let best = Infinity;
  index.walls.forEach((w, i) => {
    const d = closest(w, p).d;
    if (d < best - 1e-12) {
      best = d;
      host = i;
    }
  });
  const w = index.walls[host];
  if (!w || lengthM === 0) return { lengthM, angleDeg: 0, hostWall: host };
  const cos = Math.abs((dx * w.dir[0] + dz * w.dir[1]) / lengthM);
  return { lengthM, angleDeg: (Math.acos(Math.min(1, cos)) * 180) / Math.PI, hostWall: host };
}
