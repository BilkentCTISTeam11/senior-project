import {
  DEFAULT_COLUMN_SIZE, DEFAULT_INTERIOR_WALL_LENGTH, DEFAULT_INTERIOR_WALL_THICKNESS, MAX_STRUCTURES, OPENING_END_MARGIN,
  STRUCTURE_LIMITS, convexPolygonsOverlap, doorSwingPolygon, ensureCounterClockwise, findFreeOffsetOnWall, interiorWallFromAttachment, openingsOverlap, polygonArea,
  signedArea, validatePolygon, validateStructures, wallsOf, type WallSegment,
} from '@keyif/scene-engine';
import {
  ROOM_CEILING_MAX, ROOM_CEILING_MIN, RoomDocumentSchema, rectangularRoomPolygon,
  type RoomDocument, type RoomOpening, type RoomStructure, type Vec2,
} from '@keyif/scene-schema';
import { promptText, safeNote } from '../propose/sanitize';
import { MAX_PLAN_NOTES, type PlanOpening, type PlanStructure, type RoomPlan } from './room-plan.schema';

/**
 * AI-05 normaliser: pure (no Nest, no DB, no clock). The model decides WHAT the room is; this file decides every coordinate,
 * offset and limit, with the same rules `RoomsService.buildDocument` enforces, so an `ok` draft is accepted by the create
 * endpoints unchanged. Conventions: metres, x east, z south (north-up plan), wall i runs from polygon[i] to polygon[i+1],
 * canonical rectangle walls 0..3 = N, E, S, W.
 */
export type Locale = 'tr' | 'en';
export type NoticeParams = Record<string, number | string>;
export interface Notice { code: string; params?: NoticeParams }

export type PlanErrorCode =
  | 'RECT_DIMS' | 'UNIT_RANGE' | 'POLYGON_INVALID' | 'WALL_REF' | 'STRUCTURE_OUTSIDE' | 'STRUCTURE_BLOCKS_OPENING' | 'STRUCTURE_DOOR_SWING';
/** `message` is a fixed server template over numbers only (it goes back to the model on the retry): never model or user text. */
export interface PlanError { code: PlanErrorCode; params?: NoticeParams; message: string }

export type DraftOpening = Omit<RoomOpening, 'id'>;
export type RoomDraft =
  | { kind: 'RECT'; body: { name: string; ceilingHeight: number; width: number; depth: number; openings: DraftOpening[]; structures?: RoomStructure[] } }
  | { kind: 'POLYGON'; body: { name: string; ceilingHeight: number; floorPolygon: Vec2[]; openings: DraftOpening[]; structures?: RoomStructure[] } };

export interface NormalizeContext {
  locale: Locale;
  units?: 'm' | 'cm';
  /** On the final attempt a structure that breaks a rule is dropped with a warning instead of returning an error. */
  finalAttempt?: boolean;
}
export type NormalizeResult =
  | { ok: true; draft: RoomDraft; document: RoomDocument; summary: string; assumptions: Notice[]; warnings: Notice[]; notes: string[] }
  | { ok: false; errors: PlanError[] };

export const DEFAULT_CEILING = 2.7;
export const MAX_OPENINGS = 20;
const GRID_SNAP_AXIS = 0.03;
const NEAR_CORNER = 0.25;
const LINTEL = 0.1;

/**
 * Largest value, in metres, that a real measurement of that kind can have (the create DTO's own bounds or wider). Above it the
 * model almost surely forgot to convert centimetres, so it is an error for the one retry to fix, never a clamp: clamping 90 to
 * 6 would silently build a wrong room. Values between the clamp range (RULES, STRUCTURE_LIMITS, ceiling 2-6) and these limits are
 * ordinary small overshoots and stay clamped with an assumption.
 */
const METRE_LIMIT = {
  ceiling: 10, openingWidth: 6, openingHeight: 6, sill: 3, along: 30, columnSize: 6, inset: 10, wallLength: 30, thickness: 1,
} as const;

/** Pushes one `UNIT_RANGE` error (fixed template over numbers; `units` only picks the hint) and answers true when the value is impossible in metres. */
function makeUnitCheck(units: NormalizeContext['units'], errors: PlanError[]) {
  const hint = units === 'cm' ? 'the text is in centimetres, divide by 100' : 'give metres';
  return (subject: string, params: NoticeParams, field: string, value: number, limit: number): boolean => {
    if (!(value > limit)) return false;
    errors.push({
      code: 'UNIT_RANGE', params: { ...params, field, value: r2(value) },
      message: `UNIT_RANGE: ${subject}${subject ? ' ' : ''}${field} ${num(value)} looks like centimetres, ${hint}`,
    });
    return true;
  };
}
type UnitCheck = ReturnType<typeof makeUnitCheck>;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const floor2 = (v: number): number => Math.floor(v * 100 + 1e-9) / 100;
const num = (v: number): string => String(r2(v));

const DEFAULT_NAME: Record<Locale, string> = { tr: 'Yeni oda', en: 'New room' };

interface TypeRule {
  w: [number, number]; h: [number, number]; sill: [number, number];
  def: { w: number; h: number; sill: number; swing: RoomOpening['swing'] };
}
export type WindowSize = PlanOpening['size'];
/**
 * E6g: catalogue-standard window sizes (frame-inclusive, metres) for a window whose width the model did not give, chosen by
 * the plan's `size` hint. DEFAULT and WIDE are sizes the eval catalogue and the room templates use, so a drafted window
 * takes a catalogue window as is; NARROW is the last step down for a short wall. Fixed constants (orchestrator default for
 * E6 open question 2); reading them from the live catalogue is a later task.
 */
export const WINDOW_SIZES: Readonly<Record<WindowSize, { w: number; h: number }>> = {
  DEFAULT: { w: 1.4, h: 1.25 },
  WIDE: { w: 1.8, h: 1.3 },
  NARROW: { w: 0.8, h: 1.2 },
};
/** The next smaller standard size, or null below NARROW. */
const SMALLER: Readonly<Record<WindowSize, WindowSize | null>> = { WIDE: 'DEFAULT', DEFAULT: 'NARROW', NARROW: null };

// Sizes tighter than the DTO's 0.3-6 / 0-3 so the model cannot produce a 6 m door; defaults are the configurator's own.
// A window's width and height always come from WINDOW_SIZES (by its hint); RULES.WINDOW.def mirrors DEFAULT, only sill and swing are read.
const RULES: Record<PlanOpening['type'], TypeRule> = {
  DOOR: { w: [0.6, 2.4], h: [1.8, 3.0], sill: [0, 0], def: { w: 0.9, h: 2.1, sill: 0, swing: 'INWARD_LEFT' } },
  WINDOW: { w: [0.4, 4.0], h: [0.4, 2.5], sill: [0, 1.5], def: { ...WINDOW_SIZES.DEFAULT, sill: 0.9, swing: 'NONE' } },
  OPENING: { w: [0.6, 6], h: [1.8, 3.0], sill: [0, 1.5], def: { w: 1.0, h: 2.1, sill: 0, swing: 'NONE' } },
};

function addNotice(list: Notice[], code: string, params?: NoticeParams): void {
  const key = JSON.stringify([code, params ?? null]);
  if (list.some((n) => JSON.stringify([n.code, n.params ?? null]) === key)) return;
  list.push(params ? { code, params } : { code });
}

// ───────────────────────────── shape ─────────────────────────────

interface Shape {
  kind: 'RECT' | 'POLYGON';
  /** Counter-clockwise (positive shoelace), anchored at the origin, on the 1 cm grid. */
  polygon: Vec2[];
  width: number;
  depth: number;
  /** Model edge index -> final wall index, or null when it does not exist (or is a zero-length edge, see `isDegenerateEdge`). */
  modelEdgeToWall: (edge: number) => number | null;
  /** True for a model edge that exists but has no length: a repeated closing vertex or a consecutive duplicate. */
  isDegenerateEdge: (edge: number) => boolean;
  /** True when the wall runs the other way from the model's edge (the list was reversed). */
  edgeFlip: boolean;
  edgeCount: number;
}

function axisSnap(values: number[]): { values: number[]; changed: boolean } {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const sorted = [...counts.keys()].sort((a, b) => a - b);
  const rep = new Map<number, number>();
  let cluster: number[] = [];
  const flush = () => {
    if (cluster.length === 0) return;
    const best = cluster.reduce((a, b) => ((counts.get(b) ?? 0) > (counts.get(a) ?? 0) ? b : a));
    for (const v of cluster) rep.set(v, best);
    cluster = [];
  };
  for (const v of sorted) {
    if (cluster.length > 0 && v - cluster[0]! > GRID_SNAP_AXIS + 1e-9) flush();
    cluster.push(v);
  }
  flush();
  const out = values.map((v) => rep.get(v) ?? v);
  return { values: out, changed: out.some((v, i) => v !== values[i]) };
}

const samePoint = (a: Vec2, b: Vec2): boolean => a[0] === b[0] && a[1] === b[1];

function resolveShape(plan: RoomPlan, assumptions: Notice[], errors: PlanError[]): Shape | null {
  if (plan.shapeKind === 'RECT') {
    const width = r2(plan.width);
    const depth = r2(plan.depth);
    let bad = false;
    for (const [field, value] of [['width', width], ['depth', depth]] as const) {
      if (!(value >= 1 && value <= 30)) {
        bad = true;
        errors.push({ code: 'RECT_DIMS', params: { field, value }, message: `RECT_DIMS: ${field} ${num(value)} is outside 1-30 metres, give metres` });
      }
    }
    if (bad) return null;
    return { kind: 'RECT', polygon: rectangularRoomPolygon(width, depth), width, depth, modelEdgeToWall: (e) => (e >= 0 && e < 4 ? e : null), isDegenerateEdge: () => false, edgeFlip: false, edgeCount: 4 };
  }

  const invalid = (issue: string, extra: NoticeParams = {}, text = ''): null => {
    errors.push({ code: 'POLYGON_INVALID', params: { issue, ...extra }, message: `POLYGON_INVALID: ${text || issue}` });
    return null;
  };
  const snapped = plan.vertices.map((v) => [r2(v.x), r2(v.z)] as Vec2);
  const xs = axisSnap(snapped.map((p) => p[0]));
  const zs = axisSnap(snapped.map((p) => p[1]));
  if (xs.changed || zs.changed) addNotice(assumptions, 'POLYGON_AXIS_SNAPPED');
  const pts = snapped.map((_, i) => [xs.values[i]!, zs.values[i]!] as Vec2);

  // Drop consecutive duplicates and a repeated closing vertex, remembering where every model vertex went.
  const kept: Vec2[] = [];
  const map: number[] = [];
  for (const p of pts) {
    const last = kept.at(-1);
    if (last && samePoint(last, p)) map.push(kept.length - 1);
    else { kept.push(p); map.push(kept.length - 1); }
  }
  while (kept.length > 1 && samePoint(kept[0]!, kept.at(-1)!)) {
    const gone = kept.length - 1;
    kept.pop();
    for (let i = 0; i < map.length; i++) if (map[i] === gone) map[i] = 0;
  }
  const n = kept.length;
  if (n < 3) return invalid('TOO_FEW_VERTICES', { count: n }, `only ${n} distinct corners, at least 3 are needed`);
  if (n > 40) return invalid('TOO_MANY_VERTICES', { count: n }, `${n} corners, at most 40 are allowed`);
  const issues = validatePolygon(kept);
  if (issues.length > 0) {
    const issue = issues[0]!;
    if (issue.code === 'SELF_INTERSECTING') {
      return invalid(issue.code, { edgeA: issue.edgeA, edgeB: issue.edgeB }, `edges ${issue.edgeA} and ${issue.edgeB} cross`);
    }
    if (issue.code === 'DEGENERATE_EDGE') return invalid(issue.code, { edge: issue.edgeIndex }, `edge ${issue.edgeIndex} has no length`);
    return invalid(issue.code, {}, issue.code === 'ZERO_AREA' ? 'the corners enclose no area' : 'too few corners');
  }

  const reversed = !(signedArea(kept) > 0);
  const ccw = ensureCounterClockwise(kept);
  const minX = Math.min(...ccw.map((p) => p[0]));
  const minZ = Math.min(...ccw.map((p) => p[1]));
  const polygon = ccw.map(([x, z]) => [r2(x - minX), r2(z - minZ)] as Vec2);
  const width = Math.max(...polygon.map((p) => p[0]));
  const depth = Math.max(...polygon.map((p) => p[1]));
  if (!(width >= 1 && width <= 30 && depth >= 1 && depth <= 30) || polygonArea(polygon) < 1) {
    return invalid('SIZE_RANGE', { width, depth }, `the room spans ${num(width)} x ${num(depth)} metres with ${num(polygonArea(polygon))} square metres; it must be 1-30 metres each way and at least 1 square metre, give metres`);
  }

  const modelCount = plan.vertices.length;
  const isDegenerateEdge = (edge: number): boolean => edge >= 0 && edge < modelCount && map[edge] === map[(edge + 1) % modelCount];
  const toWall = (edge: number): number | null => {
    if (edge < 0 || edge >= modelCount || isDegenerateEdge(edge)) return null;
    const e = map[edge]!;
    return reversed ? (((n - 2 - e) % n) + n) % n : e;
  };

  // A 4-corner room with only axis-aligned walls is a plain rectangle: walls re-indexed to the canonical order.
  const axisAligned = n === 4 && polygon.every((p, i) => {
    const q = polygon[(i + 1) % 4]!;
    return p[0] === q[0] || p[1] === q[1];
  });
  if (axisAligned) {
    addNotice(assumptions, 'RECT_DETECTED');
    const canonical = rectangularRoomPolygon(width, depth);
    const mid = (poly: readonly Vec2[], i: number): Vec2 => {
      const a = poly[i]!; const b = poly[(i + 1) % poly.length]!;
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    };
    const canonOf = polygon.map((_, j) => {
      const m = mid(polygon, j);
      let best = 0; let bestD = Infinity;
      for (let c = 0; c < 4; c++) {
        const cm = mid(canonical, c);
        const d = Math.hypot(cm[0] - m[0], cm[1] - m[1]);
        if (d < bestD) { bestD = d; best = c; }
      }
      return best;
    });
    return {
      kind: 'RECT', polygon: canonical, width, depth,
      modelEdgeToWall: (edge) => { const w = toWall(edge); return w === null ? null : canonOf[w]!; }, isDegenerateEdge,
      edgeFlip: reversed, edgeCount: 4,
    };
  }
  return { kind: 'POLYGON', polygon, width, depth, modelEdgeToWall: toWall, isDegenerateEdge, edgeFlip: reversed, edgeCount: n };
}

// ───────────────────────────── wall references ─────────────────────────────

const COMPASS_AZIMUTH = { N: 0, E: 90, S: 180, W: 270 } as const;
const azimuthOf = (wall: WallSegment): number => {
  const ox = -wall.inwardNormal[0]; const oz = -wall.inwardNormal[1];
  return ((Math.atan2(ox, -oz) * 180) / Math.PI + 360) % 360;
};
const angleDiff = (a: number, b: number): number => Math.abs((((a - b) % 360) + 540) % 360 - 180);
/** "from the start" of a compass-named wall reads on the north-up plan: west to east, or north to south. */
const readingFlip = (wall: WallSegment): boolean => (Math.abs(wall.dir[0]) >= Math.abs(wall.dir[1]) ? wall.dir[0] < 0 : wall.dir[1] < 0);

interface WallRef { wall: number; flip: boolean }

function makeWallResolver(shape: Shape, walls: WallSegment[], assumptions: Notice[], errors: PlanError[]) {
  return (
    ref: { compass: string; edge: number }, label: 'opening' | 'structure', index: number,
  ): WallRef | null => {
    const fail = (text: string): null => {
      errors.push({ code: 'WALL_REF', params: { target: label, index: index + 1 }, message: `WALL_REF: ${label} ${index + 1} ${text}` });
      return null;
    };
    const hasCompass = ref.compass !== 'NONE';
    const hasEdge = ref.edge >= 0;
    if (hasCompass === hasEdge) return fail('must name exactly one of compass or edge');
    if (hasEdge) {
      if (shape.isDegenerateEdge(ref.edge)) return fail(`names edge ${ref.edge}, which has no length (a repeated corner); use the neighbouring edge`);
      const wall = shape.modelEdgeToWall(ref.edge);
      if (wall === null) return fail(`names edge ${ref.edge} but the room has ${shape.edgeCount} edges`);
      return { wall, flip: shape.edgeFlip };
    }
    const compass = ref.compass as keyof typeof COMPASS_AZIMUTH;
    if (shape.kind === 'RECT') {
      const wall = { N: 0, E: 1, S: 2, W: 3 }[compass];
      return { wall, flip: readingFlip(walls[wall]!) };
    }
    const target = COMPASS_AZIMUTH[compass];
    const candidates = walls.filter((w) => angleDiff(azimuthOf(w), target) < 45 - 1e-6);
    if (candidates.length === 0) return fail(`names compass ${compass} but no wall of the room faces it`);
    const best = candidates.reduce((a, b) => (b.length > a.length + 1e-9 ? b : a));
    if (candidates.length > 1) addNotice(assumptions, 'COMPASS_AMBIGUOUS', { compass, wall: best.index });
    return { wall: best.index, flip: readingFlip(best) };
  };
}

// ───────────────────────────── openings ─────────────────────────────

interface OpeningWork {
  order: number; type: PlanOpening['type']; wall: number; flip: boolean; width: number; height: number; sill: number;
  swing: RoomOpening['swing']; placement: PlanOpening['placement']; distance: number; offset?: number; dropped?: boolean;
  /**
   * A window whose width came from `WINDOW_SIZES` (E6g): the size in use, whether its height was given, whether the size is
   * smaller than the hint (wall fit or placement), and whether its one placement step down is used. One rule for every
   * placement path: a window steps down at most once while it is placed (the wall-fit step before it is separate).
   */
  standard?: { size: WindowSize; heightGiven: boolean; steppedDown: boolean; retried: boolean };
}

/**
 * One step down for a standard-size window that found no room on its wall: the next smaller `WINDOW_SIZES` entry (its height
 * too, unless the model gave one; never taller than the height already fitted under the ceiling). False when there is none.
 */
function stepDown(item: OpeningWork): boolean {
  const next = item.standard && !item.standard.retried ? SMALLER[item.standard.size] : null;
  if (!item.standard || !next) return false;
  item.standard = { ...item.standard, size: next, steppedDown: true, retried: true };
  item.width = WINDOW_SIZES[next].w;
  if (!item.standard.heightGiven) item.height = Math.min(item.height, WINDOW_SIZES[next].h);
  return true;
}

const EXPLICIT = new Set<PlanOpening['placement']>(['FROM_START', 'FROM_END', 'NEAR_START', 'NEAR_END']);
/** The placements that read `distance`. */
const EXPLICIT_FROM = new Set<PlanOpening['placement']>(['FROM_START', 'FROM_END']);

function buildOpenings(
  plan: RoomPlan, walls: WallSegment[], ceiling: number, resolve: ReturnType<typeof makeWallResolver>, unit: UnitCheck,
  assumptions: Notice[], warnings: Notice[],
): OpeningWork[] {
  const items: OpeningWork[] = [];
  const source = plan.openings;
  if (source.length > MAX_OPENINGS) addNotice(warnings, 'OPENINGS_CAPPED');
  source.slice(0, MAX_OPENINGS).forEach((o, order) => {
    // Impossible in metres (a door 90 wide, a sill 120 high): an error for the retry, not a clamp. All checks run so one report lists every field.
    const where = { target: 'opening', index: order + 1 };
    const subject = `opening ${order + 1}`;
    const unitBad = [
      unit(subject, where, 'width', o.width, METRE_LIMIT.openingWidth),
      unit(subject, where, 'height', o.height, METRE_LIMIT.openingHeight),
      unit(subject, where, 'sillHeight', o.sillHeight, METRE_LIMIT.sill),
      EXPLICIT_FROM.has(o.placement) && unit(subject, where, 'distance', o.distance, METRE_LIMIT.along),
    ].some(Boolean);
    const ref = resolve(o, 'opening', order);
    if (!ref || unitBad) return;
    const rule = RULES[o.type];
    const wall = walls[ref.wall]!;
    const drop = (reason: string) => addNotice(warnings, 'OPENING_DROPPED', { type: o.type, wall: ref.wall, reason });
    const clamped = (field: string) => addNotice(assumptions, 'OPENING_CLAMPED', { type: o.type, field });
    const fit = (value: number, [lo, hi]: [number, number], field: string): number => {
      if (value < lo - 1e-9) { clamped(field); return lo; }
      if (value > hi + 1e-9) { clamped(field); return hi; }
      return value;
    };

    const maxWidth = floor2(wall.length - 2 * OPENING_END_MARGIN);
    // E6g: a window without a given width takes a catalogue-standard size from its hint, stepping down (WIDE -> DEFAULT ->
    // NARROW) while it is wider than the wall allows; below NARROW today's clamp or WALL_TOO_SHORT applies. Explicit numbers win.
    let standard: OpeningWork['standard'];
    if (o.type === 'WINDOW' && !(o.width > 0)) {
      let size: WindowSize = o.size;
      while (WINDOW_SIZES[size].w > maxWidth + 1e-9 && SMALLER[size]) size = SMALLER[size]!;
      standard = { size, heightGiven: o.height > 0, steppedDown: size !== o.size, retried: false };
    } else if (!(o.width > 0) || !(o.height > 0)) addNotice(assumptions, 'OPENING_DEFAULT_SIZE', { type: o.type });
    const def = o.type === 'WINDOW' ? WINDOW_SIZES[standard?.size ?? o.size] : rule.def;
    let width = fit(o.width > 0 ? r2(o.width) : def.w, rule.w, 'width');
    let height = fit(o.height > 0 ? r2(o.height) : def.h, rule.h, 'height');
    let sill = fit(o.sillHeight >= 0 ? r2(o.sillHeight) : rule.def.sill, rule.sill, 'sillHeight');
    // A door cannot be swingless: DEFAULT and a model-given NONE both take the default swing, with the same notice.
    const swing = o.type === 'DOOR' && o.swing !== 'DEFAULT' && o.swing !== 'NONE' ? o.swing : rule.def.swing;
    if (o.type === 'DOOR' && (o.swing === 'DEFAULT' || o.swing === 'NONE')) addNotice(assumptions, 'OPENING_SWING_DEFAULT');

    if (width > maxWidth + 1e-9) {
      if (maxWidth < rule.w[0] - 1e-9) return drop('WALL_TOO_SHORT');
      width = maxWidth;
      clamped('width');
    }
    let avail = floor2(ceiling - LINTEL - sill);
    if (height > avail + 1e-9) {
      if (avail < rule.h[0] - 1e-9 && sill > 0) {
        sill = 0;
        clamped('sillHeight');
        avail = floor2(ceiling - LINTEL);
      }
      if (avail < rule.h[0] - 1e-9) return drop('TOO_TALL');
      height = Math.min(height, avail);
      clamped('height');
    }
    items.push({
      order, type: o.type, wall: ref.wall, flip: ref.flip, width, height, sill, swing,
      placement: o.placement, distance: Math.max(0, o.distance), ...(standard ? { standard } : {}),
    });
  });

  const byWall = new Map<number, OpeningWork[]>();
  for (const item of items) byWall.set(item.wall, [...(byWall.get(item.wall) ?? []), item]);
  for (const [wallIndex, group] of byWall) placeOnWall(group, walls[wallIndex]!.length, wallIndex, assumptions, warnings);
  const live = items.filter((i) => !i.dropped).sort((a, b) => a.order - b.order);
  // Reported with the width finally used, after any step down on the wall.
  for (const item of live) {
    if (!item.standard) continue;
    // Below NARROW the width was clamped to the wall: not a catalogue size, so the generic chip (OPENING_CLAMPED says the rest).
    if (Math.abs(item.width - WINDOW_SIZES[item.standard.size].w) < 1e-9) addNotice(assumptions, 'OPENING_STANDARD_SIZE', { type: item.type, width: item.width });
    else addNotice(assumptions, 'OPENING_DEFAULT_SIZE', { type: item.type });
    if (item.standard.steppedDown) addNotice(assumptions, 'OPENING_CLAMPED', { type: item.type, field: 'width' });
  }
  return live;
}

function placeOnWall(group: OpeningWork[], length: number, wallIndex: number, assumptions: Notice[], warnings: Notice[]): void {
  const margin = OPENING_END_MARGIN;
  const placed: { offset: number; width: number }[] = [];
  const drop = (item: OpeningWork, reason: string) => {
    item.dropped = true;
    addNotice(warnings, 'OPENING_DROPPED', { type: item.type, wall: wallIndex, reason });
  };
  const hi = (w: number) => length - w - margin;
  /** The editor's free-slot search; a standard-size window that finds none is retried once with the next smaller size (E6g). */
  const freeFor = (item: OpeningWork): number | null => {
    const free = findFreeOffsetOnWall(placed, length, item.width);
    if (free !== null || !stepDown(item)) return free;
    return findFreeOffsetOnWall(placed, length, item.width);
  };
  const clear = (offset: number, width: number) => !placed.some((p) => openingsOverlap(p, { offset, width }));
  const settle = (item: OpeningWork, offset: number): void => {
    if (!clear(offset, item.width)) {
      let free = findFreeOffsetOnWall(placed, length, item.width);
      // No slot at its size: a standard window steps down once and first tries its requested offset again at the new width.
      if (free === null && stepDown(item)) free = clear(offset, item.width) ? offset : findFreeOffsetOnWall(placed, length, item.width);
      if (free === null) return drop(item, 'NO_FREE_SPACE');
      item.offset = free;
    } else item.offset = offset;
    placed.push({ offset: item.offset, width: item.width });
  };

  // (a) explicit positions, in input order
  for (const item of group.filter((i) => EXPLICIT.has(i.placement))) {
    const fromStart = item.flip ? item.placement === 'FROM_END' || item.placement === 'NEAR_END' : item.placement === 'FROM_START' || item.placement === 'NEAR_START';
    const near = item.placement === 'NEAR_START' || item.placement === 'NEAR_END';
    const d = near ? NEAR_CORNER : item.distance;
    const raw = fromStart ? d : length - d - item.width;
    const offset = Math.min(Math.max(raw, margin), Math.max(margin, hi(item.width)));
    if (Math.abs(offset - raw) > 1e-9) addNotice(assumptions, 'OPENING_CLAMPED', { type: item.type, field: 'offset' });
    settle(item, offset);
  }

  // (b) the rest: even distribution when it fits, else one by one through the editor's own free-slot search
  const auto = group.filter((i) => !EXPLICIT.has(i.placement));
  if (auto.length > 0) {
    const g = auto.length;
    const fitting = (offsets: number[]) => {
      const spans = auto.map((item, j) => ({ offset: offsets[j]!, width: item.width }));
      return spans.every((s, j) =>
        s.offset >= margin - 1e-9 && s.offset + s.width <= length - margin + 1e-9 &&
        !placed.some((p) => openingsOverlap(p, s)) && spans.every((t, k) => k === j || !openingsOverlap(s, t)))
        ? spans : null;
    };
    const centred = () => fitting(auto.map((item, j) => ((j + 1) / (g + 1)) * length - item.width / 2));
    // E6g: equal gaps between the openings and the wall ends; it fits mixed widths where centring on (j+1)/(g+1) cannot.
    const gapped = () => {
      const gap = (length - auto.reduce((sum, item) => sum + item.width, 0)) / (g + 1);
      let cursor = gap;
      return fitting(auto.map((item) => { const at = cursor; cursor += item.width + gap; return at; }));
    };
    let spans = centred();
    if (!spans && auto.some((i) => i.standard)) {
      // A group with standard-size windows: try equal gaps, then every standard window one size down together (a pair the
      // user described alike stays alike: "2 geniş pencere" on 3.5 m becomes 1.40 + 1.40, not 1.80 + 1.40) before falling
      // back to the one-by-one search, so a short wall keeps all its windows where it can.
      const before = auto.map((i) => ({ width: i.width, height: i.height, standard: i.standard }));
      spans = gapped();
      if (!spans && auto.map((item) => stepDown(item)).some(Boolean)) spans = centred() ?? gapped();
      if (!spans) auto.forEach((item, j) => Object.assign(item, before[j]));
    }
    if (spans) {
      auto.forEach((item, j) => { item.offset = spans[j]!.offset; placed.push(spans[j]!); });
      if (g === 1) addNotice(assumptions, 'OPENING_CENTRED', { type: auto[0]!.type });
      else addNotice(assumptions, 'OPENING_DISTRIBUTED', { wall: wallIndex, count: g });
    } else {
      for (const item of auto) {
        const free = freeFor(item);
        if (free === null) { drop(item, 'NO_FREE_SPACE'); continue; }
        item.offset = free;
        placed.push({ offset: free, width: item.width });
        if (Math.abs(free - (length - item.width) / 2) < 1e-9) addNotice(assumptions, 'OPENING_CENTRED', { type: item.type });
      }
    }
  }

  // Snap to 1 cm and resolve the overlaps a snap can create by nudging the later opening along the wall.
  const live = group.filter((i) => !i.dropped).sort((a, b) => a.offset! - b.offset!);
  let previousEnd = -Infinity;
  for (const item of live) {
    let offset = r2(item.offset!);
    if (offset < previousEnd - 1e-9) offset = r2(previousEnd);
    if (offset + item.width > length + 1e-9) {
      offset = Math.max(0, floor2(length - item.width));
      if (offset < previousEnd - 1e-9) { drop(item, 'NO_FREE_SPACE'); continue; }
    }
    item.offset = offset;
    previousEnd = r2(offset + item.width);
  }
}

// ───────────────────────────── structures ─────────────────────────────

function rayLimit(polygon: readonly Vec2[], wallIndex: number, base: Vec2, dir: Vec2): number {
  let best = Infinity;
  polygon.forEach((a, i) => {
    if (i === wallIndex) return;
    const b = polygon[(i + 1) % polygon.length]!;
    const sx = b[0] - a[0]; const sz = b[1] - a[1];
    const denom = dir[0] * sz - dir[1] * sx;
    if (Math.abs(denom) < 1e-12) return;
    const t = ((a[0] - base[0]) * sz - (a[1] - base[1]) * sx) / denom;
    const u = ((a[0] - base[0]) * dir[1] - (a[1] - base[1]) * dir[0]) / denom;
    if (t > 1e-6 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t);
  });
  return best;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

function buildStructures(
  plan: RoomPlan, shape: Shape, walls: WallSegment[], resolve: ReturnType<typeof makeWallResolver>, unit: UnitCheck,
  assumptions: Notice[], warnings: Notice[],
): { structure: RoomStructure; index: number }[] {
  const out: { structure: RoomStructure; index: number }[] = [];
  if (plan.structures.length > MAX_STRUCTURES) addNotice(warnings, 'STRUCTURES_CAPPED');
  const [bboxW, bboxD] = [shape.width, shape.depth];
  plan.structures.slice(0, MAX_STRUCTURES).forEach((s: PlanStructure, index) => {
    const id = `ai-structure-${index + 1}`;
    // Only the fields that matter for the kind are checked (the others are documented as "leave at 0").
    const where = { target: 'structure', index: index + 1 };
    const subject = `structure ${index + 1}`;
    const along = EXPLICIT_FROM.has(s.placement) && unit(subject, where, 'distance', s.distance, METRE_LIMIT.along);
    const unitBad = s.kind === 'COLUMN'
      ? [unit(subject, where, 'size', s.size, METRE_LIMIT.columnSize), unit(subject, where, 'inset', s.inset, METRE_LIMIT.inset), along]
      : [unit(subject, where, 'length', s.length, METRE_LIMIT.wallLength), unit(subject, where, 'thickness', s.thickness, METRE_LIMIT.thickness), along];
    if (unitBad.some(Boolean)) return;
    if (s.kind === 'COLUMN') {
      let size = s.size > 0 ? r2(s.size) : DEFAULT_COLUMN_SIZE;
      if (!(s.size > 0)) addNotice(assumptions, 'STRUCTURE_DEFAULT_SIZE', { kind: 'COLUMN' });
      size = clamp(size, STRUCTURE_LIMITS.COLUMN.minWidth, STRUCTURE_LIMITS.COLUMN.maxWidth);
      const common = { id, kind: 'COLUMN' as const, shape: s.shape, width: size, depth: size };
      if (s.placement === 'ROOM_CENTRE') {
        out.push({ index, structure: { ...common, x: bboxW / 2, z: bboxD / 2, rotationY: 0 } });
        return;
      }
      const ref = resolve(s, 'structure', index);
      if (!ref) return;
      const wall = walls[ref.wall]!;
      const inset = Math.max(0, r2(s.inset));
      const d = Math.max(0, s.distance);
      const start = ref.flip ? s.placement === 'FROM_END' || s.placement === 'NEAR_END' : s.placement === 'FROM_START' || s.placement === 'NEAR_START';
      let along: number;
      if (s.placement === 'NEAR_START' || s.placement === 'NEAR_END') along = start ? 0 : wall.length - size;
      else if (s.placement === 'FROM_START' || s.placement === 'FROM_END') along = start ? d : wall.length - d - size;
      else along = (wall.length - size) / 2;
      along = clamp(along, 0, Math.max(0, wall.length - size));
      const [nx, nz] = wall.inwardNormal;
      const axis = Math.abs(nx) > 1 - 1e-9 || Math.abs(nz) > 1 - 1e-9;
      out.push({
        index,
        structure: {
          ...common,
          x: wall.start[0] + wall.dir[0] * (along + size / 2) + nx * (inset + size / 2),
          z: wall.start[1] + wall.dir[1] * (along + size / 2) + nz * (inset + size / 2),
          rotationY: axis ? 0 : Math.atan2(-nz, nx),
        },
      });
      return;
    }

    // Interior wall: attached to a room wall, built by the editor's own helper.
    const ref = resolve(s, 'structure', index);
    if (!ref) return;
    const wall = walls[ref.wall]!;
    if (!(s.thickness > 0)) addNotice(assumptions, 'STRUCTURE_DEFAULT_SIZE', { kind: 'WALL' });
    const thickness = clamp(s.thickness > 0 ? r2(s.thickness) : DEFAULT_INTERIOR_WALL_THICKNESS, STRUCTURE_LIMITS.WALL.minDepth, STRUCTURE_LIMITS.WALL.maxDepth);
    const half = thickness / 2;
    const d = Math.max(0, s.distance);
    const start = ref.flip ? s.placement === 'FROM_END' || s.placement === 'NEAR_END' : s.placement === 'FROM_START' || s.placement === 'NEAR_START';
    let offset: number;
    if (s.placement === 'NEAR_START' || s.placement === 'NEAR_END') offset = start ? half : wall.length - half;
    else if (s.placement === 'FROM_START' || s.placement === 'FROM_END') offset = start ? d : wall.length - d;
    else offset = wall.length / 2;
    offset = clamp(offset, half, Math.max(half, wall.length - half));
    if (!(s.length > 0)) addNotice(assumptions, 'STRUCTURE_DEFAULT_SIZE', { kind: 'WALL' });
    const base: Vec2 = [wall.start[0] + wall.dir[0] * offset, wall.start[1] + wall.dir[1] * offset];
    const room = rayLimit(shape.polygon, ref.wall, base, wall.inwardNormal);
    const wanted = clamp(s.length > 0 ? r2(s.length) : DEFAULT_INTERIOR_WALL_LENGTH, STRUCTURE_LIMITS.WALL.minWidth, STRUCTURE_LIMITS.WALL.maxWidth);
    const length = floor2(Math.min(wanted, room));
    const built = length >= STRUCTURE_LIMITS.WALL.minWidth - 1e-9
      ? interiorWallFromAttachment(shape.polygon, { wallIndex: ref.wall, offset }, { length, thickness }, id)
      : null;
    if (built) out.push({ index, structure: built });
    else addNotice(warnings, 'STRUCTURE_DROPPED', { kind: 'WALL', reason: 'STRUCTURE_OUTSIDE' });
  });
  return out;
}

// ───────────────────────────── summary ─────────────────────────────

const fmt = (value: number, digits: number, locale: Locale): string => {
  const text = value.toFixed(digits);
  return locale === 'tr' ? text.replace('.', ',') : text;
};

const NOUNS: Record<Locale, { door: [string, string]; window: [string, string]; opening: [string, string]; column: [string, string]; wall: [string, string]; ceiling: string }> = {
  tr: { door: ['kapı', 'kapı'], window: ['pencere', 'pencere'], opening: ['açıklık', 'açıklık'], column: ['kolon', 'kolon'], wall: ['bölme duvarı', 'bölme duvarı'], ceiling: 'tavan' },
  en: { door: ['door', 'doors'], window: ['window', 'windows'], opening: ['opening', 'openings'], column: ['column', 'columns'], wall: ['partition wall', 'partition walls'], ceiling: 'ceiling' },
};

export function buildSummary(
  locale: Locale, name: string, width: number, depth: number, polygon: readonly Vec2[], ceiling: number,
  openings: readonly DraftOpening[], structures: readonly RoomStructure[],
): string {
  const nouns = NOUNS[locale];
  const count = (n: number, noun: [string, string]) => `${n} ${n === 1 ? noun[0] : noun[1]}`;
  const parts = [
    name,
    `${fmt(width, 2, locale)} × ${fmt(depth, 2, locale)} m (${fmt(polygonArea(polygon), 1, locale)} m²)`,
    `${nouns.ceiling} ${fmt(ceiling, 2, locale)} m`,
  ];
  const contents: string[] = [];
  const of = (type: DraftOpening['type']) => openings.filter((o) => o.type === type).length;
  if (of('DOOR')) contents.push(count(of('DOOR'), nouns.door));
  if (of('WINDOW')) contents.push(count(of('WINDOW'), nouns.window));
  if (of('OPENING')) contents.push(count(of('OPENING'), nouns.opening));
  const columns = structures.filter((s) => s.kind === 'COLUMN').length;
  const partitions = structures.filter((s) => s.kind === 'WALL').length;
  if (columns) contents.push(count(columns, nouns.column));
  if (partitions) contents.push(count(partitions, nouns.wall));
  if (contents.length) parts.push(contents.join(', '));
  return parts.join(' · ');
}

// ───────────────────────────── entry point ─────────────────────────────

const PARTITION_DOOR = /(bölme|ara duvar|partition|interior wall).*(kapı|geçit|açıklık|door|opening)|(kapı|geçit|açıklık|door|opening).*(bölme|ara duvar|partition|interior wall)/iu;

const STRUCTURE_ERROR: Record<string, PlanErrorCode | undefined> = {
  STRUCTURE_OUTSIDE: 'STRUCTURE_OUTSIDE', STRUCTURE_BLOCKS_OPENING: 'STRUCTURE_BLOCKS_OPENING', STRUCTURE_DOOR_SWING: 'STRUCTURE_DOOR_SWING',
};
const STRUCTURE_ERROR_TEXT: Record<PlanErrorCode, string> = {
  RECT_DIMS: '', UNIT_RANGE: '', POLYGON_INVALID: '', WALL_REF: '',
  STRUCTURE_OUTSIDE: 'does not lie completely inside the room; move it or make it smaller',
  STRUCTURE_BLOCKS_OPENING: 'covers a door or window; move it along its wall',
  STRUCTURE_DOOR_SWING: 'stands in the swing area of a door; move it along its wall or to another wall',
};

export function normalizeRoomPlan(plan: RoomPlan, ctx: NormalizeContext): NormalizeResult {
  const assumptions: Notice[] = [];
  const warnings: Notice[] = [];
  const errors: PlanError[] = [];

  // 1. strings
  // The name goes through the same contact-stripping sanitiser as the notes (it is shown and saved as the room name).
  let name = promptText(plan.name, 80);
  if (name === '') { name = DEFAULT_NAME[ctx.locale]; addNotice(assumptions, 'NAME_DEFAULT'); }
  const notes: string[] = [];
  for (const raw of plan.notes.slice(0, MAX_PLAN_NOTES)) {
    const note = safeNote(raw, 160);
    if (note === null) continue;
    notes.push(note);
    if (PARTITION_DOOR.test(note)) addNotice(warnings, 'UNSUPPORTED'); // the note itself is already in `notes`
  }

  // 2-5. shape, winding, wall map
  const shape = resolveShape(plan, assumptions, errors);
  if (!shape) return { ok: false, errors };
  const walls = wallsOf(shape.polygon);

  // 6. ceiling (more than 10 m is a missed cm conversion: error; 6-10 m is clamped with a chip)
  const unit = makeUnitCheck(ctx.units, errors);
  let ceiling: number;
  if (!(plan.ceilingHeight > 0) || unit('', { target: 'ceiling' }, 'ceilingHeight', plan.ceilingHeight, METRE_LIMIT.ceiling)) {
    ceiling = DEFAULT_CEILING;
    if (!(plan.ceilingHeight > 0)) addNotice(assumptions, 'CEILING_DEFAULT', { value: DEFAULT_CEILING });
  } else {
    const given = r2(plan.ceilingHeight);
    ceiling = clamp(given, ROOM_CEILING_MIN, ROOM_CEILING_MAX);
    if (ceiling !== given) addNotice(assumptions, 'CEILING_CLAMPED', { from: given, to: ceiling });
  }
  // The server never swaps width and depth itself; the notice is only for a model that gave both vertices and a width/depth pair
  // whose order the room's real geometry reversed.
  if (shape.kind === 'RECT' && shape.width !== shape.depth && plan.width > 0 && plan.depth > 0 && r2(plan.width) === shape.depth && r2(plan.depth) === shape.width) {
    addNotice(assumptions, 'DIM_ORDER', { width: shape.width, depth: shape.depth });
  }

  // 7-10. wall references, openings, structures
  const resolve = makeWallResolver(shape, walls, assumptions, errors);
  const work = buildOpenings(plan, walls, ceiling, resolve, unit, assumptions, warnings);
  let structures = buildStructures(plan, shape, walls, resolve, unit, assumptions, warnings);
  if (errors.length > 0) return { ok: false, errors };

  const openings: DraftOpening[] = work.map((o) => ({
    wallIndex: o.wall, type: o.type, width: o.width, height: o.height, sillHeight: o.sill, offset: o.offset!, swing: o.swing,
  }));
  // Defensive same-wall pass: after the placement code this never fires; a violation would be rejected by create.
  for (let i = openings.length - 1; i > 0; i--) {
    if (openings.slice(0, i).some((p) => p.wallIndex === openings[i]!.wallIndex && openingsOverlap(p, openings[i]!))) {
      addNotice(warnings, 'OPENING_DROPPED', { type: openings[i]!.type, wall: openings[i]!.wallIndex, reason: 'NO_FREE_SPACE' });
      openings.splice(i, 1);
    }
  }

  // Doors whose swing areas overlap each other are legal (create accepts them) but unusable: say so.
  const arcs = openings
    .map((o, i) => ({ number: i + 1, arc: o.type === 'DOOR' ? doorSwingPolygon(shape.polygon, o) : null }))
    .filter((d): d is { number: number; arc: Vec2[] } => d.arc !== null);
  arcs.forEach((a, i) => arcs.slice(i + 1).forEach((b) => {
    if (convexPolygonsOverlap(a.arc, b.arc)) addNotice(warnings, 'DOOR_SWING_OVERLAP', { first: a.number, second: b.number });
  }));

  // 11. assemble and validate exactly as create will
  // raw-room: a room draft is a fact, not a design
  const assemble = (list: { structure: RoomStructure; index: number }[]) => RoomDocumentSchema.safeParse({
    schemaVersion: 1,
    source: shape.kind === 'RECT' ? 'CONFIGURATOR_RECT' : 'CONFIGURATOR_POLYGON',
    originClass: 'C',
    floorPolygon: shape.polygon,
    ceilingHeight: ceiling,
    openings: openings.map((o, i) => ({ ...o, id: `draft-open-${i + 1}` })),
    ...(list.length > 0 ? { structures: list.map((s) => s.structure) } : {}),
  });
  let parsed = assemble(structures);
  if (!parsed.success) {
    return { ok: false, errors: [{ code: 'POLYGON_INVALID', params: { issue: 'DOCUMENT' }, message: 'POLYGON_INVALID: the assembled room is not valid' }] };
  }
  const issues = validateStructures(parsed.data);
  if (issues.length > 0) {
    const bad = new Set(issues.map((i) => i.structureId));
    const fixable = issues.every((i) => i.structureId !== undefined && STRUCTURE_ERROR[i.code] !== undefined);
    if (!ctx.finalAttempt && fixable) {
      return {
        ok: false,
        errors: issues.map((i) => {
          const code = STRUCTURE_ERROR[i.code]!;
          const index = structures.find((s) => s.structure.id === i.structureId)!.index;
          return { code, params: { structure: index + 1 }, message: `${code}: structure ${index + 1} ${STRUCTURE_ERROR_TEXT[code]}` };
        }),
      };
    }
    for (const dropped of structures.filter((s) => bad.has(s.structure.id))) {
      const first = issues.find((i) => i.structureId === dropped.structure.id)!;
      addNotice(warnings, 'STRUCTURE_DROPPED', { kind: dropped.structure.kind, reason: first.code });
    }
    structures = structures.filter((s) => !bad.has(s.structure.id));
    parsed = assemble(structures);
    if (!parsed.success || validateStructures(parsed.data).length > 0) {
      return { ok: false, errors: [{ code: 'POLYGON_INVALID', params: { issue: 'DOCUMENT' }, message: 'POLYGON_INVALID: the assembled room is not valid' }] };
    }
  }

  const structureList = structures.map((s) => s.structure);
  const body = { name, ceilingHeight: ceiling, openings, ...(structureList.length > 0 ? { structures: structureList } : {}) };
  const draft: RoomDraft = shape.kind === 'RECT'
    ? { kind: 'RECT', body: { ...body, width: shape.width, depth: shape.depth } }
    : { kind: 'POLYGON', body: { ...body, floorPolygon: shape.polygon } };
  return {
    ok: true, draft, document: parsed.data,
    summary: buildSummary(ctx.locale, name, shape.width, shape.depth, shape.polygon, ceiling, openings, structureList),
    assumptions, warnings, notes,
  };
}
