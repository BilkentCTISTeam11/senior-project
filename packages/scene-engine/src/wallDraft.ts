import { type Vec2 } from '@keyif/scene-schema';
import { nearestOnSegment } from './areaEdit';
import { MAX_LENGTH_M, mmOf } from './length';
import { validatePolygon } from './polygon';

/**
 * PRO-V2-14 (D4 to D6, section 6): the pure model of drawing a room outline wall by wall. Metres in and out, every corner on a whole
 * millimetre, as the server stores it. Angles are in DEGREES: 0 to the right, counter-clockwise, 90 up on the sheet, where the stored z falls.
 */

/** The shortest wall a person can draw or type, in millimetres. */
export const MIN_DRAWN_WALL_MM = 100;
/** Directions that differ by at most this over the length of the shorter wall are parallel: rounded corners cannot do better. */
const PARALLEL_MM = 2;
/** Two neighbouring walls with less than this between them lie almost on top of each other: a spike (D5a), in degrees. */
export const MIN_CORNER_ANGLE = 5;
/** So many lines of `near` at most are crossed with each other for one pointer: the nearest ones. */
const CROSSED_LINES = 32;
/** The grid of the free pointer. */
const GRID_MM = 100;

/** A place on the millimetre grid: neither infinite, nor NaN, nor too far out for whole millimetres. */
const isPlace = (p: Vec2) => Number.isSafeInteger(Math.round(p[0])) && Number.isSafeInteger(Math.round(p[1]));
const mmPoint = ([x, z]: Vec2): Vec2 => [mmOf(x), mmOf(z)];
/** A point in millimetres, on the nearest whole one, as metres. */
const metres = ([x, z]: Vec2): Vec2 => [(Math.round(x) + 0) / 1000, (Math.round(z) + 0) / 1000];
const minus = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const size = (a: Vec2) => Math.hypot(a[0], a[1]);
const unit = (a: Vec2): Vec2 => [a[0] / size(a), a[1] / size(a)];

function directionOf(angle: number): Vec2 {
  const a = ((angle % 360) + 360) % 360;
  if (a % 90 === 0) return ([[1, 0], [0, -1], [-1, 0], [0, 1]] as Vec2[])[a / 90]!; // cos(90°) is not 0 in floats
  return [Math.cos((a * Math.PI) / 180), -Math.sin((a * Math.PI) / 180)];
}

/** All in millimetres. D4: of the whole points within 1 mm of the exact end the one that gives the best length, then the nearest. */
function endOf(start: Vec2, length: number, dir: Vec2): Vec2 {
  const exact: Vec2 = [start[0] + dir[0] * length, start[1] + dir[1] * length];
  const middle: Vec2 = [Math.round(exact[0]), Math.round(exact[1])];
  let best = middle;
  const off = (p: Vec2) => Math.abs(size(minus(p, start)) - length);
  for (const dx of [-1, 0, 1])
    for (const dz of [-1, 0, 1]) {
      const p: Vec2 = [middle[0] + dx, middle[1] + dz];
      const away = size(minus(p, exact));
      if (away > 1) continue;
      const gain = off(best) - off(p);
      if (gain > 1e-9 || (gain > -1e-9 && away < size(minus(best, exact)))) best = p;
    }
  return best;
}

/**
 * The end of a wall of this length (metres, taken to the whole millimetre) at this angle (degrees). Exact along the grid; on a slanted wall the
 * length is at most 0.5 mm off and the end at most 1 mm away. Null when a number is not finite or the end is no place on the millimetre grid.
 */
export function cornerFrom(start: Vec2, length: number, angle: number): Vec2 | null {
  const end = endOf(mmPoint(start), mmOf(length), directionOf(angle));
  return isPlace(end) ? metres(end) : null;
}

/**
 * The angle (degrees, 0 to 360) of a wall from `from` towards the pointer: a typed angle wins, `ortho` takes the nearest of 0, 90, 180 and 270.
 * For a wall whose length was typed. Null when the pointer gives no direction.
 */
export function headingTo(from: Vec2, pointer: Vec2, { ortho = false, angle }: { ortho?: boolean; angle?: number } = {}): number | null {
  if (angle !== undefined) return angle;
  const [dx, dz] = minus(pointer, from);
  if (dx === 0 && dz === 0) return null;
  if (ortho) return Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 0 : 180) : dz < 0 ? 90 : 270;
  return ((Math.atan2(-dz, dx) * 180) / Math.PI + 360) % 360;
}

/** The angle between the two walls of each corner, 0 to 180 degrees; NaN where a wall has no length or the corner is an end of an open outline. */
function cornerAngles(corners: readonly Vec2[], closed: boolean): number[] {
  const n = corners.length;
  return corners.map((p, i) => {
    if (!closed && (i === 0 || i === n - 1)) return Number.NaN;
    const [a, b] = [minus(corners[(i + n - 1) % n]!, p), minus(corners[(i + 1) % n]!, p)];
    return size(a) === 0 || size(b) === 0 ? Number.NaN : (Math.atan2(Math.abs(cross(a, b)), dot(a, b)) * 180) / Math.PI;
  });
}

/** The corners (their index) with less than `MIN_CORNER_ANGLE` between their walls. The two ends of an open outline are no corners. */
export function sharpCorners(outline: readonly Vec2[], { closed }: { closed: boolean }): number[] {
  if (outline.length < 3) return [];
  return cornerAngles(outline, closed).flatMap((angle, i) => (angle < MIN_CORNER_ANGLE ? [i] : []));
}

export type WallLengthResult =
  | { ok: true; outline: Vec2[] }
  /**
   * `REVERSES`: this wall would be turned around. `TOO_SHORT`: this wall would be under 100 mm. The others name the wall whose length was asked for:
   * `TOO_LONG` over 1000 m, `NO_AREA` when the room would have no floor area, `INVALID` when the wall has no direction or a corner is no place.
   */
  | { ok: false; reason: 'REVERSES' | 'TOO_SHORT' | 'TOO_LONG' | 'NO_AREA' | 'INVALID'; wallIndex: number }
  /** Two walls that would cross, or that would leave less than 5 degrees between them. */
  | { ok: false; reason: 'CROSSES' | 'SPIKE'; wallIndex: number; otherWallIndex: number };

/**
 * Whether a wall and the next one lie in one line: their corner is at most 2 mm beside the line through both. Measured there and not by the angle,
 * because a short wall makes a large angle of a rounded corner.
 */
const isStraight = (a: Vec2, b: Vec2) => dot(a, b) > 0 && Math.abs(cross(a, b)) <= PARALLEL_MM * size([a[0] + b[0], a[1] + b[1]]);

/**
 * Gives a wall of a closed outline another length (metres). Its start stays. The next wall moves along as a whole when the wall after it is
 * parallel to the changed one, so right angles stay (D5); beside a slanted neighbour only the corner moves. A length that turns a wall around,
 * leaves a moved wall under 100 mm, gives the outline a fault it did not have (`validatePolygon`, as the server) or makes a spike of a corner that
 * was none is refused, with the wall (D5a). The first of these reasons is given.
 *
 * `keep` has no default (D5b). `'minCorner'`: the outline comes back with the same minimum corner, for a room with furniture in it. `'walls'`:
 * the walls that were not changed keep their coordinates, and the outline may grow to the left, up and below 0. Doors, windows and rails follow
 * with `remapWallSpans` and the matching `anchor`.
 */
export function setWallLength(outline: readonly Vec2[], wall: number, length: number, { keep }: { keep: 'minCorner' | 'walls' }): WallLengthResult {
  const n = outline.length;
  if (n < 3 || !Number.isInteger(wall) || wall < 0 || wall >= n) throw new RangeError(`setWallLength: no wall ${wall} in an outline of ${n} corners`);
  const before = outline.map(mmPoint);
  const vector = (corners: readonly Vec2[], i: number) => minus(corners[(i + 1) % n]!, corners[i % n]!);
  const no = (reason: Exclude<WallLengthResult, { ok: true } | { otherWallIndex: number }>['reason'], wallIndex = wall): WallLengthResult => ({ ok: false, reason, wallIndex });
  if (!(mmOf(length) >= MIN_DRAWN_WALL_MM)) return no('TOO_SHORT');
  if (mmOf(length) > MAX_LENGTH_M * 1000) return no('TOO_LONG');
  const changed = vector(before, wall);
  if (!before.every(isPlace) || size(changed) === 0) return no('INVALID');

  const start = before[wall]!;
  const next = (wall + 1) % n;
  const opposite = (wall + 2) % n;
  const move = minus(endOf(start, mmOf(length), unit(changed)), before[next]!);
  const other = vector(before, opposite);
  const parallel = Math.abs(cross(changed, other)) <= PARALLEL_MM * Math.max(size(changed), size(other));
  const after = before.map((p, i): Vec2 => (i === next || (parallel && i === opposite) ? [p[0] + move[0], p[1] + move[1]] : p));

  // Besides the changed wall one other gets a new vector: the opposite one, or the neighbour that turns.
  const affected = parallel ? opposite : next;
  const [was, is] = [vector(before, affected), vector(after, affected)];
  // A neighbour that only turns, as in a triangle, is not turned around; one that went straight on and now runs back is.
  if (dot(was, is) < 0 && (parallel || isStraight(changed, was))) return no('REVERSES', affected);
  if (Math.round(size(is)) < MIN_DRAWN_WALL_MM) return no('TOO_SHORT', affected);

  const known = new Set(validatePolygon(before.map(metres)).map((issue) => JSON.stringify(issue)));
  for (const issue of validatePolygon(after.map(metres))) {
    if (known.has(JSON.stringify(issue))) continue;
    if (issue.code === 'SELF_INTERSECTING') return { ok: false, reason: 'CROSSES', wallIndex: issue.edgeA, otherWallIndex: issue.edgeB };
    return no(issue.code === 'ZERO_AREA' ? 'NO_AREA' : 'INVALID');
  }
  const angles = cornerAngles(before, true);
  // Every corner: in a triangle the one that gets too sharp can be the far one.
  const spike = sharpCorners(after, { closed: true }).find((i) => !(angles[i]! < MIN_CORNER_ANGLE));
  if (spike !== undefined) return { ok: false, reason: 'SPIKE', wallIndex: (spike + n - 1) % n, otherWallIndex: spike };

  const corner = (corners: readonly Vec2[], axis: 0 | 1) => Math.min(...corners.map((p) => p[axis]));
  const back: Vec2 = keep === 'walls' ? [0, 0] : [corner(before, 0) - corner(after, 0), corner(before, 1) - corner(after, 1)];
  const placed = after.map(([x, z]): Vec2 => [x + back[0], z + back[1]]);
  return placed.every(isPlace) ? { ok: true, outline: placed.map(metres) } : no('INVALID');
}

/** What was caught, in the order that decides between two at the same distance. `line`: a line that came from `near`. */
export type DraftSnapKind = 'end' | 'middle' | 'perpendicular' | 'intersection' | 'line' | 'grid' | 'none';

/** A line the point was caught on, to be drawn. `wall`: the extension of an earlier wall. */
export interface DraftGuide {
  kind: 'end' | 'middle' | 'perpendicular' | 'wall' | 'line';
  through: Vec2;
  /** Unit vector in room coordinates (x, z). */
  dir: Vec2;
}

/** Extra things to catch, e.g. from a plan drawing under the sheet: only what lies within `radius` of `point`. */
export interface DraftNear {
  points: readonly { at: Vec2; kind: 'end' | 'middle' }[];
  /** Segments: they are not caught past their ends. */
  lines: readonly (readonly [Vec2, Vec2])[];
}

export interface DraftPointOptions {
  /** 0, 90, 180 or 270 degrees only. The caller has already turned it around while Shift is held. */
  ortho: boolean;
  /** A typed angle in degrees; it wins over `ortho`. */
  angle?: number;
  /** False leaves only the millimetre grid; `ortho` and `angle` go on. */
  snap: boolean;
  /** Metres: the 12 px (24 px for a finger) of the caller at the present zoom. */
  radius: number;
  /** Asked once at most, with the pointer, or with its place on the direction when `ortho` or `angle` gives one. */
  near?: (point: Vec2, radius: number) => DraftNear;
}

export interface DraftPoint {
  /** On a whole millimetre. */
  point: Vec2;
  snap: DraftSnapKind;
  /** None for a point or the grid, one for a line, two where two guides cross. */
  guides: DraftGuide[];
  /** The first corner was caught: placing the point closes the room. */
  closes: boolean;
}

/** In millimetres. `reach`: the segment of a `near` line; guides have no ends. */
interface Line {
  kind: DraftGuide['kind'];
  through: Vec2;
  dir: Vec2;
  reach?: readonly [Vec2, Vec2];
}
interface Caught {
  at: Vec2;
  away: number;
  snap: DraftSnapKind;
  lines: Line[];
  closes?: boolean;
}

/** Closest wins; at the same distance the first of the list. */
const nearest = (all: readonly Caught[]): Caught | undefined =>
  all.reduce<Caught | undefined>((best, c) => (!best || c.away < best.away - 1e-6 ? c : best), undefined);

/** The guides of section 6. Horizontal and vertical, and along and across the first wall when it is slanted. */
function guidesOf(corners: readonly Vec2[]): Line[] {
  if (corners.length < 2) return corners.flatMap((through) => ([[1, 0], [0, 1]] as Vec2[]).map((dir) => ({ kind: 'end' as const, through, dir })));
  const first = minus(corners[1]!, corners[0]!);
  const last = corners[corners.length - 1]!;
  const previous = minus(last, corners[corners.length - 2]!);
  const directions: Vec2[] = [[1, 0], [0, 1]];
  if (Math.min(Math.abs(first[0]), Math.abs(first[1])) > PARALLEL_MM) directions.push(unit(first), unit([-first[1], first[0]]));
  const square = ([x, z]: Vec2): Vec2 => unit([-z, x]);
  const perpendicular: Line[] = [
    { kind: 'perpendicular', through: corners[0]!, dir: square(first) },
    { kind: 'perpendicular', through: last, dir: square(previous) },
  ];
  const through = (kind: Line['kind'], points: readonly Vec2[]) => points.flatMap((p) => directions.map((dir): Line => ({ kind, through: p, dir })));
  // Where a line at 90 degrees is one of the directions as well, it keeps the name that says more.
  const named = (l: Line) => perpendicular.some((p) => p.through === l.through && Math.abs(cross(p.dir, l.dir)) < 1e-3);
  const middles = corners.slice(1).map((p, i): Vec2 => [(p[0] + corners[i]![0]) / 2, (p[1] + corners[i]![1]) / 2]);
  return [...through('end', corners).filter((l) => !named(l)), ...through('middle', middles), ...perpendicular];
}

/** Where two lines cross; null when they are parallel or the crossing lies past the end of a `near` line. */
function crossingOf(a: Line, b: Line): Vec2 | null {
  const c = cross(a.dir, b.dir);
  if (Math.abs(c) < 1e-3) return null;
  const t = cross(minus(b.through, a.through), b.dir) / c;
  const at: Vec2 = [a.through[0] + a.dir[0] * t, a.through[1] + a.dir[1] * t];
  return [a, b].every((l) => !l.reach || nearestOnSegment(at, l.reach[0], l.reach[1]).d <= 1e-6) ? at : null;
}

const onLine = (p: Vec2, l: Line): Vec2 => {
  if (l.reach) return nearestOnSegment(p, l.reach[0], l.reach[1]).at;
  const t = dot(minus(p, l.through), l.dir);
  return [l.through[0] + l.dir[0] * t, l.through[1] + l.dir[1] * t];
};

/**
 * Where the next corner of an open outline goes for a pointer at `pointer` (metres). A point beats a line, a line beats the 10 cm grid, and within
 * these the nearest wins. The outline may not touch itself, so nothing on an earlier wall is caught except the first corner. The caller still
 * checks the wall itself (length, crossings, 40 corners): the grid and a free direction can lead anywhere. Null when the pointer, a corner or the
 * angle is not a finite number, e.g. from a sheet without a size.
 */
export function resolvePoint(outline: readonly Vec2[], pointer: Vec2, options: DraftPointOptions): DraftPoint | null {
  const corners = outline.map(mmPoint);
  const at: Vec2 = [pointer[0] * 1000, pointer[1] * 1000];
  const radius = options.radius * 1000;
  if (![at, ...corners].every(isPlace) || (options.angle !== undefined && !Number.isFinite(options.angle))) return null;
  const from = corners[corners.length - 1];
  const heading = from && (options.angle !== undefined || options.ortho) ? headingTo(from, at, options) : null;
  const ray: Line | null = from && heading !== null ? { kind: 'line', through: from, dir: directionOf(heading) } : null;
  /** How far along the direction, never behind its start. */
  const along = ray ? Math.max(0, dot(minus(at, ray.through), ray.dir)) : 0;
  const target: Vec2 = ray ? [ray.through[0] + ray.dir[0] * along, ray.through[1] + ray.dir[1] * along] : at;

  const answer = (c: Caught): DraftPoint => ({
    point: metres(c.at),
    snap: c.snap,
    guides: c.lines.map(({ kind, through, dir }) => ({ kind, through: [through[0] / 1000, through[1] / 1000], dir })),
    closes: c.closes ?? false,
  });
  const plain = (step: number, snap: 'grid' | 'none'): DraftPoint =>
    ray
      ? { point: metres(endOf(ray.through, Math.round(along / step) * step, ray.dir)), snap, guides: [], closes: false }
      : answer({ at: [Math.round(at[0] / step) * step, Math.round(at[1] / step) * step], away: 0, snap, lines: [] });
  if (!options.snap) return plain(1, 'none');

  const near = options.near?.([target[0] / 1000, target[1] / 1000], options.radius);
  const free = (c: Caught) => corners.every((b, i) => nearestOnSegment(c.at, corners[Math.max(0, i - 1)]!, b).d > 1);
  const caught: Caught[] = [];
  const first = corners[0];
  if (first && corners.length >= 3) {
    const closing: Caught = { at: first, away: size(minus(first, target)), snap: 'end', lines: [], closes: true };
    // Under the pointer it beats ortho, but not a typed angle: then the direction has to meet the corner.
    if (options.angle === undefined && ray && size(minus(first, at)) <= radius) return answer(closing);
    if (closing.away <= radius && (!ray || size(minus(first, onLine(first, ray))) <= PARALLEL_MM)) caught.push(closing);
  }
  const others: Caught[] = [];
  const point = (p: Vec2, snap: DraftSnapKind, lines: Line[]) => {
    const away = size(minus(p, target));
    if (away <= radius) others.push({ at: p, away, snap, lines });
  };
  for (const kind of ['end', 'middle'] as const)
    for (const p of near?.points ?? []) {
      if (p.kind !== kind) continue;
      const raw: Vec2 = [p.at[0] * 1000, p.at[1] * 1000];
      const q = ray ? onLine(raw, ray) : raw; // on the direction, or ortho would no longer be exact
      if (size(minus(raw, q)) <= 1) point(q, kind, []);
    }
  const guides = guidesOf(corners);
  const given = (near?.lines ?? [])
    .map(([a, b]): Line => {
      const reach = [[a[0] * 1000, a[1] * 1000], [b[0] * 1000, b[1] * 1000]] as [Vec2, Vec2];
      return { kind: 'line', through: reach[0], dir: unit(minus(reach[1], reach[0])), reach };
    })
    .filter((l) => Number.isFinite(l.dir[0]));
  const lines = [...guides, ...given];
  if (ray) {
    const walls = corners.slice(1).map((p, i): Line => ({ kind: 'wall', through: corners[i]!, dir: unit(minus(p, corners[i]!)) }));
    for (const line of [...lines, ...walls]) {
      const p = crossingOf(ray, line);
      if (p && dot(minus(p, ray.through), ray.dir) > 0) point(p, 'intersection', [line]);
    }
  } else {
    const away = (l: Line) => size(minus(onLine(at, l), at));
    const nearby = given.map((l) => ({ l, d: away(l) })).filter(({ d }) => d <= radius).sort((a, b) => a.d - b.d).slice(0, CROSSED_LINES).map(({ l }) => l);
    const close = [...guides.filter((l) => away(l) <= radius), ...nearby];
    close.forEach((a, i) => close.slice(i + 1).forEach((b) => {
      const p = crossingOf(a, b);
      if (p) point(p, 'intersection', [a, b]);
    }));
  }
  const best = nearest([...caught, ...others.filter(free)]);
  if (best) return answer(best);
  if (!ray) {
    const line = nearest(
      lines.map((l): Caught => {
        const p = onLine(at, l);
        return { at: p, away: size(minus(p, at)), snap: l.kind === 'wall' ? 'line' : l.kind, lines: [l] };
      }).filter((c) => c.away <= radius && free(c)),
    );
    if (line) return answer(line);
  }
  return plain(GRID_MM, 'grid');
}
