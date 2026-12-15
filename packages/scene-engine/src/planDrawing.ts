import { effectiveOpeningKind, type OpeningKind, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { isOutdoorSpace } from './outdoorSpaces';
import type { DollhouseInput } from './homeDollhouse';
import { homePlan, homeSpaceVoids, type HomePlan, type PlanDoor, type PlanRoom, type PlanVoid, type PlanWall } from './homePlan';
import type { SpaceVoid } from './homeVoids';
import { signedArea } from './polygon';
import { homeViewAngle, rotatePlanPoint } from './homeView';
import { levelFloorReference } from './levelFloor';
import {
  commaNumber,
  formatArea,
  formatKot,
  hasPlanPolygon,
  PLAN_EXPORT_KOT_NOTE,
  PLAN_EXPORT_NOTICE,
  PLAN_EXPORT_OUTER_WALL_NOTE,
  PLAN_EXPORT_TOLERANCE_NOTE,
  planLevels,
  planRoomNumbers,
  type PlanLevelInfo,
} from './planCommon';
import { PLAN_DIM_TICK } from './planAnnotation';
import { planTextWidth } from './planTextMetrics';
import { raisedOutline } from './raisedAreas';
import { sharedWalls, type SharedWalls } from './sharedWalls';
import type { PlanStair } from './homeStairs';
import {
  furnitureEntities,
  furnitureKey,
  furnitureLegendEntities,
  furnitureNumbers,
  furnitureShape,
  PLAN_FURNITURE_LAYERS,
  type PlanDrawingFurniture,
  type PlanFurnitureInput,
  type PlanFurnitureLegendRow,
} from './planFurniture';

/**
 * P3-8c §3: the drawing model of a home level (pure, renderer neutral). One `PlanDrawing` feeds the DXF writer
 * (`planDrawingToDxf`) and later the SVG/PDF sheet.
 *
 * Frame: millimetres, x to the right and y DOWN the page (the web plan's frame, home z turned by `homeViewAngle`), so the
 * SVG renderer can use it as it is. The DXF writer maps DXF X = x and DXF Y = -y (the plan's "up" is -z), which is not a
 * mirror. Every level of a home uses the same rotation (`homeViewAngle(input)` of the whole home) and the same translation
 * (the minimum corner of all placed rooms of all levels is (0, 0)), so levels overlay and stairs line up.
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
/** PRO-V1-4 D6/R4: shortest dimensioned room edge, and the dimension line's distance from the face at annotation scale 1 (mm). */
export const PLAN_DIM_MIN_EDGE = 300;
export const PLAN_DIM_OFFSET = 200;
/** Longest home, level or room name written on the drawing, characters. */
export const PLAN_NAME_MAX = 60;
const clipName = (s: string): string => [...s].slice(0, PLAN_NAME_MAX).join('');

export type PlanEntity =
  | { kind: 'polyline'; layer: string; points: PlanPoint[]; closed: boolean; dashed?: boolean }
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

export interface PlanDrawingRoom {
  spaceId: string;
  levelId: string;
  /** `Z-01`; the label's first line. */
  number: string;
  name: string;
  /** Closed outline, mm. */
  polygon: PlanPoint[];
  /** m². */
  area: number;
  netArea: number;
  overlaps: boolean;
}
export interface PlanDrawingReport {
  /** Rooms on the shown levels that are not drawn (unplaced or invalid), with their scanned net areas. */
  unplaced: { spaceId: string; name: string; netArea: number; invalid: boolean }[];
  overlapping: { spaceId: string; number: string; name: string }[];
  /** Doors drawn without a known swing (type DOOR, kind DOOR), by room. */
  unknownSwings: { spaceId: string; number: string; count: number }[];
  /** Doors of two rooms drawn once: kept room, left-out room. */
  unmatchedDoors: { keptSpaceId: string; keptNumber: string; droppedSpaceId: string; droppedNumber: string }[];
  /** PRO-V1-3: furniture items whose room is not a drawn room of the home (unknown, unplaced or invalid). */
  furnitureNotDrawn: number;
}
export interface PlanDrawing {
  units: 'mm';
  title: string;
  /** The level shown; null for the whole home (levels overlaid in one frame). */
  levelId: string | null;
  /** `homeViewAngle` of the whole home, radians. */
  angle: number;
  /** Home-frame metres (after the rotation) that map to (0, 0). */
  origin: Vec2;
  layers: readonly PlanLayer[];
  blocks: PlanBlock[];
  entities: PlanEntity[];
  /**
   * The note lines as written on the drawing (wrapped at 110 characters). In sheet mode the drawing writes no notes: these are then the
   * unwrapped paragraphs, which the sheet wraps once by drawn width.
   */
  notes: string[];
  rooms: PlanDrawingRoom[];
  /** PRO-V1-3: the placed products drawn on this drawing (empty without `options.furniture`). */
  furniture: PlanDrawingFurniture[];
  /** PRO-V1-3: the legend rows of the drawn products, by number (numbers are over the whole home, see `furnitureNumbers`). */
  furnitureLegend: PlanFurnitureLegendRow[];
  /** PRO-V1-4: the relative level mark and name of each shown level, as the level marks write them (also in sheet mode). */
  levelMarks: { kot: string; name: string }[];
  /** PRO-V1-4: the options the in-plan annotation was built with (see PlanDrawingOptions). */
  annotationScale: 1 | 2;
  sheet: boolean;
  report: PlanDrawingReport;
}

export interface PlanDrawingOptions {
  /** Names the drawing title; only what the owner chose. */
  homeName?: string;
  /** Level marked ±0,00; default the level with an entrance connection. */
  zeroLevelId?: string | null;
  /** "dış duvar kalınlığı" in metres, when the user entered one: a dashed outer face on A-WALLNME-, never an area. */
  outerWallThickness?: number | null;
  /** P3-6q: `homeSpaceVoids(input)`, when the caller has them memoised; absent = derived here, `[]` draws none. */
  voids?: readonly SpaceVoid[];
  /** PRO-V1-3: a home design's placed products (`GET /home-designs/:id/furniture`); each is drawn on its room's level. */
  furniture?: PlanFurnitureInput;
  /**
   * PRO-V1-4 D5/R3: k, the factor of every IN-PLAN annotation size (1, the default, plots 2.5/3.5 mm text at 1/50; 2 does the same at
   * 1/100): room label heights and pitch, raised-floor and zone text, furniture numbers, door and window text and its 330 mm offset,
   * void text, the stair label (height and offset) and arrowhead, dimension offset and text. Walls, door arcs, opening ticks and the
   * furniture front tick are geometry and never scale. The DXF export always uses 1.
   */
  annotationScale?: 1 | 2;
  /**
   * PRO-V1-4 R1: for the paper sheet (`planSheet`). The title, the level marks, the notes MTEXT and the furniture legend are not added
   * to `entities`; `notes`, `furnitureLegend` and `levelMarks` carry them as data for the sheet to lay out in paper space.
   */
  sheet?: boolean;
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
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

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

// ----- the drawing --------------------------------------------------------------------------------------------------------

/** Wraps a paragraph at word boundaries; no line is longer than `max` characters unless one word is. */
function wrapText(text: string, max: number): string[] {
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

/**
 * The drawing of one level, or of every level in one frame when `levelId` is null. Unplaced and invalid rooms are not drawn
 * (they are listed in the notes); rooms that overlap another room are drawn and listed.
 */
export function homePlanDrawing(input: DollhouseInput, levelId: string | null, options: PlanDrawingOptions = {}): PlanDrawing {
  const k = options.annotationScale === 2 ? 2 : 1;
  const sheet = options.sheet === true;
  const textHeight = PLAN_TEXT_HEIGHT * k;
  const angle = homeViewAngle(input);
  const levelInfos = planLevels(input, options.zeroLevelId);
  const levelInfo = new Map<string, PlanLevelInfo>(levelInfos.map((l) => [l.id, l]));
  const numbers = planRoomNumbers(input, angle, options.zeroLevelId);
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

  let shared: SharedWalls | null;
  try { shared = sharedWalls(input); } catch { shared = null; }

  const entities: PlanEntity[] = [];
  const rooms: PlanDrawingRoom[] = [];
  const report: PlanDrawingReport = { unplaced: [], overlapping: [], unknownSwings: [], unmatchedDoors: [], furnitureNotDrawn: 0 };
  const furnitureItems = options.furniture?.items ?? [];
  const numbers_ = furnitureNumbers(furnitureItems, PLAN_TEXT_HEIGHT);
  const furniture: PlanDrawingFurniture[] = [];
  const drawnSpaces = new Set<string>();
  const spaceById = new Map(input.spaces.map((s) => [s.id, s]));
  const drawnWallBodies = new Set<string>();
  // P3-6q: the gallery voids are derived once for every level's plan.
  let voids: readonly SpaceVoid[] = options.voids ?? [];
  if (!options.voids) voids = homeSpaceVoids(input); // the plan's and the area table's derivation (placeholder ceiling height, never throws)

  for (const lvl of shown) {
    const plan: HomePlan = homePlan(input, lvl.id, { voids });
    const levelSpaces = input.spaces.filter((s) => s.levelId === lvl.id);
    const planRoomById = new Map<string, PlanRoom>(plan.rooms.map((r) => [r.spaceId, r]));
    const placedIds = new Set(levelSpaces.filter((s) => s.placed && hasPlanPolygon(s)).map((s) => s.id));
    const floorRef = levelFloorReference(input, lvl.id, null) ?? 0;

    // Rooms: outline, label, level mark of a room on its own floor height.
    for (const s of levelSpaces) {
      const pr = planRoomById.get(s.id);
      if (!pr) continue;
      if (!placedIds.has(s.id)) {
        report.unplaced.push({ spaceId: s.id, name: clipName(s.room.name), netArea: pr.netArea, invalid: s.room.invalid });
        continue;
      }
      const number = numbers.get(s.id) ?? '';
      const polygon = pr.polygon.map(P);
      entities.push({ kind: 'polyline', layer: PLAN_LAYER.roomOutline, points: polygon, closed: true });
      drawnSpaces.add(s.id);
      rooms.push({ spaceId: s.id, levelId: lvl.id, number, name: clipName(s.room.name), polygon, area: pr.area, netArea: pr.netArea, overlaps: pr.overlaps });
      if (pr.overlaps) report.overlapping.push({ spaceId: s.id, number, name: clipName(s.room.name) });
      const label: { text: string; height: number; layer: string }[] = [
        { text: number, height: textHeight, layer: PLAN_LAYER.roomText },
        { text: clipName(s.room.name), height: PLAN_NAME_TEXT_HEIGHT * k, layer: PLAN_LAYER.roomText },
        { text: formatArea(pr.netArea), height: textHeight, layer: PLAN_LAYER.roomText },
      ];
      if (typeof s.room.ceilingHeight === 'number' && Number.isFinite(s.room.ceilingHeight)) label.push({ text: `h=${commaNumber(s.room.ceilingHeight)}`, height: textHeight, layer: PLAN_LAYER.roomText });
      const spaceKot = lvl.kot + (s.elevation - floorRef);
      if (Math.abs(spaceKot - lvl.kot) >= 0.02) label.push({ text: formatKot(spaceKot), height: textHeight, layer: PLAN_LAYER.levelMark });
      const gap = 1.5;
      const total = label.reduce((sum, l) => sum + l.height * gap, 0);
      const c = P(pr.labelPoint!);
      let y = c[1] - total / 2;
      for (const l of label) {
        y += l.height * gap;
        entities.push({ kind: 'text', layer: l.layer, at: [c[0], y - l.height * 0.3], height: l.height, text: l.text, align: 'center' });
      }
      // Raised areas: own layer, own relative mark.
      for (const ra of s.room.raisedAreas ?? []) {
        const ring = raisedOutline(ra).map((p) => { const h = spaceToHome(s, 0, p); return P([h.x, h.z]); });
        entities.push({ kind: 'polyline', layer: PLAN_LAYER.raisedFloor, points: ring, closed: true, dashed: true });
        const cx = ring.reduce((sum, p) => sum + p[0], 0) / ring.length, cy = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
        entities.push({ kind: 'text', layer: PLAN_LAYER.levelMark, at: [cx, cy], height: textHeight, text: formatKot(spaceKot + ra.elevation), align: 'center' });
      }
      // Zones (P3-4): dashed outline and name on their own layer; the rest of the room is the room itself.
      for (const z of pr.zones) {
        entities.push({ kind: 'polyline', layer: PLAN_LAYER.zone, points: z.polygon.map(P), closed: true, dashed: true });
        entities.push({ kind: 'text', layer: PLAN_LAYER.zone, at: P(z.labelPoint), height: textHeight, text: clipName(z.name), align: 'center' });
      }
    }

    // Shared wall bodies, cut at their openings.
    for (const body of shared?.bodies ?? []) {
      const la = spaceById.get(body.a.spaceId)?.levelId, lb = spaceById.get(body.b.spaceId)?.levelId;
      if ((la !== lvl.id && lb !== lvl.id) || drawnWallBodies.has(body.id)) continue;
      drawnWallBodies.add(body.id);
      const [p0, p1, p2, p3] = body.polygon;
      const span = body.u1 - body.u0;
      if (!(span > 1e-6)) continue;
      const cuts = body.openings.map((o) => [o.u0 - body.u0, o.u1 - body.u0] as [number, number]);
      for (const [a, b] of remainder(span, cuts)) {
        const ta = a / span, tb = b / span;
        const onA = (t: number): Vec2 => add(p0, mul(sub(p1, p0), t));
        const onB = (t: number): Vec2 => add(p3, mul(sub(p2, p3), t));
        const quad = [onA(ta), onA(tb), onB(tb), onB(ta)].map(P);
        entities.push({ kind: 'polyline', layer: PLAN_LAYER.wall, points: quad, closed: true, dashed: body.confidence === 'low' });
        entities.push({ kind: 'hatch', layer: PLAN_LAYER.wallHatch, loops: [quad] });
      }
    }

    // Interior walls, cut at their own openings; hanging walls dashed and not hatched.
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
        entities.push({ kind: 'polyline', layer: PLAN_LAYER.wall, points: ring, closed: true, dashed: w.hanging });
        if (!w.hanging) entities.push({ kind: 'hatch', layer: PLAN_LAYER.wallHatch, loops: [ring] });
      }
    }
    for (const c of plan.columns) {
      if (!placedIds.has(c.spaceId)) continue;
      const ring = c.polygon.map(P);
      entities.push({ kind: 'polyline', layer: PLAN_LAYER.column, points: ring, closed: true });
      entities.push({ kind: 'hatch', layer: PLAN_LAYER.columnHatch, loops: [ring] });
    }

    // Outer walls: the inner face only, on edges of non-OUTDOOR rooms that no shared body or interior wall covers.
    for (const s of levelSpaces) {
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
          entities.push({ kind: 'line', layer: PLAN_LAYER.wall, a: P(ea), b: P(eb) });
          const t = options.outerWallThickness;
          if (typeof t === 'number' && t > 0) {
            entities.push({ kind: 'line', layer: PLAN_LAYER.outerFaceEstimate, a: P(add(ea, mul(inward, -t))), b: P(add(eb, mul(inward, -t))), dashed: true });
          }
        }
      }
    }

    // Doors and windows.
    const drawn = pickDoors(plan.doors.filter((d) => placedIds.has(d.spaceId)), input, numbers, report).map((d) => {
      // `PlanDoor.inward` of an outer opening is the left normal of the polygon edge: wrong for a clockwise ring.
      const sp = spaceById.get(d.spaceId);
      return d.host === 'outer' && sp && signedArea(sp.room.floorPolygon) < 0 ? { ...d, inward: [-d.inward[0], -d.inward[1]] as Vec2 } : d;
    });
    for (const d of drawn) {
      const thickness = d.host === 'interior' ? wallOf.get(`${d.spaceId}:${d.structureId}`)?.thickness ?? 0.1 : 0.1;
      drawOpening(d, thickness, P, D, entities, k);
      if (d.type === 'DOOR' && effectiveOpeningKind(d) === 'DOOR' && d.swing === 'NONE') {
        const n = numbers.get(d.spaceId) ?? '';
        const e = report.unknownSwings.find((u) => u.spaceId === d.spaceId);
        if (e) e.count++; else report.unknownSwings.push({ spaceId: d.spaceId, number: n, count: 1 });
      }
    }

    // Stairs.
    for (const st of plan.stairs) drawStair(st, P, entities, k);

    // Gallery voids: the outline the stair opening has, on its layer, and the word "BOŞLUK" at the ring's label point.
    for (const v of plan.voids) drawVoid(v, P, entities, k);

    // PRO-V1-3: the placed products of this level's drawn rooms, over everything else.
    for (const it of furnitureItems) {
      const s = spaceById.get(it.spaceId);
      if (!s || s.levelId !== lvl.id || !drawnSpaces.has(s.id)) continue;
      const shape = furnitureShape(it, s, P);
      if (!shape) continue;
      const f: PlanDrawingFurniture = { itemId: it.itemId, spaceId: s.id, levelId: lvl.id, number: numbers_.get(furnitureKey(it))!.number, ...shape };
      furniture.push(f);
      entities.push(...furnitureEntities(f, textHeight));
    }

    // PRO-V1-4: interior dimensions of this level's drawn rooms.
    for (const r of rooms) if (r.levelId === lvl.id) entities.push(...roomDimensions(r.polygon, k));
  }

  // Items whose room is not drawn on any level of the home (an item of another level is simply on that level's sheet).
  const drawableSpace = (id: string) => { const s = spaceById.get(id); return Boolean(s && s.placed && hasPlanPolygon(s) && !s.room.invalid); };
  report.furnitureNotDrawn = furnitureItems.filter((it) => !drawableSpace(it.spaceId)).length;
  const furnitureLegend: PlanFurnitureLegendRow[] = [];
  for (const f of furniture) {
    const entry = [...numbers_.values()].find((n) => n.number === f.number)!;
    const row = furnitureLegend.find((r) => r.number === f.number);
    if (row) row.count++; else furnitureLegend.push({ number: f.number, ...entry.row, count: 1 });
  }
  furnitureLegend.sort((a, b) => a.number - b.number);
  if (furnitureLegend.length > 0 && !sheet) {
    const right = Math.max(0, ...rooms.flatMap((r) => r.polygon.map((p) => p[0])), ...furniture.flatMap((f) => f.polygon.map((p) => p[0])));
    entities.push(...furnitureLegendEntities(furnitureLegend, [right + 1000, 0], PLAN_TEXT_HEIGHT, PLAN_NAME_TEXT_HEIGHT));
  }

  report.unplaced.sort((a, b) => a.name.localeCompare(b.name, 'tr') || byId(a.spaceId, b.spaceId));
  report.overlapping.sort((a, b) => byId(a.number, b.number) || byId(a.spaceId, b.spaceId));
  report.unknownSwings.sort((a, b) => byId(a.number, b.number));

  // Level marks, title and notes above the plan.
  const notes = buildNotes(report, options, spaceById, furniture.length > 0);
  const levelName = levelId === null ? null : levelInfo.get(levelId)?.name ?? null;
  const title = [clipName(options.homeName?.trim() ?? ''), levelName === null ? null : clipName(levelName)].filter(Boolean).join(' - ') || 'Rölöve taslağı';
  const levelMarks = shown.map((l) => ({ kot: formatKot(l.kot), name: clipName(l.name) }));
  const noteLines = notes.flatMap((n) => wrapText(n, 110));
  // Sheet mode (R1): the sheet draws the title block, level marks, notes and legend in paper space, so none of them is an entity.
  if (!sheet) {
    let y = -300;
    levelMarks.forEach((l, i) => {
      const at: PlanPoint = [0, y - i * 450];
      entities.push({ kind: 'insert', layer: PLAN_LAYER.levelMark, block: 'ROLOVE_LEVELMARK', at, scale: [1, 1], rotation: 0 });
      entities.push({ kind: 'text', layer: PLAN_LAYER.levelMark, at: [400, at[1] - 100], height: PLAN_NAME_TEXT_HEIGHT, text: `${l.kot}  ${l.name}` });
    });
    y -= shown.length * 450 + 300;
    entities.push({ kind: 'text', layer: PLAN_LAYER.note, at: [0, y], height: PLAN_NAME_TEXT_HEIGHT, text: title });
    // The notes MTEXT is anchored at its top and grows DOWN the page (towards the plan), so the block sits above the title:
    // its bottom edge is 300 mm over the top of the title text.
    const noteHeight = noteLines.length * PLAN_TEXT_HEIGHT * PLAN_NOTE_LINE_SPACING;
    const noteTop = y - PLAN_NAME_TEXT_HEIGHT - 300 - noteHeight;
    entities.push({ kind: 'mtext', layer: PLAN_LAYER.note, at: [0, noteTop], height: PLAN_TEXT_HEIGHT, lines: noteLines });
  }

  return {
    units: 'mm', title, levelId, angle, origin: [minX, minZ], layers: furniture.length > 0 ? [...PLAN_LAYERS, ...PLAN_FURNITURE_LAYERS] : PLAN_LAYERS,
    blocks: PLAN_BLOCKS.map((b) => ({ ...b })), entities, notes: sheet ? notes : noteLines, rooms, furniture, furnitureLegend, levelMarks, annotationScale: k, sheet, report,
  };
}

function buildNotes(report: PlanDrawingReport, options: PlanDrawingOptions, spaces: ReadonlyMap<string, { room: { name: string } }>, hasFurniture: boolean): string[] {
  const notes = [PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE];
  if (typeof options.outerWallThickness === 'number' && options.outerWallThickness > 0) notes.push(PLAN_EXPORT_OUTER_WALL_NOTE);
  if (report.unknownSwings.length > 0) {
    notes.push(`Kapı açılımı belirsiz: ${report.unknownSwings.map((u) => `${u.number} ${clipName(spaces.get(u.spaceId)?.room.name ?? '')} (${u.count})`.replace('  ', ' ')).join(', ')}.`);
  }
  if (report.unplaced.length > 0) {
    notes.push(`Planda yer almayan odalar: ${report.unplaced.map((u) => (u.invalid ? `${u.name} (geçersiz)` : `${u.name} (${formatArea(u.netArea)})`)).join(', ')}.`);
  }
  if (report.overlapping.length > 0) notes.push(`Üst üste binen odalar: ${report.overlapping.map((o) => `${o.number} ${o.name}`).join(', ')}.`);
  if (report.unmatchedDoors.length > 0) {
    notes.push(`Eşlenmemiş kapı: ${report.unmatchedDoors.map((d) => `${d.keptNumber} / ${d.droppedNumber}`).join(', ')} (iki odanın kapısı tek çizildi).`);
  }
  if (hasFurniture) notes.push('Mobilya: ürünün üstten dış ölçü kutusu (kontur değil); çizgi ön yüzü gösterir, kesikli çizilenler 1 m üstündedir. Numaralar lejanttadır.');
  if (report.furnitureNotDrawn > 0) notes.push(`Planda çizilemeyen ürün: ${report.furnitureNotDrawn} (odası planda yok).`);
  const unknownProducts = options.furniture?.unknownProducts ?? 0;
  if (unknownProducts > 0) notes.push(`Katalogda artık bulunmayan ürün: ${unknownProducts} (çizilmedi).`);
  notes.push(PLAN_EXPORT_KOT_NOTE);
  notes.push('Ölçü yazıları: kapı genişlik/yükseklik, pencere genişlik/yükseklik/denizlik (cm).');
  return notes;
}

/**
 * One symbol per connected pair: the connection's A door, or B's when A has no swing and B has one (each door's swing is
 * already in the home frame, so B's leaf opens into B's room). Unpaired doors within 0.15 m of each other and within
 * 0.10 m of width are drawn once, from the lower room number.
 */
function pickDoors(doors: readonly PlanDoor[], input: DollhouseInput, numbers: ReadonlyMap<string, string>, report: PlanDrawingReport): PlanDoor[] {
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

function drawOpening(d: PlanDoor, thickness: number, P: (v: Vec2) => PlanPoint, D: (v: Vec2) => Vec2, out: PlanEntity[], k: 1 | 2): void {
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
  out.push({ kind: 'text', layer: isWindowLayer ? PLAN_LAYER.windowText : PLAN_LAYER.doorText, at: textAt(330 * k), height: PLAN_TEXT_HEIGHT * k, text, rotation: readable(along), align: 'center' });

  const tick = (at: PlanPoint, layer: string) => out.push({ kind: 'line', layer, a: [at[0] - n[0] * 100, at[1] - n[1] * 100], b: [at[0] + n[0] * 100, at[1] + n[1] * 100] });
  if (d.type === 'OPENING' || kind === 'PASSAGE') {
    tick(pa, PLAN_LAYER.opening);
    tick(pb, PLAN_LAYER.opening);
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

/** Even-odd point in ring (a point exactly on the outline may go either way). */
function insideRing(pt: PlanPoint, ring: readonly PlanPoint[]): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/**
 * PRO-V1-4 D6/R4/R5: the interior dimensions of one room outline (mm, y down). Each edge of at least PLAN_DIM_MIN_EDGE gets one, its
 * points ordered so that the dimension's normal points into the room (from the ring's orientation: the interior of a ring with a
 * positive shoelace sum lies on the left normal (−dy, dx) of every edge), offset PLAN_DIM_OFFSET·k, text in whole centimetres.
 * An edge is skipped when the room already has a dimensioned edge parallel to it within ±2° with the same text (opposite sides of a
 * rectangle, R5), and when the dimension line's midpoint would fall outside the room (a short jog of a narrow room). Interior faces
 * only: no exterior or overall dimensions (the outer face is an estimate).
 */
export function roomDimensions(polygon: readonly PlanPoint[], k: 1 | 2 = 1): PlanEntity[] {
  const out: PlanEntity[] = [];
  if (polygon.length < 3) return out;
  const ccw = signedArea(polygon as PlanPoint[]) > 0;
  const kept: { angle: number; text: string }[] = [];
  const PARALLEL = (2 * Math.PI) / 180;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!, q = polygon[(i + 1) % polygon.length]!;
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!(L >= PLAN_DIM_MIN_EDGE)) continue;
    // Half a centimetre rounds up even after float noise: scanned sizes are whole millimetres (1515 mm is "152"), and a turned copy of
    // the same room must get the same texts (and so the same dedupe).
    const text = String(Math.round(L / 10 + 1e-6));
    const angle = ((Math.atan2(q[1] - p[1], q[0] - p[0]) % Math.PI) + Math.PI) % Math.PI;
    const parallel = (a: number) => { const d = Math.abs(a - angle); return Math.min(d, Math.PI - d) <= PARALLEL; };
    if (kept.some((e) => e.text === text && parallel(e.angle))) continue;
    // The text and a tick at each end must fit the edge, or the text spills past the ticks into the side walls (a 40 cm return at 1/100,
    // where the text is twice as large as at 1/50 but the edge is not).
    const height = PLAN_TEXT_HEIGHT * k;
    if (planTextWidth(text, height) + PLAN_DIM_TICK * height > L) continue;
    const [a, b] = ccw ? [p, q] : [q, p];
    // A short jog of a narrow room (a stair hall's 33 cm return) can put the dimension line outside the room, over its neighbour:
    // such an edge is left undimensioned (the line's midpoint must lie inside the outline).
    const n: PlanPoint = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
    const off = PLAN_DIM_OFFSET * k;
    if (!insideRing([(a[0] + b[0]) / 2 + n[0] * off, (a[1] + b[1]) / 2 + n[1] * off], polygon)) continue;
    kept.push({ angle, text });
    out.push({ kind: 'dimension', layer: PLAN_LAYER.dimension, a: [a[0], a[1]], b: [b[0], b[1]], offset: off, text, height });
  }
  return out;
}

/** A void of a tall room under this level: a closed solid outline (as a stair opening's) and its label, on the stair layer. */
function drawVoid(v: PlanVoid, P: (v: Vec2) => PlanPoint, out: PlanEntity[], k: 1 | 2): void {
  out.push({ kind: 'polyline', layer: PLAN_LAYER.stair, points: v.polygon.map(P), closed: true, dashed: false });
  out.push({ kind: 'text', layer: PLAN_LAYER.stair, at: P(v.labelPoint), height: PLAN_TEXT_HEIGHT * k, text: 'BOŞLUK', align: 'center' });
}

function drawStair(st: PlanStair, P: (v: Vec2) => PlanPoint, out: PlanEntity[], k: 1 | 2): void {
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
