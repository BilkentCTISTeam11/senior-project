import { effectiveOpeningKind, type OpeningKind, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { isOutdoorSpace } from './outdoorSpaces';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import type { HomePlan, PlanDoor, PlanRoom, PlanVoid, PlanWall } from './homePlan';
import { signedArea } from './polygon';
import { homeViewAngle, rotatePlanPoint } from './homeView';
import { formatKot, hasPlanPolygon, planLevels, planRoomNumbers, type PlanLevelInfo } from './planCommon';
import type { PlanDrawingReport } from './planDrawing';
import { raisedOutline } from './raisedAreas';
import { sharedWalls, type SharedWalls } from './sharedWalls';
import type { PlanStair } from './homeStairs';

/**
 * PRO-V2-11 PR 1: the parts of a level drawing that more than one plan sheet needs, moved out of `homePlanDrawing` unchanged: the entity,
 * layer and block model, the frame every level shares, and one function per group of entities (walls, columns, openings, stairs, voids,
 * header). They are separate calls and not one "shell" call because the caller's order of calls is the order of the entities, and so of the
 * DXF handles. Everything is in the frame of `PlanDrawing` (millimetres, x right, y down). Output frozen by `planDrawing.golden.test.ts`.
 */

export type PlanPoint = [number, number];

/** ISO 13567-2 layer names (agent 2 + element 6 + presentation 2 characters; E element, H hatch, T text). */
export const PLAN_LAYER = {
  roomOutline: 'A-SPACE-E-',
  roomText: 'A-SPACE-T-',
  wall: 'A-WALL--E-',
  wallHatch: 'A-WALL--H-',
  outerFaceEstimate: 'A-WALLNME-',
  door: 'A-DOOR--E-',
  doorText: 'A-DOOR--T-',
  window: 'A-WNDW--E-',
  windowText: 'A-WNDW--T-',
  opening: 'A-OPEN--E-',
  stair: 'A-STAIR-E-',
  levelMark: 'A-LEVL--T-',
  note: 'A-NOTE--T-',
  column: 'A-COLS--E-',
  columnHatch: 'A-COLS--H-',
  raisedFloor: 'A-FLOR--E-',
  /** P3-4: zones of an open-plan room, dashed outline and name. */
  zone: 'A-ZONE--E-',
  /** PRO-V1-4: interior room dimensions, written exploded (lines and a text). */
  dimension: 'A-DIMS--T-',
} as const;

export interface PlanLayer {
  name: string;
  /** AutoCAD colour index. */
  color: number;
  /** Hundredths of a millimetre, a standard DXF lineweight. */
  lineweight: number;
}
export const PLAN_LAYERS: readonly PlanLayer[] = [
  { name: PLAN_LAYER.roomOutline, color: 5, lineweight: 25 },
  { name: PLAN_LAYER.roomText, color: 7, lineweight: 13 },
  { name: PLAN_LAYER.wall, color: 7, lineweight: 50 },
  { name: PLAN_LAYER.wallHatch, color: 8, lineweight: 13 },
  { name: PLAN_LAYER.outerFaceEstimate, color: 8, lineweight: 25 },
  { name: PLAN_LAYER.door, color: 3, lineweight: 25 },
  { name: PLAN_LAYER.doorText, color: 7, lineweight: 13 },
  { name: PLAN_LAYER.window, color: 4, lineweight: 25 },
  { name: PLAN_LAYER.windowText, color: 7, lineweight: 13 },
  { name: PLAN_LAYER.opening, color: 6, lineweight: 25 },
  { name: PLAN_LAYER.stair, color: 2, lineweight: 18 },
  { name: PLAN_LAYER.levelMark, color: 1, lineweight: 13 },
  { name: PLAN_LAYER.note, color: 7, lineweight: 13 },
  { name: PLAN_LAYER.column, color: 7, lineweight: 35 },
  { name: PLAN_LAYER.columnHatch, color: 8, lineweight: 13 },
  { name: PLAN_LAYER.raisedFloor, color: 30, lineweight: 18 },
  { name: PLAN_LAYER.zone, color: 94, lineweight: 18 },
  { name: PLAN_LAYER.dimension, color: 7, lineweight: 13 },
];

/** Text heights in model millimetres at 1/50: 2.5 mm plotted and 3.5 mm plotted (room names). */
export const PLAN_TEXT_HEIGHT = 125;
export const PLAN_NAME_TEXT_HEIGHT = 175;
/** Line pitch of the notes MTEXT as a multiple of its text height (AutoCAD's default pitch is 5/3, 1.67); used to place the block. */
export const PLAN_NOTE_LINE_SPACING = 1.7;
/** Longest home, level or room name written on the drawing, characters. */
export const PLAN_NAME_MAX = 60;
export const clipName = (s: string): string => [...s].slice(0, PLAN_NAME_MAX).join('');

export type PlanEntity =
  /**
   * PRO-V2-11. `linetype`, next to `dashed`: the dash-dot line of a hidden LED; `dashed` draws the same as `'dashed'`. `width` (mm of the
   * drawing): a broad line in place of the layer's line weight. `patternScale`: in the DXF the pattern has this scale and runs through the corners.
   */
  | { kind: 'polyline'; layer: string; points: PlanPoint[]; closed: boolean; dashed?: boolean; linetype?: 'dashed' | 'dashdot'; width?: number; patternScale?: number }
  | { kind: 'hatch'; layer: string; loops: PlanPoint[][] }
  | { kind: 'line'; layer: string; a: PlanPoint; b: PlanPoint; dashed?: boolean }
  /** Centre and two points on the circle; the arc runs the short way (at most 180 degrees) from `from` to `to`. */
  | { kind: 'arc'; layer: string; centre: PlanPoint; radius: number; from: PlanPoint; to: PlanPoint }
  | { kind: 'text'; layer: string; at: PlanPoint; height: number; text: string; rotation?: number; align?: 'left' | 'center' }
  /** Top-left anchored, one paragraph per line. */
  | { kind: 'mtext'; layer: string; at: PlanPoint; height: number; lines: string[] }
  /** `rotation` radians in this frame (y down); a negative `scale[1]` mirrors the block along its y axis. */
  | { kind: 'insert'; layer: string; block: string; at: PlanPoint; scale: [number, number]; rotation: number }
  /**
   * PRO-V1-4: a linear dimension of the measured points `a` and `b`. With u = (b − a)/|b − a| and n = (−u.y, u.x) in this frame (u turned
   * by +90° in x/y numbers, which looks clockwise on the y-down page), the dimension line runs from a + offset·n to b + offset·n.
   * Room dimensions order a, b so that n points into the room, so their `offset` is positive. `text` is drawn between the face and the
   * dimension line, centred, readable from the bottom or the right; `height` is its text height. Parts: `dimensionGeometry`.
   */
  | { kind: 'dimension'; layer: string; a: PlanPoint; b: PlanPoint; offset: number; text: string; height: number };

export interface PlanBlock {
  name: string;
  /** Block geometry in block units, y down like the drawing; layer '0' (takes the insert's layer). */
  entities: PlanEntity[];
}

// ----- blocks -----------------------------------------------------------------------------------------------------------

const B = '0';
const bl = (a: PlanPoint, b: PlanPoint): PlanEntity => ({ kind: 'line', layer: B, a, b });
const rectBlock = (x0: number, y0: number, x1: number, y1: number): PlanEntity => ({
  kind: 'polyline', layer: B, closed: true, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
});

/** Wall thickness the window symbols assume, mm (the extruder's convention for outer walls). */
const SYMBOL_DEPTH = 100;

export const PLAN_BLOCKS: readonly PlanBlock[] = [
  // Hinge at the origin, closed leaf along +x (unit width), open leaf along +y, quarter arc between the two free ends.
  { name: 'ROLOVE_DOOR', entities: [bl([0, 0], [0, 1]), { kind: 'arc', layer: B, centre: [0, 0], radius: 1, from: [1, 0], to: [0, 1] }] },
  { name: 'ROLOVE_SLIDING', entities: [bl([0, 0], [0.55, 0]), bl([0.45, -60], [1, -60]), bl([0, 0], [0, -60]), bl([1, 0], [1, -60])] },
  { name: 'ROLOVE_WINDOW', entities: [rectBlock(0, 0, 1, -SYMBOL_DEPTH), bl([0, -SYMBOL_DEPTH / 2], [1, -SYMBOL_DEPTH / 2])] },
  { name: 'ROLOVE_FIXED', entities: [rectBlock(0, 0, 1, -SYMBOL_DEPTH), bl([0, -40], [1, -40]), bl([0, -60], [1, -60])] },
  {
    name: 'ROLOVE_FOLDING',
    entities: [rectBlock(0, 0, 1, -SYMBOL_DEPTH), { kind: 'polyline', layer: B, closed: false, points: [[0, 0], [0.25, -SYMBOL_DEPTH], [0.5, 0], [0.75, -SYMBOL_DEPTH], [1, 0]] }],
  },
  { name: 'ROLOVE_LEVELMARK', entities: [{ kind: 'polyline', layer: B, closed: true, points: [[-120, -200], [120, -200], [0, 0]] }, bl([-250, 0], [250, 0])] },
];

// ----- small geometry ---------------------------------------------------------------------------------------------------

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);
const unit = (a: Vec2): Vec2 => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
export const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The parts of [0, total] not inside any cut, at least `min` long. */
function remainder(total: number, cuts: readonly [number, number][], min = 0.005): [number, number][] {
  const sorted = cuts.map(([a, b]) => [Math.max(0, Math.min(a, b)), Math.min(total, Math.max(a, b))] as [number, number]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  let at = 0;
  for (const [a, b] of sorted) {
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < total) out.push([at, total]);
  return out.filter(([a, b]) => b - a >= min);
}

/** The part [t0, t1] of segment p->q (t in metres from p) that lies inside the box of an interior wall, grown by `grow` across its thickness only (not along its length). */
function segmentInWallBox(p: Vec2, q: Vec2, wall: PlanWall, grow: number): [number, number] | null {
  const dir = unit(sub(wall.b, wall.a));
  const nrm: Vec2 = [-dir[1], dir[0]];
  const local = (v: Vec2): Vec2 => { const d = sub(v, wall.a); return [dot(d, dir), dot(d, nrm)]; };
  const lp = local(p), lq = local(q);
  const L = len(sub(wall.b, wall.a));
  let t0 = 0, t1 = 1;
  const d: Vec2 = [lq[0] - lp[0], lq[1] - lp[1]];
  const clip = (pv: number, dv: number, lo: number, hi: number): boolean => {
    if (Math.abs(dv) < 1e-12) return pv >= lo && pv <= hi;
    let a = (lo - pv) / dv, b = (hi - pv) / dv;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    return t0 <= t1;
  };
  if (!clip(lp[0], d[0], 0, L) || !clip(lp[1], d[1], -(wall.thickness / 2 + grow), wall.thickness / 2 + grow)) return null;
  const e = len(sub(q, p));
  return t1 > t0 ? [t0 * e, t1 * e] : null;
}

/** Wraps a paragraph at word boundaries; no line is longer than `max` characters unless one word is. */
export function wrapText(text: string, max: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (cur && cur.length + 1 + word.length > max) { lines.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) lines.push(cur);
  return lines;
}

const readable = (angle: number): number => {
  let a = angle;
  while (a > Math.PI / 2 + 1e-9) a -= Math.PI;
  while (a <= -Math.PI / 2 + 1e-9) a += Math.PI;
  return a;
};

// ----- the frame ----------------------------------------------------------------------------------------------------------

export interface PlanFrame {
  /** `homeViewAngle` of the whole home, radians. */
  angle: number;
  /** Home-frame metres (after the rotation) that map to (0, 0). */
  origin: Vec2;
  levelInfo: ReadonlyMap<string, PlanLevelInfo>;
  /** Room numbers by space id. */
  numbers: Map<string, string>;
  /** The drawn levels: the chosen one, or all. */
  shown: PlanLevelInfo[];
  /** Home-frame point (metres) to drawing point, and home-frame direction to drawing direction. */
  P: (v: Vec2) => PlanPoint;
  D: (v: Vec2) => Vec2;
}

/** The rotation and translation every level of the home shares, its room numbers and the levels to draw. */
export function planFrame(input: DollhouseInput, levelId: string | null, zeroLevelId?: string | null): PlanFrame {
  const angle = homeViewAngle(input);
  const levelInfos = planLevels(input, zeroLevelId);
  const levelInfo = new Map<string, PlanLevelInfo>(levelInfos.map((l) => [l.id, l]));
  const numbers = planRoomNumbers(input, angle, zeroLevelId);
  const shown = levelInfos.filter((l) => levelId === null || l.id === levelId);

  // One translation for every level: the minimum corner of all placed rooms, turned.
  let minX = Infinity, minZ = Infinity;
  for (const s of input.spaces) {
    if (!s.placed || !hasPlanPolygon(s)) continue;
    for (const p of s.room.floorPolygon) {
      const h = spaceToHome(s, 0, p);
      const r = rotatePlanPoint([h.x, h.z], angle);
      minX = Math.min(minX, r[0]);
      minZ = Math.min(minZ, r[1]);
    }
  }
  if (!Number.isFinite(minX)) { minX = 0; minZ = 0; }
  const P = (v: Vec2): PlanPoint => { const r = rotatePlanPoint(v, angle); return [(r[0] - minX) * 1000, (r[1] - minZ) * 1000]; };
  const D = (v: Vec2): Vec2 => rotatePlanPoint(v, angle);
  return { angle, origin: [minX, minZ], levelInfo, numbers, shown, P, D };
}

/** The home's shared walls, or null when they cannot be derived (the rooms' own walls are then drawn). */
export function planSharedWalls(input: DollhouseInput): SharedWalls | null {
  try { return sharedWalls(input); } catch { return null; }
}

// ----- one level ----------------------------------------------------------------------------------------------------------

/** What the functions below read of the level that is being drawn. */
export interface PlanLevelShell {
  levelId: string;
  plan: HomePlan;
  planRoomById: ReadonlyMap<string, PlanRoom>;
  /** The level's spaces, and the ids of those that are drawn. */
  spaces: readonly DollhouseSpace[];
  placedIds: ReadonlySet<string>;
  spaceById: ReadonlyMap<string, DollhouseSpace>;
  shared: SharedWalls | null;
  P: PlanFrame['P'];
}

/** Raised areas of a room: own layer, own relative mark. `spaceKot` is the room's floor relative to ±0,00, metres. */
export function drawRaisedAreas(s: DollhouseSpace, spaceKot: number, P: PlanFrame['P'], textHeight: number, out: PlanEntity[]): void {
  for (const ra of s.room.raisedAreas ?? []) {
    const ring = raisedOutline(ra).map((p) => { const h = spaceToHome(s, 0, p); return P([h.x, h.z]); });
    out.push({ kind: 'polyline', layer: PLAN_LAYER.raisedFloor, points: ring, closed: true, dashed: true });
    const cx = ring.reduce((sum, p) => sum + p[0], 0) / ring.length, cy = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
    out.push({ kind: 'text', layer: PLAN_LAYER.levelMark, at: [cx, cy], height: textHeight, text: formatKot(spaceKot + ra.elevation), align: 'center' });
  }
}

/** Shared wall bodies, cut at their openings. `drawn` holds the bodies of the levels before this one: a body is drawn once. */
export function drawSharedWalls({ levelId, spaceById, shared, P }: PlanLevelShell, drawn: Set<string>, out: PlanEntity[]): void {
  for (const body of shared?.bodies ?? []) {
    const la = spaceById.get(body.a.spaceId)?.levelId, lb = spaceById.get(body.b.spaceId)?.levelId;
    if ((la !== levelId && lb !== levelId) || drawn.has(body.id)) continue;
    drawn.add(body.id);
    const [p0, p1, p2, p3] = body.polygon;
    const span = body.u1 - body.u0;
    if (!(span > 1e-6)) continue;
    const cuts = body.openings.map((o) => [o.u0 - body.u0, o.u1 - body.u0] as [number, number]);
    for (const [a, b] of remainder(span, cuts)) {
      const ta = a / span, tb = b / span;
      const onA = (t: number): Vec2 => add(p0, mul(sub(p1, p0), t));
      const onB = (t: number): Vec2 => add(p3, mul(sub(p2, p3), t));
      const quad = [onA(ta), onA(tb), onB(tb), onB(ta)].map(P);
      out.push({ kind: 'polyline', layer: PLAN_LAYER.wall, points: quad, closed: true, dashed: body.confidence === 'low' });
      out.push({ kind: 'hatch', layer: PLAN_LAYER.wallHatch, loops: [quad] });
    }
  }
}

/** Interior walls, cut at their own openings; hanging walls dashed and not hatched. Returns the drawn walls by `<space>:<structure>`. */
export function drawInteriorWalls({ plan, placedIds, P }: PlanLevelShell, out: PlanEntity[]): Map<string, PlanWall> {
  const wallOf = new Map<string, PlanWall>();
  for (const w of plan.walls) {
    if (!placedIds.has(w.spaceId)) continue;
    wallOf.set(`${w.spaceId}:${w.structureId}`, w);
    const dir = unit(sub(w.b, w.a));
    const nrm: Vec2 = [-dir[1], dir[0]];
    const L = len(sub(w.b, w.a));
    const cuts: [number, number][] = plan.doors
      .filter((d) => d.host === 'interior' && d.spaceId === w.spaceId && d.structureId === w.structureId)
      .map((d) => [dot(sub(d.a, w.a), dir), dot(sub(d.b, w.a), dir)] as [number, number]);
    const h = w.thickness / 2;
    for (const [a, b] of remainder(L, cuts)) {
      const ring = [add(add(w.a, mul(dir, a)), mul(nrm, h)), add(add(w.a, mul(dir, b)), mul(nrm, h)), add(add(w.a, mul(dir, b)), mul(nrm, -h)), add(add(w.a, mul(dir, a)), mul(nrm, -h))].map(P);
      out.push({ kind: 'polyline', layer: PLAN_LAYER.wall, points: ring, closed: true, dashed: w.hanging });
      if (!w.hanging) out.push({ kind: 'hatch', layer: PLAN_LAYER.wallHatch, loops: [ring] });
    }
  }
  return wallOf;
}

export function drawColumns({ plan, placedIds, P }: PlanLevelShell, out: PlanEntity[]): void {
  for (const c of plan.columns) {
    if (!placedIds.has(c.spaceId)) continue;
    const ring = c.polygon.map(P);
    out.push({ kind: 'polyline', layer: PLAN_LAYER.column, points: ring, closed: true });
    out.push({ kind: 'hatch', layer: PLAN_LAYER.columnHatch, loops: [ring] });
  }
}

/** Outer walls: the inner face only, on edges of non-OUTDOOR rooms that no shared body or interior wall covers; with a thickness (metres) also the estimated outer face. */
export function drawOuterWalls({ plan, planRoomById, spaces, placedIds, shared, P }: PlanLevelShell, outerWallThickness: number | null | undefined, out: PlanEntity[]): void {
  for (const s of spaces) {
    if (!placedIds.has(s.id) || isOutdoorSpace(s)) continue;
    const poly = planRoomById.get(s.id)!.polygon;
    // The room side of an edge is its left normal for a counter-clockwise ring and its right normal for a clockwise one.
    const side = signedArea(poly) < 0 ? -1 : 1;
    const sharedIntervals = shared?.byRoom.get(s.id)?.intervals ?? [];
    const interior = plan.walls.filter((w) => w.spaceId === s.id && !w.hanging);
    const outerDoors = plan.doors.filter((d) => d.spaceId === s.id && d.host === 'outer');
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
      const L = len(sub(q, p));
      if (!(L > 1e-6)) continue;
      const dir = unit(sub(q, p));
      const inward: Vec2 = [-dir[1] * side, dir[0] * side];
      const cuts: [number, number][] = sharedIntervals.filter((iv) => iv.wallIndex === i).map((iv) => [iv.u0, iv.u1]);
      for (const w of interior) {
        const r = segmentInWallBox(p, q, w, 0.03);
        if (r) cuts.push(r);
      }
      for (const d of outerDoors) {
        const along = (v: Vec2) => dot(sub(v, p), dir);
        const off = (v: Vec2) => Math.abs(dot(sub(v, p), [-dir[1], dir[0]]));
        if (off(d.a) < 0.02 && off(d.b) < 0.02) cuts.push([along(d.a), along(d.b)]);
      }
      for (const [a, b] of remainder(L, cuts)) {
        const ea = add(p, mul(dir, a)), eb = add(p, mul(dir, b));
        out.push({ kind: 'line', layer: PLAN_LAYER.wall, a: P(ea), b: P(eb) });
        const t = outerWallThickness;
        if (typeof t === 'number' && t > 0) {
          out.push({ kind: 'line', layer: PLAN_LAYER.outerFaceEstimate, a: P(add(ea, mul(inward, -t))), b: P(add(eb, mul(inward, -t))), dashed: true });
        }
      }
    }
  }
}

/** The doors and windows to draw, in drawing order: one per connected pair (`pickDoors`, which fills `report.unmatchedDoors`), `inward` towards the room. */
export function planOpenings({ plan, placedIds, spaceById }: PlanLevelShell, input: DollhouseInput, numbers: ReadonlyMap<string, string>, report: Pick<PlanDrawingReport, 'unmatchedDoors'>): PlanDoor[] {
  return pickDoors(plan.doors.filter((d) => placedIds.has(d.spaceId)), input, numbers, report).map((d) => {
    // `PlanDoor.inward` of an outer opening is the left normal of the polygon edge: wrong for a clockwise ring.
    const sp = spaceById.get(d.spaceId);
    return d.host === 'outer' && sp && signedArea(sp.room.floorPolygon) < 0 ? { ...d, inward: [-d.inward[0], -d.inward[1]] as Vec2 } : d;
  });
}

/** The thickness (metres) of the wall an opening is in, as its symbol needs it. `wallOf`: `drawInteriorWalls`. */
export const openingWallThickness = (d: PlanDoor, wallOf: ReadonlyMap<string, PlanWall>): number =>
  d.host === 'interior' ? wallOf.get(`${d.spaceId}:${d.structureId}`)?.thickness ?? 0.1 : 0.1;

/**
 * One symbol per connected pair: the connection's A door, or B's when A has no swing and B has one (each door's swing is
 * already in the home frame, so B's leaf opens into B's room). Unpaired doors within 0.15 m of each other and within
 * 0.10 m of width are drawn once, from the lower room number.
 */
function pickDoors(doors: readonly PlanDoor[], input: DollhouseInput, numbers: ReadonlyMap<string, string>, report: Pick<PlanDrawingReport, 'unmatchedDoors'>): PlanDoor[] {
  const key = (d: { spaceId: string; openingId: string }) => `${d.spaceId}:${d.openingId}`;
  const byKey = new Map(doors.map((d) => [key(d), d]));
  const connected = new Set<string>();
  const skip = new Set<string>();
  for (const c of input.connections) {
    if (c.kind === 'STAIR' || c.stale || c.openingAId === null) continue;
    const ka = `${c.spaceAId}:${c.openingAId}`;
    const kb = c.spaceBId !== null && c.openingBId !== null ? `${c.spaceBId}:${c.openingBId}` : null;
    const a = byKey.get(ka), b = kb ? byKey.get(kb) : undefined;
    if (a) connected.add(ka);
    if (b && kb) connected.add(kb);
    if (a && b && kb) skip.add(a.swing === 'NONE' && b.swing !== 'NONE' ? ka : kb);
  }
  const out = doors.filter((d) => !skip.has(key(d)));
  // Unpaired doors drawn twice at one spot.
  const num = (id: string) => numbers.get(id) ?? '~';
  const ordered = out.filter((d) => !connected.has(key(d)) && d.type !== 'WINDOW').sort((p, q) => byId(num(p.spaceId), num(q.spaceId)) || byId(key(p), key(q)));
  const kept: PlanDoor[] = [];
  const dropped = new Set<string>();
  for (const d of ordered) {
    const twin = kept.find((k) => k.spaceId !== d.spaceId && Math.hypot(k.centre[0] - d.centre[0], k.centre[1] - d.centre[1]) <= 0.15 && Math.abs(k.width - d.width) < 0.1);
    if (twin) {
      dropped.add(key(d));
      report.unmatchedDoors.push({ keptSpaceId: twin.spaceId, keptNumber: num(twin.spaceId), droppedSpaceId: d.spaceId, droppedNumber: num(d.spaceId) });
    } else kept.push(d);
  }
  return out.filter((d) => !dropped.has(key(d)));
}

const cm = (m: number) => String(Math.round(m * 100));

/** `ceiling`: as a ceiling plan shows it (PRO-V2-11 §3): windows as they are, a door only as its two jambs, and no sizes. */
export function drawOpening(d: PlanDoor, thickness: number, P: (v: Vec2) => PlanPoint, D: (v: Vec2) => Vec2, out: PlanEntity[], k: 1 | 2, ceiling = false): void {
  const kind: OpeningKind = effectiveOpeningKind(d);
  const aHome = d.a, bHome = d.b;
  const u = unit(sub(D(bHome), D(aHome))); // along the opening, plan frame
  const n = unit(D(d.inward)); // room side, plan frame
  const pa = P(aHome), pb = P(bHome);
  const w = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
  if (!(w > 1)) return;
  const textAt = (extra: number): PlanPoint => {
    const c: Vec2 = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
    return [c[0] + n[0] * extra, c[1] + n[1] * extra];
  };
  const along = Math.atan2(u[1], u[0]);
  const sideSign = (axis: number) => (dot(n, [-Math.sin(axis), Math.cos(axis)]) >= 0 ? 1 : -1);
  const isWindowLayer = d.type === 'WINDOW' || kind === 'FIXED_GLAZING' || kind === 'FOLDING_GLAZING' || kind === 'WINDOW';
  const text = d.type === 'WINDOW' ? `${cm(d.width)}/${cm(d.height)}/${cm(d.sillHeight)}` : `${cm(d.width)}/${cm(d.height)}`;
  if (!ceiling) out.push({ kind: 'text', layer: isWindowLayer ? PLAN_LAYER.windowText : PLAN_LAYER.doorText, at: textAt(330 * k), height: PLAN_TEXT_HEIGHT * k, text, rotation: readable(along), align: 'center' });

  const tick = (at: PlanPoint, layer: string) => out.push({ kind: 'line', layer, a: [at[0] - n[0] * 100, at[1] - n[1] * 100], b: [at[0] + n[0] * 100, at[1] + n[1] * 100] });
  if (d.type === 'OPENING' || kind === 'PASSAGE') {
    tick(pa, PLAN_LAYER.opening);
    tick(pb, PLAN_LAYER.opening);
    return;
  }
  if (ceiling && !isWindowLayer) {
    tick(pa, PLAN_LAYER.door);
    tick(pb, PLAN_LAYER.door);
    return;
  }
  if (isWindowLayer) {
    const block = kind === 'FIXED_GLAZING' ? 'ROLOVE_FIXED' : kind === 'FOLDING_GLAZING' ? 'ROLOVE_FOLDING' : 'ROLOVE_WINDOW';
    // Interior walls: the symbol sits on the wall face of the room side, so it spans the wall.
    const at: PlanPoint = d.host === 'interior' ? [pa[0] + n[0] * (thickness * 500), pa[1] + n[1] * (thickness * 500)] : pa;
    out.push({ kind: 'insert', layer: PLAN_LAYER.window, block, at, scale: [w, sideSign(along)], rotation: along });
    return;
  }
  if (kind === 'SLIDING_DOOR') {
    const at: PlanPoint = d.host === 'interior' ? [pa[0] + n[0] * (thickness * 500), pa[1] + n[1] * (thickness * 500)] : pa;
    out.push({ kind: 'insert', layer: PLAN_LAYER.door, block: 'ROLOVE_SLIDING', at, scale: [w, sideSign(along)], rotation: along });
    return;
  }
  if (d.swing === 'NONE') {
    // Swing unknown: jamb ticks and a thin leaf line in the opening, no arc.
    tick(pa, PLAN_LAYER.door);
    tick(pb, PLAN_LAYER.door);
    out.push({ kind: 'line', layer: PLAN_LAYER.door, a: pa, b: pb });
    return;
  }
  const hingeAtEnd = d.swing.endsWith('RIGHT');
  const hinge = hingeAtEnd ? pb : pa;
  const closed: Vec2 = hingeAtEnd ? [-u[0], -u[1]] : u;
  const toward: Vec2 = d.swing.startsWith('INWARD') ? n : [-n[0], -n[1]];
  const theta = Math.atan2(closed[1], closed[0]);
  out.push({ kind: 'insert', layer: PLAN_LAYER.door, block: 'ROLOVE_DOOR', at: hinge, scale: [w, (dot(toward, [-Math.sin(theta), Math.cos(theta)]) >= 0 ? 1 : -1) * w], rotation: theta });
}

/** A void of a tall room under this level: a closed solid outline (as a stair opening's) and its label, on the stair layer. */
export function drawVoid(v: PlanVoid, P: (v: Vec2) => PlanPoint, out: PlanEntity[], k: 1 | 2): void {
  out.push({ kind: 'polyline', layer: PLAN_LAYER.stair, points: v.polygon.map(P), closed: true, dashed: false });
  out.push({ kind: 'text', layer: PLAN_LAYER.stair, at: P(v.labelPoint), height: PLAN_TEXT_HEIGHT * k, text: 'BOŞLUK', align: 'center' });
}

export function drawStair(st: PlanStair, P: (v: Vec2) => PlanPoint, out: PlanEntity[], k: 1 | 2): void {
  const L = PLAN_LAYER.stair;
  const ring = (r: readonly Vec2[], closed: boolean, dashed: boolean) => out.push({ kind: 'polyline', layer: L, points: r.map(P), closed, dashed });
  const arrow = (pts: readonly Vec2[]) => {
    ring(pts, false, false);
    const n = pts.length;
    if (n < 2) return;
    const tip = P(pts[n - 1]!), tail = P(pts[n - 2]!);
    const d = unit([tip[0] - tail[0], tip[1] - tail[1]]);
    const perp: Vec2 = [-d[1], d[0]];
    const [len_, wid] = [250 * k, 100 * k];
    out.push({ kind: 'polyline', layer: L, closed: false, points: [[tip[0] - d[0] * len_ + perp[0] * wid, tip[1] - d[1] * len_ + perp[1] * wid], tip, [tip[0] - d[0] * len_ - perp[0] * wid, tip[1] - d[1] * len_ - perp[1] * wid]] });
  };
  const label = (at: Vec2, text: string) => { const p = P(at); out.push({ kind: 'text', layer: L, at: [p[0] + 150 * k, p[1]], height: PLAN_TEXT_HEIGHT * k, text }); };
  if (st.role === 'up') {
    ring(st.footprint, true, false);
    for (const t of st.treadLines) out.push({ kind: 'line', layer: L, a: P(t.a), b: P(t.b), dashed: t.dashed });
    if (st.breakLine) out.push({ kind: 'line', layer: L, a: P(st.breakLine[0]), b: P(st.breakLine[1]) });
    arrow(st.arrow);
    label(st.labelPoint, 'Yukarı');
  } else {
    ring(st.footprint, true, true);
    for (const r of st.stairwell) ring(r, true, false);
    if (st.topEdge) out.push({ kind: 'line', layer: L, a: P(st.topEdge[0]), b: P(st.topEdge[1]) });
    arrow(st.arrow);
    label(st.labelPoint, 'Aşağı');
  }
  if (st.well) for (const r of st.well.outline) ring(r, true, false);
  for (const r of st.railings) ring(r, false, false);
  for (const r of st.wallRails ?? []) ring(r, false, false);
}

// ----- the header ---------------------------------------------------------------------------------------------------------

/** Level marks, title and notes above the plan, `noteLines` already wrapped. */
export function drawHeader(title: string, levelMarks: readonly { kot: string; name: string }[], noteLines: string[], out: PlanEntity[]): void {
  let y = -300;
  levelMarks.forEach((l, i) => {
    const at: PlanPoint = [0, y - i * 450];
    out.push({ kind: 'insert', layer: PLAN_LAYER.levelMark, block: 'ROLOVE_LEVELMARK', at, scale: [1, 1], rotation: 0 });
    out.push({ kind: 'text', layer: PLAN_LAYER.levelMark, at: [400, at[1] - 100], height: PLAN_NAME_TEXT_HEIGHT, text: `${l.kot}  ${l.name}` });
  });
  y -= levelMarks.length * 450 + 300;
  out.push({ kind: 'text', layer: PLAN_LAYER.note, at: [0, y], height: PLAN_NAME_TEXT_HEIGHT, text: title });
  // The notes MTEXT is anchored at its top and grows DOWN the page (towards the plan), so the block sits above the title:
  // its bottom edge is 300 mm over the top of the title text.
  const noteHeight = noteLines.length * PLAN_TEXT_HEIGHT * PLAN_NOTE_LINE_SPACING;
  const noteTop = y - PLAN_NAME_TEXT_HEIGHT - 300 - noteHeight;
  out.push({ kind: 'mtext', layer: PLAN_LAYER.note, at: [0, noteTop], height: PLAN_TEXT_HEIGHT, lines: noteLines });
}
