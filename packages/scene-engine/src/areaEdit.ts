import { type AreaBand, type CeilingArea, type CeilingSplit, type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import { deriveSplitRegion } from './ceilingSplit';
import { chordsCross, deriveBandRegion } from './bandSplit';
import { areaChords, type StepKind, type StepRoom } from './areaSteps';
import { distancePointToSegment, footprintInsidePolygon } from './geometry';
import { ensureCounterClockwise, pointInPolygon, polygonArea, validatePolygon } from './polygon';
import { raisedAreaCorners, raisedOutline, raisedRegion, validateAreaHoles, validateRaisedAreas, type RaisedAreaIssueCode } from './raisedAreas';
import { validateCeilingAreas, type CeilingAreaIssueCode } from './ceilingAreas';
import { regionArea, regionTriangles, type AreaRegion } from './areaRegion';
import {
  HOLE_MAX_VERTICES,
  HOLE_MIN_VERTICES,
  MIN_EDGE,
  OUTLINE_MAX_VERTICES,
  RAISED_HOLES_LIMIT,
  RAISED_MIN_AREA,
} from './areaLimits';

/**
 * LV-8b step 1: the PURE model of visual area editing (nothing visible ships with it). One drag = `applyDrag` per animation
 * frame over a `DragContext` built once on pointer down (snap index, other areas' chords); on release `releaseDrag` runs the
 * 8a validators once. Nothing here calls `extrudeRoom`, `ceilingFaces` or a full validation inside a move.
 *
 * Rules (spec §3, §4):
 *  - the shape KIND never changes by a drag (rect stays rect, split stays split, ...); only the explicit conversions below do;
 *  - during a drag nothing is projected, clamped or reverted: an outside vertex stays under the finger and is reported as a
 *    live issue (`ok: false`); the one constrained handle is a chord end, which is ON a wall by definition;
 *  - committed points are rounded to 1 cm AFTER every snap, with the in-room rule (`roundPointInRoom`);
 *  - split / band regions are DERIVED (`deriveSplitRegion` / `deriveBandRegion`) and stored exactly like the server's
 *    `rederiveSplitArea` (polygon rounded to 1e-6 unless that pushes a vertex outside the room), so client and server agree.
 */
export type AreaEditKind = StepKind;
export type EditableArea = RaisedArea | CeilingArea;
export type EditRoom = StepRoom;
export type AreaShape = 'rect' | 'split' | 'band' | 'polygon' | 'ring';
export type LineId = 'split' | 'first' | 'second';

export type AreaEditCode =
  | RaisedAreaIssueCode
  | CeilingAreaIssueCode
  | 'AREA_NOT_FOUND'
  | 'HANDLE_INVALID'
  | 'NOT_DRAGGABLE'
  | 'VERTEX_MIN'
  | 'VERTEX_MAX'
  | 'AREA_TOO_SMALL'
  | 'CONVERT_NOT_POSSIBLE'
  | 'CONVERT_AMBIGUOUS';

export interface AreaEditIssue {
  code: AreaEditCode;
  message: string;
  areaId?: string;
}

export type Handle =
  /** Rect corner 0..3 in `raisedAreaCorners` order (min-min, max-min, max-max, min-max). On a free polygon it means `vertex`. */
  | { type: 'corner'; index: number }
  /** Rect edge i = corners i -> i+1: 0 top (min z), 1 right (max x), 2 bottom (max z), 3 left (min x). */
  | { type: 'edge'; index: number }
  /** Moves a rect / free polygon / ring as a whole. `from` is the press point (metres). Split and band are not body-draggable. */
  | { type: 'body'; from: Vec2 }
  /** A polygon / ring vertex; `hole` selects a hole ring. */
  | { type: 'vertex'; index: number; hole?: number }
  /** The "+" of edge `edge` (between vertex `edge` and `edge + 1`): a vertex is inserted at the pointer and follows it. */
  | { type: 'newVertex'; edge: number; hole?: number }
  /** A DERIVED chord end P or Q of a step line (spec §1.3a): moves that end along the walls, the other end stays. */
  | { type: 'end'; line: LineId; end: 'P' | 'Q' }
  /** A step line dragged as a whole (a and b by the same delta; for a band only the touched line). */
  | { type: 'line'; line: LineId; from: Vec2 };

export type SnapKind = 'corner' | 'wall' | 'vertex' | 'edge' | 'angle' | 'grid' | 'none';
export interface SnapResult {
  point: Vec2;
  kind: SnapKind;
  /** Angle snap: 0 / 45 / 90 degrees. */
  angleDeg?: number;
}

/**
 * The "Yapış" toggle: off = no corner / wall / vertex / edge / angle / grid snap (chord ends still sit on a wall). With snap on,
 * `metresPerPx` (recomputed per frame by the caller from the camera / `getScreenCTM`) is REQUIRED: there is no silent default.
 */
export type SnapOptions =
  | { snap: false; metresPerPx?: number; tolPx?: number }
  | { snap?: true; metresPerPx: number; tolPx?: number };
/** The snap radius of a mouse, also for the wall drawing (`wallDraft.ts`). */
export const SNAP_TOL_PX = 12;
const GRID = 0.05;
const ANGLE_TOL_DEG = 3;

export interface DragPreview {
  /** The outline to draw (a derived region for a step; empty when it cannot be derived). */
  outline: Vec2[];
  holes: Vec2[][];
  /** The full wall-to-wall chords of the step lines in FIXED slots: one for a split, two for a band (the second is the EFFECTIVE one); null where a line does not derive. */
  chords: (readonly [Vec2, Vec2] | null)[];
}

interface DragBase {
  /** Buildable now: no live issue. `false` = draw red / dashed; on release the zone reverts. */
  ok: boolean;
  /** The geometry differs from the pre-drag area (a no-op returns the original object). */
  changed: boolean;
  issues: AreaEditIssue[];
  /** The handle's position after snapping and rounding (for a chord end: the derived end). */
  point: Vec2;
  snap: SnapResult;
  preview: DragPreview;
}

/** A drag result for an existing area (the candidate, or the original when nothing changed / the request was refused). */
export type DragResult = DragBase & { area: EditableArea };
/** The area does not exist: nothing to show, the caller keeps the room. */
export type DragMissing = DragBase & { ok: false; area: null };

export function areaShape(area: EditableArea): AreaShape {
  if (area.split) return 'split';
  if (area.bandSplit) return 'band';
  if (area.polygon) return (area.holes?.length ?? 0) > 0 ? 'ring' : 'polygon';
  return 'rect';
}

// ------------------------------------------------------------------------------------------------ rounding

const noNegZero = (v: number) => (v === 0 ? 0 : v);
const cm = (v: number): number => noNegZero(Math.round(v * 100) / 100);
const mm = (v: number): number => noNegZero(Math.round(v * 1000) / 1000);
const r6 = (v: number): number => noNegZero(Math.round(v * 1e6) / 1e6);
const near2 = (p: Vec2, q: Vec2, eps = 1e-9) => Math.abs(p[0] - q[0]) <= eps && Math.abs(p[1] - q[1]) <= eps;

/**
 * Spec §4 "1 cm rounding never pushes a point outside the room": round to 1 cm; when the rounded point is outside `ring` but
 * the raw one is inside, the nearest of the four surrounding cm lattice points that is inside is used, and if none is, the raw
 * point rounded to 1 mm. A raw point that is already outside stays outside (rounded to 1 cm) so the live check reports it.
 * DECISION: the inside predicate is `pointInPolygon` (boundary within 1e-6), the one the validators use
 * (`footprintInsidePolygon`), not the 1e-5 `ON_LINE_TOLERANCE` the spec assumed, so every committed point passes the validators.
 */
export function roundPointInRoom(ring: readonly Vec2[], p: Vec2): Vec2 {
  const c: Vec2 = [cm(p[0]), cm(p[1])];
  if (pointInPolygon(c, ring)) return c;
  if (!pointInPolygon(p, ring)) return c;
  const x0 = Math.floor(p[0] * 100 + 1e-9) / 100;
  const z0 = Math.floor(p[1] * 100 + 1e-9) / 100;
  const lattice: Vec2[] = [
    [x0, z0],
    [cm(x0 + 0.01), z0],
    [x0, cm(z0 + 0.01)],
    [cm(x0 + 0.01), cm(z0 + 0.01)],
  ];
  let best: Vec2 | null = null;
  let bd = Infinity;
  for (const q of lattice) {
    if (!pointInPolygon(q, ring)) continue;
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < bd) {
      bd = d;
      best = q;
    }
  }
  if (best) return best;
  const m: Vec2 = [mm(p[0]), mm(p[1])];
  return pointInPolygon(m, ring) ? m : p; // the 1 mm fallback is re-checked; the raw point is inside by the test above
}

// ------------------------------------------------------------------------------------------------ snap

interface ZoneSnap {
  box: [number, number, number, number];
  verts: Vec2[];
  edges: [Vec2, Vec2][];
}
/** Built once per gesture (pointer down): room corners, wall segments and the other zones of the kind, box-pruned. */
export interface SnapIndex {
  room: Vec2[];
  walls: [Vec2, Vec2][];
  zones: ZoneSnap[];
}

export function createSnapIndex(room: EditRoom, kind: AreaEditKind, excludeId: string): SnapIndex {
  const poly = room.floorPolygon;
  const n = poly.length;
  const walls: [Vec2, Vec2][] = poly.map((p, i) => [p, poly[(i + 1) % n]!]);
  const zones: ZoneSnap[] = [];
  for (const a of kind === 'raised' ? room.raisedAreas : room.ceilingAreas) {
    if (a.id === excludeId) continue;
    const rings = [raisedOutline(a), ...(a.holes ?? [])];
    const verts: Vec2[] = [];
    const edges: [Vec2, Vec2][] = [];
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (const ring of rings) {
      ring.forEach((p, i) => {
        verts.push(p);
        edges.push([p, ring[(i + 1) % ring.length]!]);
        x0 = Math.min(x0, p[0]);
        z0 = Math.min(z0, p[1]);
        x1 = Math.max(x1, p[0]);
        z1 = Math.max(z1, p[1]);
      });
    }
    zones.push({ box: [x0, z0, x1, z1], verts, edges });
  }
  return { room: poly as Vec2[], walls, zones };
}

export function nearestOnSegment(p: Vec2, a: Vec2, b: Vec2): { at: Vec2; d: number } {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
  const at: Vec2 = [a[0] + dx * t, a[1] + dz * t];
  return { at, d: Math.hypot(p[0] - at[0], p[1] - at[1]) };
}

const tolOf = (o: SnapOptions): number => {
  if (o.metresPerPx === undefined) {
    if (o.snap === false) return 0;
    throw new Error('areaEdit: metresPerPx is required when snapping is on');
  }
  return (o.tolPx ?? SNAP_TOL_PX) * o.metresPerPx;
};

/**
 * Spec §1.5 precedence, each only within 12 screen px: 1 room corner > 2 wall > 3 other zone's vertex > 4 other zone's edge >
 * 5 angle (step lines only: `fixed` = the fixed end of the line) > 6 5 cm grid. Without a hit the point is returned as is
 * (rounding to 1 cm happens afterwards). `snap: false` turns 1-6 off. DECISION: the grid snaps only within the same tolerance of
 * a 5 cm grid point (at high zoom the tolerance is below 2.5 cm, so it only bites near grid points).
 */
export function snapPoint(index: SnapIndex, p: Vec2, opts: SnapOptions & { fixed?: Vec2 }): SnapResult {
  if (opts.snap === false) return { point: p, kind: 'none' };
  const tol = tolOf(opts);
  let bestD = tol;
  let hit: Vec2 | null = null;
  for (const v of index.room) {
    const d = Math.hypot(v[0] - p[0], v[1] - p[1]);
    if (d <= bestD) {
      bestD = d;
      hit = v;
    }
  }
  if (hit) return { point: hit, kind: 'corner' };
  bestD = tol;
  for (const [a, b] of index.walls) {
    const s = nearestOnSegment(p, a, b);
    if (s.d <= bestD) {
      bestD = s.d;
      hit = s.at;
    }
  }
  if (hit) return { point: hit, kind: 'wall' };
  bestD = tol;
  for (const z of index.zones) {
    if (p[0] < z.box[0] - tol || p[0] > z.box[2] + tol || p[1] < z.box[1] - tol || p[1] > z.box[3] + tol) continue;
    for (const v of z.verts) {
      const d = Math.hypot(v[0] - p[0], v[1] - p[1]);
      if (d <= bestD) {
        bestD = d;
        hit = v;
      }
    }
  }
  if (hit) return { point: hit, kind: 'vertex' };
  bestD = tol;
  for (const z of index.zones) {
    if (p[0] < z.box[0] - tol || p[0] > z.box[2] + tol || p[1] < z.box[1] - tol || p[1] > z.box[3] + tol) continue;
    for (const [a, b] of z.edges) {
      const s = nearestOnSegment(p, a, b);
      if (s.d <= bestD) {
        bestD = s.d;
        hit = s.at;
      }
    }
  }
  if (hit) return { point: hit, kind: 'edge' };
  if (opts.fixed) {
    const a = angleSnap(index, opts.fixed, p);
    if (a) return a;
  }
  const g: Vec2 = [Math.round(p[0] / GRID) * GRID, Math.round(p[1] / GRID) * GRID];
  if (Math.hypot(g[0] - p[0], g[1] - p[1]) <= tol) return { point: [cm(g[0]), cm(g[1])], kind: 'grid' };
  return { point: p, kind: 'none' };
}

/** The angle (degrees, 0..180) of a direction; and the signed smallest difference of two undirected angles. */
const angleOf = (dx: number, dz: number) => ((Math.atan2(dz, dx) * 180) / Math.PI + 180) % 180;
const angleDiff = (a: number, b: number) => {
  let d = (a - b) % 180;
  if (d > 90) d -= 180;
  if (d < -90) d += 180;
  return d;
};

/** The wall nearest to `p`: its direction angle. */
function wallAngleNear(index: SnapIndex, p: Vec2): number {
  let best = Infinity;
  let ang = 0;
  for (const [a, b] of index.walls) {
    const d = nearestOnSegment(p, a, b).d;
    if (d < best) {
      best = d;
      ang = angleOf(b[0] - a[0], b[1] - a[1]);
    }
  }
  return ang;
}

/**
 * Spec §1.5 angle snap: the direction fixed -> p snaps to 0, 45 or 90 degrees relative to (a) the world axes and (b) the wall the
 * fixed end sits on (or the nearest wall), within 3 degrees. The snapped point lies on the ray fixed -> p at the same distance.
 */
function angleSnap(index: SnapIndex, fixed: Vec2, p: Vec2): SnapResult | null {
  const dx = p[0] - fixed[0];
  const dz = p[1] - fixed[1];
  const len = Math.hypot(dx, dz);
  if (len < 1e-9) return null;
  const cur = angleOf(dx, dz);
  let best: { theta: number; diff: number; rel: number } | null = null;
  for (const base of [0, wallAngleNear(index, fixed)]) {
    for (let k = 0; k < 4; k++) {
      const theta = (base + 45 * k) % 180;
      const diff = Math.abs(angleDiff(cur, theta));
      if (diff <= ANGLE_TOL_DEG && (!best || diff < best.diff)) best = { theta, diff, rel: k === 3 ? 45 : k * 45 };
    }
  }
  if (!best) return null;
  const rad = (best.theta * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uz = Math.sin(rad);
  const sign = dx * ux + dz * uz >= 0 ? 1 : -1;
  return { point: [fixed[0] + sign * ux * len, fixed[1] + sign * uz * len], kind: 'angle', angleDeg: best.rel };
}

/** Where a ray (from `fixed` along `theta` degrees, both directions as `sign`) first meets the ring; null if none. */
function rayToRing(ring: readonly Vec2[], fixed: Vec2, theta: number, p: Vec2): Vec2 | null {
  const rad = (theta * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uz = Math.sin(rad);
  const sign = (p[0] - fixed[0]) * ux + (p[1] - fixed[1]) * uz >= 0 ? 1 : -1;
  let best: Vec2 | null = null;
  let bd = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const den = sign * ux * ez - sign * uz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((a[0] - fixed[0]) * ez - (a[1] - fixed[1]) * ex) / den;
    const u = ((a[0] - fixed[0]) * sign * uz - (a[1] - fixed[1]) * sign * ux) / den;
    if (t <= 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue;
    // The FIRST wall met along the ray from the fixed end (the one a derived chord would end on), not the one nearest the pointer.
    if (t < bd) {
      bd = t;
      best = [fixed[0] + sign * ux * t, fixed[1] + sign * uz * t];
    }
  }
  return best;
}

/**
 * The snapped position of a CHORD END: always on the boundary of `host` (the room, or the first region for the second line of a
 * band). Room corners within tolerance first, else the pointer projected onto the nearest wall; then (snap on, no corner hit)
 * the angle snap that keeps the other end `fixed` at 0 / 45 / 90 degrees. With snap off it is the plain wall projection.
 */
export function snapChordEnd(host: readonly Vec2[], p: Vec2, fixed: Vec2, opts: SnapOptions): SnapResult {
  const hostIdx: SnapIndex = { room: host as Vec2[], walls: host.map((v, i) => [v, host[(i + 1) % host.length]!] as [Vec2, Vec2]), zones: [] };
  const tol = tolOf(opts);
  if (opts.snap !== false) {
    let bd = tol;
    let corner: Vec2 | null = null;
    for (const v of host) {
      const d = Math.hypot(v[0] - p[0], v[1] - p[1]);
      if (d <= bd) {
        bd = d;
        corner = v;
      }
    }
    if (corner) return { point: corner, kind: 'corner' };
  }
  let proj: Vec2 = p;
  let pd = Infinity;
  for (const [a, b] of hostIdx.walls) {
    const s = nearestOnSegment(p, a, b);
    if (s.d < pd) {
      pd = s.d;
      proj = s.at;
    }
  }
  if (opts.snap !== false) {
    const dx = proj[0] - fixed[0];
    const dz = proj[1] - fixed[1];
    if (Math.hypot(dx, dz) > 1e-9) {
      const cur = angleOf(dx, dz);
      let best: { theta: number; diff: number; rel: number } | null = null;
      for (const base of [0, wallAngleNear(hostIdx, fixed)]) {
        for (let k = 0; k < 4; k++) {
          const theta = (base + 45 * k) % 180;
          const diff = Math.abs(angleDiff(cur, theta));
          if (diff <= ANGLE_TOL_DEG && (!best || diff < best.diff)) best = { theta, diff, rel: k === 3 ? 45 : k * 45 };
        }
      }
      if (best) {
        const hit = rayToRing(host, fixed, best.theta, proj);
        if (hit) return { point: hit, kind: 'angle', angleDeg: best.rel };
      }
    }
  }
  return { point: proj, kind: pd === Infinity ? 'none' : 'wall' };
}

// ------------------------------------------------------------------------------------------------ geometry helpers

const P_OF = (kind: AreaEditKind) => (kind === 'raised' ? 'RAISED' : 'CEILING');
const code = (kind: AreaEditKind, tail: string) => `${P_OF(kind)}_${tail}` as AreaEditCode;
const listOf = (room: EditRoom, kind: AreaEditKind): readonly EditableArea[] => (kind === 'raised' ? room.raisedAreas : room.ceilingAreas);

const GEOMETRY_KEYS = ['x', 'z', 'width', 'depth', 'polygon', 'holes', 'split', 'bandSplit'] as const;
type Geometry = {
  x: number;
  z: number;
  width: number;
  depth: number;
  polygon?: Vec2[];
  holes?: Vec2[][];
  split?: CeilingSplit;
  bandSplit?: AreaBand;
};
/** The area with its geometry keys replaced (id, elevation, transition, groupId, preset are kept). */
function withGeometry(area: EditableArea, geom: Geometry): EditableArea {
  const rest: Record<string, unknown> = { ...area };
  for (const k of GEOMETRY_KEYS) delete rest[k];
  return { ...rest, ...geom } as unknown as EditableArea;
}
const sameGeometry = (a: EditableArea, b: EditableArea) => {
  for (const k of GEOMETRY_KEYS) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
  return true;
};

function boxFields(outline: readonly Vec2[]): Pick<Geometry, 'x' | 'z' | 'width' | 'depth'> {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const [x, z] of outline) {
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    z1 = Math.max(z1, z);
  }
  return { x: r6(x0), z: r6(z0), width: r6(x1 - x0), depth: r6(z1 - z0) };
}

function rectGeometry(x0: number, z0: number, x1: number, z1: number): Geometry {
  const x = Math.min(x0, x1);
  const z = Math.min(z0, z1);
  return { x: r6(x), z: r6(z), width: r6(Math.abs(x1 - x0)), depth: r6(Math.abs(z1 - z0)) };
}

const polygonGeometry = (outline: Vec2[], holes?: Vec2[][]): Geometry => ({
  ...boxFields(outline),
  polygon: outline,
  ...(holes && holes.length > 0 ? { holes } : {}),
});

/** A step area's geometry from its derived region, stored like the server's `rederiveSplitArea` (1e-6 unless outside the room). */
function stepGeometry(floor: readonly Vec2[], derived: readonly Vec2[], lines: { split: CeilingSplit } | { bandSplit: AreaBand }): Geometry {
  const rounded = derived.map(([x, z]) => [r6(x), r6(z)] as Vec2);
  const polygon = footprintInsidePolygon(rounded, floor) ? rounded : derived.map(([x, z]) => [x, z] as Vec2);
  return { ...boxFields(polygon), polygon, ...lines };
}

/** The host ring of a line: the room, or the first region for the SECOND line of a band. */
function hostRingOf(floor: readonly Vec2[], area: EditableArea, line: LineId): Vec2[] | null {
  if (line !== 'second') return floor as Vec2[];
  if (!area.bandSplit) return null;
  const r1 = deriveSplitRegion(floor, area.bandSplit.first);
  return r1.ok ? r1.polygon : null;
}
function lineOf(area: EditableArea, line: LineId): CeilingSplit | undefined {
  if (line === 'split') return area.split;
  return area.bandSplit?.[line];
}
function withLine(area: EditableArea, line: LineId, value: CeilingSplit): { split: CeilingSplit } | { bandSplit: AreaBand } {
  if (line === 'split') return { split: value };
  const band = area.bandSplit!;
  return { bandSplit: { ...band, [line]: value } as AreaBand };
}

/** The effective chord ends of an area's lines: split -> [[P,Q]], band -> `deriveBandRegion().ends`. Empty when it cannot be derived. */
export function chordEnds(floor: readonly Vec2[], area: EditableArea): [Vec2, Vec2][] {
  if (area.split) {
    const d = deriveSplitRegion(floor, area.split);
    return d.ok ? [d.cut] : [];
  }
  if (area.bandSplit) {
    const d = deriveBandRegion(floor, area.bandSplit);
    return d.ok ? [d.ends[0], d.ends[1]] : [];
  }
  return [];
}

// ------------------------------------------------------------------------------------------------ live checks

/** The outline is inside the room: every vertex inside (or on) it and no edge crossing a wall (concave-safe). */
const insideRoom = (outline: readonly Vec2[], floor: readonly Vec2[]) => footprintInsidePolygon(outline, floor);

function edgesOk(ring: readonly Vec2[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < MIN_EDGE) return false;
  }
  return true;
}

interface Analysis {
  issues: AreaEditIssue[];
  preview: DragPreview;
}

/**
 * The CHEAP live checks of a candidate (spec §3): inside the room (vertex test + edge intersection), simple polygon, edges >= 2 cm,
 * area >= 0.05 m2, step line >= 10 cm, the step derivable, chords not crossing the other areas' chords, band validity, hole rules,
 * vertex caps. No extrude, no `ceilingFaces`, no full validation, no pair (overlap) work: those run on release.
 */
function analyse(room: EditRoom, kind: AreaEditKind, area: EditableArea, otherChords: readonly (readonly [Vec2, Vec2])[]): Analysis {
  const floor = room.floorPolygon;
  const issues: AreaEditIssue[] = [];
  const push = (c: AreaEditCode, message: string) => issues.push({ code: c, message, areaId: area.id });
  const preview: DragPreview = { outline: [], holes: [], chords: [] };
  const shape = areaShape(area);

  if (shape === 'rect') {
    const corners = raisedAreaCorners(area);
    preview.outline = corners;
    if (!(area.width >= 0.05) || !(area.depth >= 0.05)) push('AREA_TOO_SMALL', 'The area must be at least 5 cm wide and deep.');
    if (!insideRoom(corners, floor)) push(code(kind, 'AREA_OUTSIDE'), 'The area must lie completely inside the room.');
    return { issues, preview };
  }

  if (shape === 'polygon' || shape === 'ring') {
    const outline = ensureCounterClockwise(area.polygon!);
    preview.outline = outline;
    preview.holes = (area.holes ?? []).map((h) => h.map(([x, z]) => [x, z] as Vec2));
    const bad = (m: string) => push(code(kind, 'POLYGON_INVALID'), m);
    if (outline.length < 3) bad('A polygon needs at least 3 corners.');
    else if (outline.length > OUTLINE_MAX_VERTICES) bad(`A polygon has at most ${OUTLINE_MAX_VERTICES} corners.`);
    else if (validatePolygon(outline).length > 0) bad('The outline must be a simple shape.');
    else if (!edgesOk(outline)) bad('The outline has an edge shorter than 2 cm.');
    else if (polygonArea(outline) < RAISED_MIN_AREA) bad('The outline must enclose at least 0.05 m².');
    if (issues.length === 0 && !insideRoom(outline, floor)) push(code(kind, 'AREA_OUTSIDE'), 'The area must lie completely inside the room.');
    if (issues.length === 0 && (area.holes?.length ?? 0) > 0) {
      // LV-8b step 2: ceiling rings follow the raised rules (the issue code differs).
      validateAreaHoles(outline, area.holes!, push, code(kind, 'HOLE_INVALID'));
    }
    return { issues, preview };
  }

  // split / band: derive.
  if (shape === 'split') {
    const s = area.split!;
    const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    preview.chords = [null];
    const d = length < 0.1 ? null : deriveSplitRegion(floor, s);
    if (!d || !d.ok) {
      push(code(kind, 'SPLIT_INVALID'), d && !d.ok ? d.reason : 'The step line must be at least 0.10 m long.');
      return { issues, preview };
    }
    preview.chords = [d.cut];
    preview.outline = d.polygon;
    if (polygonArea(d.polygon) < RAISED_MIN_AREA || d.restArea < RAISED_MIN_AREA) push(code(kind, 'SPLIT_INVALID'), 'Both sides of the step must be at least 0.05 m².');
    else if (!edgesOk(d.polygon)) push(code(kind, 'SPLIT_INVALID'), 'The step has an edge shorter than 2 cm.');
    for (const c of otherChords) {
      if (chordsCross(d.cut, c)) {
        push(code(kind, 'BAND_LINES_CROSS'), 'The step line crosses another step line.');
        break;
      }
    }
    return { issues, preview };
  }

  const band = area.bandSplit!;
  const b = deriveBandRegion(floor, band);
  if (!b.ok) {
    push(b.code === 'BAND_LINES_CROSS' ? code(kind, 'BAND_LINES_CROSS') : code(kind, 'BAND_INVALID'), b.reason);
    const r1 = deriveSplitRegion(floor, band.first);
    const r2 = deriveSplitRegion(floor, band.second);
    preview.chords = [r1.ok ? r1.cut : null, r2.ok ? r2.cut : null];
    return { issues, preview };
  }
  preview.outline = b.polygon;
  preview.chords = [b.ends[0], b.ends[1]];
  for (const own of b.cuts) {
    for (const c of otherChords) {
      if (chordsCross(own, c)) {
        push(code(kind, 'BAND_LINES_CROSS'), 'A step line crosses another step line.');
        return { issues, preview };
      }
    }
  }
  return { issues, preview };
}

/** The live issues of a candidate area (the cheap checks only). `area` need not be in `room`; its chords are compared to the others'. */
export function liveCheck(room: EditRoom, kind: AreaEditKind, area: EditableArea): AreaEditIssue[] {
  const others: [Vec2, Vec2][] = [];
  for (const a of listOf(room, kind)) if (a.id !== area.id) others.push(...areaChords(room.floorPolygon, a));
  return analyse(room, kind, area, others).issues;
}

// ------------------------------------------------------------------------------------------------ drag context

/** Everything computed ONCE per gesture (pointer down). Per move `applyDrag` only does O(zones near the point). */
export interface DragContext {
  room: EditRoom;
  kind: AreaEditKind;
  areaId: string;
  area: EditableArea;
  shape: AreaShape;
  snap: SnapIndex;
  /** The other areas' room chords (all areas of the kind but this one). */
  otherChords: [Vec2, Vec2][];
}

export function createDragContext(room: EditRoom, kind: AreaEditKind, areaId: string): DragContext | null {
  const list = listOf(room, kind);
  const area = list.find((a) => a.id === areaId);
  if (!area) return null;
  const otherChords: [Vec2, Vec2][] = [];
  for (const a of list) if (a.id !== areaId) otherChords.push(...areaChords(room.floorPolygon, a));
  return { room, kind, areaId, area, shape: areaShape(area), snap: createSnapIndex(room, kind, areaId), otherChords };
}

export type DragOptions = SnapOptions & {
  /** Built once per gesture by the caller; built here (O(areas)) when absent. Its `room` must be the `room` passed to `applyDrag`. */
  context?: DragContext;
};

const emptyPreview = (): DragPreview => ({ outline: [], holes: [], chords: [] });
/** A refusal: the ORIGINAL area comes back unchanged (`ctx.area`), never undefined. */
const refuse = (ctx: DragContext, c: AreaEditCode, message: string, point: Vec2 = [0, 0]): DragResult => ({
  ok: false,
  changed: false,
  area: ctx.area,
  issues: [{ code: c, message, areaId: ctx.areaId }],
  point,
  snap: { point, kind: 'none' },
  preview: emptyPreview(),
});
const missing = (point: Vec2 = [0, 0]): DragMissing => ({
  ok: false,
  changed: false,
  area: null,
  issues: [{ code: 'AREA_NOT_FOUND', message: 'The area does not exist.' }],
  point,
  snap: { point, kind: 'none' },
  preview: emptyPreview(),
});

function finish(ctx: DragContext, candidate: EditableArea, snap: SnapResult, point: Vec2): DragResult {
  if (sameGeometry(candidate, ctx.area)) {
    const a = analyse(ctx.room, ctx.kind, ctx.area, ctx.otherChords);
    return { ok: a.issues.length === 0, changed: false, area: ctx.area, issues: a.issues, point, snap, preview: a.preview };
  }
  const a = analyse(ctx.room, ctx.kind, candidate, ctx.otherChords);
  return { ok: a.issues.length === 0, changed: true, area: candidate, issues: a.issues, point, snap, preview: a.preview };
}

/** Picks the first candidate for which `inside` holds, else the first (the cm-rounded one). */
function firstInside<T>(cands: readonly T[], inside: (t: T) => boolean): T {
  for (const c of cands) if (inside(c)) return c;
  return cands[0]!;
}

/** 1-D coordinate candidates: the cm-rounded value, its two neighbouring lattice values, then 1 mm. */
const coordCandidates = (v: number): number[] => {
  const lo = Math.floor(v * 100 + 1e-9) / 100;
  return [cm(v), cm(lo), cm(lo + 0.01), mm(v)];
};

/** Translation candidates (dx, dz): cm-rounded, the four neighbouring lattice deltas, then 1 mm. */
const deltaCandidates = (dx: number, dz: number): Vec2[] => {
  const xs = coordCandidates(dx);
  const zs = coordCandidates(dz);
  const out: Vec2[] = [[xs[0]!, zs[0]!]];
  for (const x of xs.slice(1, 3)) for (const z of zs.slice(1, 3)) out.push([x, z]);
  out.push([xs[3]!, zs[3]!]);
  return out;
};

const translateRing = (ring: readonly Vec2[], d: Vec2): Vec2[] => ring.map(([x, z]) => [r6(x + d[0]), r6(z + d[1])] as Vec2);

/**
 * One drag step. `point` is the RAW pointer position in room metres (the caller converts screen to room and supplies
 * `metresPerPx`); the function snaps (spec §1.5), moves the handle, rounds (1 cm, in-room rule) and runs the cheap live checks.
 * Pure: always call it with the PRE-DRAG room (the context). Returns the candidate area, `ok`, the issues, the snapped handle
 * position and a preview. A zero move returns the original area object with `changed: false` (P8).
 */
export function applyDrag(room: EditRoom, kind: AreaEditKind, areaId: string, handle: Handle, point: Vec2, opts: DragOptions): DragResult | DragMissing {
  const ctx = opts.context ?? createDragContext(room, kind, areaId);
  if (!ctx) return missing(point);
  if (opts.context && opts.context.room !== room) throw new Error('areaEdit: the DragContext was built for another room');
  const { area, shape } = ctx;
  const floor = ctx.room.floorPolygon;
  const bad = (m: string) => refuse(ctx, 'HANDLE_INVALID', m, point);

  switch (handle.type) {
    case 'corner': {
      if (shape === 'polygon' || shape === 'ring') return applyDrag(room, kind, areaId, { type: 'vertex', index: handle.index }, point, { ...opts, context: ctx });
      if (shape !== 'rect' || handle.index < 0 || handle.index > 3) return bad('A corner handle needs a rectangle.');
      const corners = raisedAreaCorners(area);
      if (near2(point, corners[handle.index]!, 1e-12)) return finish(ctx, area, { point, kind: 'none' }, point);
      const snap = snapPoint(ctx.snap, point, opts);
      const p = roundPointInRoom(floor, snap.point);
      const opp = corners[(handle.index + 2) % 4]!;
      return finish(ctx, withGeometry(area, rectGeometry(p[0], p[1], opp[0], opp[1])), snap, p);
    }
    case 'edge': {
      if (shape !== 'rect' || handle.index < 0 || handle.index > 3) return bad('An edge handle needs a rectangle.');
      const snap = snapPoint(ctx.snap, point, opts);
      const i = handle.index;
      const horizontal = i === 0 || i === 2; // moves z
      const raw = horizontal ? snap.point[1] : snap.point[0];
      const x0 = area.x;
      const z0 = area.z;
      const x1 = area.x + area.width;
      const z1 = area.z + area.depth;
      const build = (v: number): Geometry => {
        if (i === 0) return rectGeometry(x0, v, x1, z1);
        if (i === 2) return rectGeometry(x0, z0, x1, v);
        if (i === 1) return rectGeometry(x0, z0, v, z1);
        return rectGeometry(v, z0, x1, z1);
      };
      const current = i === 0 ? z0 : i === 2 ? z1 : i === 1 ? x1 : x0;
      if (Math.abs(point[horizontal ? 1 : 0] - current) <= 1e-12) return finish(ctx, area, snap, point);
      const v = firstInside(coordCandidates(raw), (c) => insideRoom(raisedAreaCorners(build(c) as Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'>), floor));
      const g = build(v);
      const at: Vec2 = horizontal ? [point[0], v] : [v, point[1]];
      return finish(ctx, withGeometry(area, g), snap, at);
    }
    case 'body': {
      if (shape === 'split' || shape === 'band') return refuse(ctx, 'NOT_DRAGGABLE', 'A step zone is moved by its line.', point);
      const rawDelta: Vec2 = [point[0] - handle.from[0], point[1] - handle.from[1]];
      if (Math.abs(rawDelta[0]) <= 1e-12 && Math.abs(rawDelta[1]) <= 1e-12) return finish(ctx, area, { point, kind: 'none' }, point);
      const outline = shape === 'rect' ? raisedAreaCorners(area) : area.polygon!;
      // Snap the whole zone: the vertex whose snapped position needs the smallest correction wins (corner/wall/vertex/edge only).
      let delta = rawDelta;
      let snap: SnapResult = { point, kind: 'none' };
      if (opts.snap !== false) {
        let bestCorr = Infinity;
        let bestRank = 99;
        const rank: Record<SnapKind, number> = { corner: 0, wall: 1, vertex: 2, edge: 3, angle: 9, grid: 9, none: 9 };
        for (const v of outline) {
          const moved: Vec2 = [v[0] + rawDelta[0], v[1] + rawDelta[1]];
          const s = snapPoint(ctx.snap, moved, { ...opts, snap: true });
          if (s.kind === 'none' || s.kind === 'grid' || s.kind === 'angle') continue;
          const corr = Math.hypot(s.point[0] - moved[0], s.point[1] - moved[1]);
          if (rank[s.kind] < bestRank || (rank[s.kind] === bestRank && corr < bestCorr)) {
            bestRank = rank[s.kind];
            bestCorr = corr;
            delta = [s.point[0] - v[0], s.point[1] - v[1]];
            snap = s;
          }
        }
      }
      const build = (d: Vec2): Geometry => {
        if (shape === 'rect') return { x: r6(area.x + d[0]), z: r6(area.z + d[1]), width: area.width, depth: area.depth };
        const poly = translateRing(area.polygon!, d);
        return polygonGeometry(poly, area.holes?.map((h) => translateRing(h, d)));
      };
      const d = firstInside(deltaCandidates(delta[0], delta[1]), (c) => {
        const g = build(c);
        return insideRoom(shape === 'rect' ? raisedAreaCorners(g as Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'>) : g.polygon!, floor);
      });
      return finish(ctx, withGeometry(area, build(d)), snap, [handle.from[0] + d[0], handle.from[1] + d[1]]);
    }
    case 'vertex':
    case 'newVertex': {
      if (shape !== 'polygon' && shape !== 'ring') return bad('Vertex handles need a free polygon or ring.');
      const holeIdx = handle.hole;
      const ring0 = holeIdx === undefined ? area.polygon! : area.holes?.[holeIdx];
      if (!ring0) return bad('There is no such ring.');
      const snap = snapPoint(ctx.snap, point, opts);
      let next: Vec2[];
      let at: Vec2;
      if (handle.type === 'vertex') {
        if (handle.index < 0 || handle.index >= ring0.length) return bad('There is no such vertex.');
        if (near2(point, ring0[handle.index]!, 1e-12)) return finish(ctx, area, snap, point);
        at = roundPointInRoom(floor, snap.point);
        next = ring0.map((v, i) => (i === handle.index ? at : ([v[0], v[1]] as Vec2)));
      } else {
        if (handle.edge < 0 || handle.edge >= ring0.length) return bad('There is no such edge.');
        const max = holeIdx === undefined ? OUTLINE_MAX_VERTICES : HOLE_MAX_VERTICES;
        if (ring0.length >= max) return refuse(ctx, 'VERTEX_MAX', `At most ${max} corners.`, point);
        at = roundPointInRoom(floor, snap.point);
        next = ring0.map((v) => [v[0], v[1]] as Vec2);
        next.splice(handle.edge + 1, 0, at);
      }
      return finish(ctx, withRings(area, holeIdx, next), snap, at);
    }
    case 'end': {
      if ((handle.line === 'split' && shape !== 'split') || (handle.line !== 'split' && shape !== 'band')) return bad('That line does not belong to this area.');
      const line = lineOf(area, handle.line)!;
      const host = hostRingOf(floor, area, handle.line);
      if (!host) return refuse(ctx, code(ctx.kind, 'BAND_INVALID'), 'The first line no longer cuts the room.', point);
      const d = deriveSplitRegion(host, line);
      if (!d.ok) return refuse(ctx, code(ctx.kind, shape === 'band' ? 'BAND_INVALID' : 'SPLIT_INVALID'), d.reason, point);
      const [P, Q] = d.cut;
      const moving = handle.end === 'P' ? P : Q;
      const fixed = handle.end === 'P' ? Q : P;
      if (near2(point, moving, 1e-12)) return finish(ctx, area, { point, kind: 'none' }, point);
      const snap = snapChordEnd(host, point, fixed, opts);
      const np = roundPointInRoom(host, snap.point);
      // Keep the ORIGINAL stored point of the fixed end when it is already there (no re-rounding drift on every drag).
      const kept = [line.a, line.b].find((v) => Math.hypot(v[0] - fixed[0], v[1] - fixed[1]) <= 0.02);
      const fx = kept ?? roundPointInRoom(host, fixed);
      // Normalise to a := P, b := Q (same line, same region): the side flips when the direction a->b is reversed.
      const along = (line.b[0] - line.a[0]) * (Q[0] - P[0]) + (line.b[1] - line.a[1]) * (Q[1] - P[1]);
      const side = (along >= 0 ? line.side : -line.side) as 1 | -1;
      const next: CeilingSplit = handle.end === 'P' ? { a: np, b: fx, side } : { a: fx, b: np, side };
      const res = finish(ctx, rebuildStep(ctx, handle.line, next, area), snap, np);
      // In a concave room the derived chord keeps the interior run around the midpoint and may end on a different wall than the one
      // the pointer is on: require BOTH derived ends within 2 cm of the intended ones, else the drag is a live issue (reverts on release).
      const nd = deriveSplitRegion(host, next);
      if (nd.ok) {
        const [A, B] = nd.cut;
        const dist = (u: Vec2, v: Vec2) => Math.hypot(u[0] - v[0], u[1] - v[1]);
        const intendedMoving = np;
        const straight = dist(handle.end === 'P' ? A : B, intendedMoving) + dist(handle.end === 'P' ? B : A, fx);
        const swapped = dist(handle.end === 'P' ? B : A, intendedMoving) + dist(handle.end === 'P' ? A : B, fx);
        const [dm, df, movedEnd] = straight <= swapped ? [dist(handle.end === 'P' ? A : B, intendedMoving), dist(handle.end === 'P' ? B : A, fx), handle.end === 'P' ? A : B] as const : [dist(handle.end === 'P' ? B : A, intendedMoving), dist(handle.end === 'P' ? A : B, fx), handle.end === 'P' ? B : A] as const;
        res.point = movedEnd;
        const fixedEnd = handle.end === 'P' ? Q : P;
        const fixedMoved = Math.hypot(((straight <= swapped ? (handle.end === 'P' ? B : A) : handle.end === 'P' ? A : B) as Vec2)[0] - fixedEnd[0], ((straight <= swapped ? (handle.end === 'P' ? B : A) : handle.end === 'P' ? A : B) as Vec2)[1] - fixedEnd[1]);
        if (dm > 0.02 || df > 0.02 || fixedMoved > 0.02) {
          res.ok = false;
          res.issues.push({
            code: code(ctx.kind, shape === 'band' ? 'BAND_INVALID' : 'SPLIT_INVALID'),
            message: 'The step line would end on a different wall than the one the handle is on.',
            areaId: ctx.areaId,
          });
        }
      }
      return res;
    }
    case 'line': {
      if ((handle.line === 'split' && shape !== 'split') || (handle.line !== 'split' && shape !== 'band')) return bad('That line does not belong to this area.');
      const line = lineOf(area, handle.line)!;
      const raw: Vec2 = [point[0] - handle.from[0], point[1] - handle.from[1]];
      if (Math.abs(raw[0]) <= 1e-12 && Math.abs(raw[1]) <= 1e-12) return finish(ctx, area, { point, kind: 'none' }, point);
      // DECISION: a whole-line translation is not snapped (only rounded): its ends are not on walls; ends and corners snap.
      const a = roundPointInRoom(floor, [line.a[0] + raw[0], line.a[1] + raw[1]]);
      const b = roundPointInRoom(floor, [line.b[0] + raw[0], line.b[1] + raw[1]]);
      return finish(ctx, rebuildStep(ctx, handle.line, { a, b, side: line.side }, area), { point, kind: 'none' }, point);
    }
  }
}

/** The area with `line` replaced and its derived region (and bounding box) rebuilt; the area unchanged in shape when it cannot derive. */
function rebuildStep(ctx: DragContext, line: LineId, value: CeilingSplit, area: EditableArea): EditableArea {
  const floor = ctx.room.floorPolygon;
  const lines = withLine(area, line, value);
  const d = 'split' in lines ? deriveSplitRegion(floor, lines.split) : deriveBandRegion(floor, lines.bandSplit);
  if (!d.ok) {
    // Not derivable: keep the lines (the live check reports why); the old polygon is cleared so no stale region is shown or stored.
    const { polygon: _stale, ...rest } = area;
    return { ...rest, ...lines } as EditableArea;
  }
  return withGeometry(area, stepGeometry(floor, d.polygon, lines));
}

function withRings(area: EditableArea, hole: number | undefined, ring: Vec2[]): EditableArea {
  if (hole === undefined) {
    const outline = ensureCounterClockwise(ring);
    return withGeometry(area, polygonGeometry(outline, area.holes as Vec2[][] | undefined));
  }
  const holes = (area.holes ?? []).map((h, i) => (i === hole ? ring : h));
  return withGeometry(area, polygonGeometry(area.polygon!.map(([x, z]) => [x, z] as Vec2), holes));
}

// ------------------------------------------------------------------------------------------------ vertex / hole operations

/** Deletes a vertex of a free polygon / ring (outer or hole). Refused below 3 vertices. Pure; the result carries the live checks. */
export function deleteAreaVertex(room: EditRoom, kind: AreaEditKind, areaId: string, index: number, hole?: number, context?: DragContext): DragResult | DragMissing {
  const ctx = context ?? createDragContext(room, kind, areaId);
  if (!ctx) return missing();
  const { area, shape } = ctx;
  if (shape !== 'polygon' && shape !== 'ring') return refuse(ctx, 'HANDLE_INVALID', 'Only a free polygon or ring has deletable corners.');
  const ring = hole === undefined ? area.polygon! : area.holes?.[hole];
  if (!ring || index < 0 || index >= ring.length) return refuse(ctx, 'HANDLE_INVALID', 'There is no such vertex.');
  const min = hole === undefined ? 3 : HOLE_MIN_VERTICES;
  if (ring.length <= min) return refuse(ctx, 'VERTEX_MIN', `At least ${min} corners are needed.`);
  const next = ring.filter((_, i) => i !== index).map((v) => [v[0], v[1]] as Vec2);
  const cand = withRings(area, hole, next);
  return finish(ctx, cand, { point: ring[index]!, kind: 'none' }, ring[index]!);
}

/** Inserts a vertex at the midpoint of an edge (the tap on a "+" handle). */
export function insertVertexAtMidpoint(room: EditRoom, kind: AreaEditKind, areaId: string, edge: number, hole?: number, context?: DragContext): DragResult | DragMissing {
  const ctx = context ?? createDragContext(room, kind, areaId);
  if (!ctx) return missing();
  const ring = hole === undefined ? ctx.area.polygon : ctx.area.holes?.[hole];
  if (!ring || edge < 0 || edge >= ring.length) return refuse(ctx, 'HANDLE_INVALID', 'There is no such edge.');
  const a = ring[edge]!;
  const b = ring[(edge + 1) % ring.length]!;
  return applyDrag(room, kind, areaId, { type: 'newVertex', edge, ...(hole !== undefined ? { hole } : {}) }, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], { snap: false, context: ctx });
}

/** A point strictly inside the region (the "label point"): the bbox centre when it is inside, else the centroid of the largest triangle. */
function labelPoint(region: AreaRegion): Vec2 {
  const box = boxFields(region.outline);
  const c: Vec2 = [box.x + box.width / 2, box.z + box.depth / 2];
  if (pointInPolygon(c, region.outline) && !region.holes.some((h) => pointInPolygon(c, h))) return c;
  let best: Vec2[] | null = null;
  let ba = -1;
  for (const t of regionTriangles(region)) {
    const a = polygonArea(t);
    if (a > ba) {
      ba = a;
      best = t;
    }
  }
  return best ? [(best[0]![0] + best[1]![0] + best[2]![0]) / 3, (best[0]![1] + best[1]![1] + best[2]![1]) / 3] : c;
}

/**
 * "Orta açıklık ekle": a square hole of 30 % of the shorter bbox side, centred on the label point, on a rect (which becomes
 * `polygon` = its corners + `holes`, the rectangle fields staying the bounding box), a free polygon or a ring (<= 8 holes).
 * LV-8b step 2: raised and ceiling areas (a ceiling ring is flat: an area with a `transition` is refused).
 */
export function addHole(room: EditRoom, kind: AreaEditKind, areaId: string, context?: DragContext): DragResult | DragMissing {
  const ctx = context ?? createDragContext(room, kind, areaId);
  if (!ctx) return missing();
  const { area, shape } = ctx;
  if (kind === 'ceiling' && (area as { transition?: unknown }).transition) return refuse(ctx, 'CEILING_TRANSITION_INVALID', 'A dropped ceiling area with holes cannot have a sloped edge.');
  if (shape === 'split' || shape === 'band') return refuse(ctx, code(kind, 'SHAPE_CONFLICT'), 'A step zone cannot have holes.');
  if ((area.holes?.length ?? 0) >= RAISED_HOLES_LIMIT) return refuse(ctx, code(kind, 'HOLE_INVALID'), `At most ${RAISED_HOLES_LIMIT} holes.`);
  const outline = shape === 'rect' ? raisedAreaCorners(area) : ensureCounterClockwise(area.polygon!);
  const existing = (area.holes ?? []).map((h) => h.map(([x, z]) => [x, z] as Vec2));
  const c = labelPoint({ outline, holes: existing });
  const box = boxFields(outline);
  const half = (Math.min(box.width, box.depth) * 0.3) / 2;
  const hole: Vec2[] = [
    [cm(c[0] - half), cm(c[1] - half)],
    [cm(c[0] - half), cm(c[1] + half)],
    [cm(c[0] + half), cm(c[1] + half)],
    [cm(c[0] + half), cm(c[1] - half)],
  ]; // clockwise (hole winding is normalised clockwise everywhere)
  // LV-8d-3: a ring cannot be a thin slab (`SLAB_ON_RING`): the thickness goes with the same edit.
  const { thickness: _slab, ...rest } = withGeometry(area, polygonGeometry(outline.map(([x, z]) => [x, z] as Vec2), [...existing, hole])) as EditableArea & { thickness?: number };
  const cand = rest as EditableArea;
  return finish(ctx, cand, { point: c, kind: 'none' }, c);
}

// ------------------------------------------------------------------------------------------------ conversions

export type ConvertResult =
  | { ok: true; area: EditableArea; /** groupId / preset were dropped ("Gruptan ayrıldı"). */ detachedFromGroup: boolean; /** a FULL transition was dropped (a free polygon cannot slope fully). */ droppedTransition: boolean }
  | { ok: false; code: AreaEditCode; message: string; /** rect -> split with several candidate edges: the edge indices to choose from. */ edges?: number[] };

const failConvert = (message: string, c: AreaEditCode = 'CONVERT_NOT_POSSIBLE', edges?: number[]): ConvertResult => ({ ok: false, code: c, message, ...(edges ? { edges } : {}) });

/** rect -> free ("Serbest şekil") and split / band -> free ("Çizgiden ayır"): `polygon` = the corners / the derived region, line keys omitted, groupId and preset dropped. */
export function toFree(room: EditRoom, area: EditableArea): ConvertResult {
  const shape = areaShape(area);
  if (shape === 'polygon' || shape === 'ring') return failConvert('The area is already a free shape.');
  let outline: Vec2[];
  if (shape === 'rect') outline = raisedAreaCorners(area);
  else {
    const d = area.split ? deriveSplitRegion(room.floorPolygon, area.split) : deriveBandRegion(room.floorPolygon, area.bandSplit!);
    if (!d.ok) return failConvert(d.reason);
    outline = area.polygon && area.polygon.length >= 3 ? area.polygon.map(([x, z]) => [x, z] as Vec2) : d.polygon;
  }
  const detached = area.groupId !== undefined || area.preset !== undefined;
  const base: Record<string, unknown> = { ...withGeometry(area, polygonGeometry(outline)) };
  delete base.groupId;
  delete base.preset;
  const transition = (base as { transition?: { kind: string } }).transition;
  let droppedTransition = false;
  if (transition?.kind === 'FULL') {
    delete base.transition;
    droppedTransition = true;
  }
  return { ok: true, area: base as unknown as EditableArea, detachedFromGroup: detached, droppedTransition };
}

/** The axis-aligned bounding rectangle of `ring` when it IS that rectangle (4 vertices, each within 1 cm of a bbox corner). */
function asRectangle(ring: readonly Vec2[]): Pick<Geometry, 'x' | 'z' | 'width' | 'depth'> | null {
  if (ring.length !== 4) return null;
  const f = boxFields(ring);
  const corners: Vec2[] = [
    [f.x, f.z],
    [f.x + f.width, f.z],
    [f.x + f.width, f.z + f.depth],
    [f.x, f.z + f.depth],
  ];
  for (const c of corners) if (!ring.some((v) => Math.hypot(v[0] - c[0], v[1] - c[1]) <= 0.01)) return null;
  const x = cm(f.x);
  const z = cm(f.z);
  return { x, z, width: cm(f.x + f.width) - x, depth: cm(f.z + f.depth) - z };
}

/** free -> rect ("Dikdörtgen yap") only when the polygon is an axis-aligned rectangle and has no holes. */
export function freeToRect(area: EditableArea): ConvertResult {
  if (!area.polygon || area.split || area.bandSplit) return failConvert('The area is not a free shape.');
  if ((area.holes?.length ?? 0) > 0) return failConvert('A ring cannot become a rectangle.');
  const r = asRectangle(area.polygon);
  if (!r) return failConvert('The outline is not an axis-aligned rectangle.');
  return { ok: true, area: withGeometry(area, { ...r, width: r6(r.width), depth: r6(r.depth) }), detachedFromGroup: false, droppedTransition: false };
}

/** split / band -> rect ("Dikdörtgene çevir") when the derived region is an axis-aligned rectangle; line keys omitted. */
export function splitToRect(room: EditRoom, area: EditableArea): ConvertResult {
  if (!area.split && !area.bandSplit) return failConvert('The area is not a step zone.');
  const d = area.split ? deriveSplitRegion(room.floorPolygon, area.split) : deriveBandRegion(room.floorPolygon, area.bandSplit!);
  if (!d.ok) return failConvert(d.reason);
  const r = asRectangle(d.polygon);
  if (!r) return failConvert('The region is not an axis-aligned rectangle.');
  const out: Record<string, unknown> = { ...withGeometry(area, { ...r, width: r6(r.width), depth: r6(r.depth) }) };
  const t = out.transition as { kind: string } | undefined;
  if (t?.kind === 'FULL') delete out.transition; // FULL is for split areas and the frame only
  return { ok: true, area: out as unknown as EditableArea, detachedFromGroup: false, droppedTransition: t?.kind === 'FULL' };
}

/**
 * rect -> split ("Çizgiyle tanımla"): for each of the 4 edges NOT on a room wall, a split through that edge (a, b = the edge ends, side
 * toward the rect); offered when the derived region equals the rectangle (areas differ by <= 1 cm² x 4). One valid edge is used;
 * several need `edge` (the user taps one). The result keeps id, level and `transition`.
 */
export function rectToSplit(room: EditRoom, area: EditableArea, edge?: number): ConvertResult {
  if (areaShape(area) !== 'rect') return failConvert('The area is not a rectangle.');
  const corners = raisedAreaCorners(area);
  const rectArea = area.width * area.depth;
  const center: Vec2 = [area.x + area.width / 2, area.z + area.depth / 2];
  const candidates: { edge: number; split: CeilingSplit; geometry: Geometry }[] = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % 4]!;
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (room.floorPolygon.some((p, k) => distancePointToSegment(mid, p, room.floorPolygon[(k + 1) % room.floorPolygon.length]!) <= 0.005)) continue;
    const cross = (b[0] - a[0]) * (center[1] - a[1]) - (b[1] - a[1]) * (center[0] - a[0]);
    const split: CeilingSplit = { a, b, side: cross >= 0 ? 1 : -1 };
    const d = deriveSplitRegion(room.floorPolygon, split);
    if (!d.ok) continue;
    if (Math.abs(polygonArea(d.polygon) - rectArea) > 4e-4) continue;
    const g = stepGeometry(room.floorPolygon, d.polygon, { split });
    if (Math.abs(g.x - area.x) > 0.01 || Math.abs(g.z - area.z) > 0.01 || Math.abs(g.width - area.width) > 0.011 || Math.abs(g.depth - area.depth) > 0.011) continue;
    candidates.push({ edge: i, split, geometry: g });
  }
  if (candidates.length === 0) return failConvert('This rectangle does not run wall to wall; it cannot be defined by a line.');
  const pick = edge === undefined ? (candidates.length === 1 ? candidates[0] : undefined) : candidates.find((c) => c.edge === edge);
  if (!pick) {
    if (edge !== undefined) return failConvert('That edge cannot define the rectangle.');
    return failConvert('Several edges could define the rectangle; choose one.', 'CONVERT_AMBIGUOUS', candidates.map((c) => c.edge));
  }
  // LV-8d-3: a step zone cannot be a thin slab (`SLAB_ON_SPLIT`): the thickness goes with the conversion.
  const { thickness: _slab, ...split } = withGeometry(area, { ...pick.geometry, x: area.x, z: area.z, width: area.width, depth: area.depth }) as EditableArea & { thickness?: number };
  return { ok: true, area: split as EditableArea, detachedFromGroup: false, droppedTransition: false };
}

// ------------------------------------------------------------------------------------------------ handles of an area

export interface HandleSpec {
  handle: Handle;
  /** Where to draw it (a chord end: the DERIVED end P / Q). */
  point: Vec2;
}

/** The handles of the SELECTED area and where they are drawn (spec §1.2, §1.3): corners + edge mids, vertices + "+" mids, chord ends. */
export function handlesOf(room: EditRoom, area: EditableArea): HandleSpec[] {
  const shape = areaShape(area);
  const out: HandleSpec[] = [];
  const mid = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (shape === 'rect') {
    const c = raisedAreaCorners(area);
    c.forEach((p, i) => out.push({ handle: { type: 'corner', index: i }, point: p }));
    c.forEach((p, i) => out.push({ handle: { type: 'edge', index: i }, point: mid(p, c[(i + 1) % 4]!) }));
  } else if (shape === 'polygon' || shape === 'ring') {
    const rings: { ring: Vec2[]; hole?: number }[] = [{ ring: area.polygon! }, ...(area.holes ?? []).map((ring, hole) => ({ ring, hole }))];
    for (const { ring, hole } of rings) {
      const extra = hole === undefined ? {} : { hole };
      ring.forEach((p, i) => out.push({ handle: { type: 'vertex', index: i, ...extra }, point: p }));
      ring.forEach((p, i) => out.push({ handle: { type: 'newVertex', edge: i, ...extra }, point: mid(p, ring[(i + 1) % ring.length]!) }));
    }
  } else {
    const ends = chordEnds(room.floorPolygon, area);
    const lines: LineId[] = shape === 'split' ? ['split'] : ['first', 'second'];
    ends.forEach((chord, i) => {
      out.push({ handle: { type: 'end', line: lines[i]!, end: 'P' }, point: chord[0] });
      out.push({ handle: { type: 'end', line: lines[i]!, end: 'Q' }, point: chord[1] });
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ release

export type ReleaseResult =
  | {
      ok: true;
      /** The room with the new list (the SAME object when nothing changed). */
      room: EditRoom;
      area: EditableArea;
      changed: boolean;
      /** 8a validation issues after the edit: the edit is KEPT (undoable) and the zone shows red (spec §3). */
      issues: { code: string; message: string; areaId?: string; otherAreaId?: string }[];
    }
  /** Unbuildable: the zone reverts to its pre-drag shape (the unchanged `room`), no history entry; the toast names `issue`. */
  | { ok: false; reverted: true; room: EditRoom; issue: AreaEditIssue };

/**
 * The release pipeline (spec §3): the same `applyDrag` (which already rounded), an unbuildable result reverts, else the list is
 * replaced and the 8a validators run ONCE (`validateRaisedAreas` / `validateCeilingAreas`). Everything else the caller does
 * (history entry, publish to 3D) is outside this pure model.
 */
export function releaseDrag(room: EditRoom, kind: AreaEditKind, areaId: string, handle: Handle, point: Vec2, opts: DragOptions): ReleaseResult {
  const r = applyDrag(room, kind, areaId, handle, point, opts);
  return releaseResult(room, kind, areaId, r);
}

/** `releaseDrag` for an already computed result (vertex delete, add hole, conversions through `commitArea`). */
export function releaseResult(room: EditRoom, kind: AreaEditKind, areaId: string, r: DragResult | DragMissing): ReleaseResult {
  if (!r.ok || r.area === null) return { ok: false, reverted: true, room, issue: r.issues[0]! };
  if (!r.changed) return { ok: true, room, area: r.area, changed: false, issues: [] };
  return commitArea(room, kind, areaId, r.area);
}

/** Replaces one area (an explicit conversion, a vertex edit) and validates the new list once. */
export function commitArea(room: EditRoom, kind: AreaEditKind, areaId: string, area: EditableArea): ReleaseResult & { ok: true } {
  const list = listOf(room, kind).map((a) => (a.id === areaId ? area : a));
  const next: EditRoom = kind === 'raised' ? { ...room, raisedAreas: list as RaisedArea[] } : { ...room, ceilingAreas: list as CeilingArea[] };
  const issues = kind === 'raised' ? validateRaisedAreas(next) : validateCeilingAreas(next);
  return { ok: true, room: next, area, changed: true, issues };
}

/** Area (m²) of an area's region, holes subtracted (the "ring sum = outer - holes" rule). */
export const areaRegionArea = (area: EditableArea): number => regionArea(raisedRegion(area));
