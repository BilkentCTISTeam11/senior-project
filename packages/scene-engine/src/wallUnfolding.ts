import {
  DESIGN_ID_PREFIX, effectiveAnchor, effectiveOpeningKind, isDesignZoneOfKind, type OpeningKind, type PlacedItem, type SceneDocument, type Vec2,
} from '@keyif/scene-schema';
import { effectiveCapturedObjects } from './capturedEdits';
import { ceilingRegions, regionHeightAt } from './ceilingRegions';
import { carcassLayout } from './carcass/parts';
import { FLOOR_TALL_MIN_HEIGHT } from './carcass/constants';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS, type Part, type PartAxis } from './carcass/partFormat';
import { moduleCarcassPlan } from './carcass/plan';
import { designOf, type DesignRoom } from './effectiveRoom';
import { footprintCorners, placedItemRotationY } from './geometry';
import { itemDims } from './itemDims';
import { moduleFronts, type FrontOpening } from './moduleFronts';
import { OPENING_NAME, type UnfoldingLeftOut } from './planUnfoldingLeftOut';
import { ensureCounterClockwise, pointInPolygon, wallsOf, type WallSegment } from './polygon';
import { floorElevationAt, raisedHoles, raisedOutline } from './raisedAreas';
import { recessPlacement } from './recessPlacement';
import { itemWallSegment } from './runs/walls';
import type { RunPartsResult } from './runs/parts';
import type { RunLayout, RunsLayout } from './runs/types';
import { interiorWallAxis } from './structureOpenings';
import { isHangingWall, structureBottom, structureCorners } from './structures';
import type { TemplateCatalog } from './templateCatalog';
import type { ProductDims } from './validation';
import { WINDOW_DRESSING } from './wallItemChecks';
import { facedWall } from './wallIds';
import { recessParts } from './wallTreatments';

/**
 * PRO-V2-13 (docs/tasks/pro/PRO-V2-13-elevations.md): what is seen of one wall of a room, straight on, as rectangles with a depth, and which of
 * their lines are visible. Pure; metres. The frame (§4): `u` along the wall from the viewer's left (`facedWall`), `y` up from the main
 * finished floor, `d` into the room. From known sizes and parts only, never from a mesh (D2).
 */
export type Span = [from: number, to: number];

/** A wall of the room by its index, or one face of an interior wall (§13.4). */
export type UnfoldingWall = number | { structureId: string; side: 'A' | 'B' };

export interface UnfoldingProduct {
  /** Empty for an off-platform product that was deleted; the caller writes the label. */
  name: string;
  /** null for a configurable template. */
  vendorName: string | null;
  variants: readonly { id: string; name: string }[];
}

export interface WallUnfoldingInput {
  /** The effective room (`effectiveRoom`). */
  room: DesignRoom;
  /** The scene as it is on the screen: the items are always taken from here. */
  scene: SceneDocument;
  /** Sizes by product, the listed size where there is one (as on the furniture plan). */
  dims: ReadonlyMap<string, ProductDims>;
  templates: TemplateCatalog;
  products: ReadonlyMap<string, UnfoldingProduct>;
  /** Of the runs of this scene. An item that they hold may stand elsewhere by now, so nothing but the runs is read from them. */
  layout: RunsLayout;
  parts: RunPartsResult;
  roomName: string;
  /** Room frame: the footprints of the stairs in this room, and the openings that stairs cut in its ceiling. */
  stairs?: readonly (readonly Vec2[])[];
  ceilingOpenings?: readonly (readonly Vec2[])[];
}

/** D3: what comes this near to the visible face of the wall is at the wall (m), when at least this much of it is in front of the wall's length. */
export const AT_WALL = 0.1;
const IN_FRONT = 0.01;
/** Lengths in tenths of a millimetre, whole numbers: two parts that touch have the same number. */
const TENTHS = 10_000;
/** Strips and lines under 5 mm are the gaps between fronts: no part is seen through them. */
const SEEN = 50;
/** Lines this near are one line. */
const SAME = 4;
/** Depths (m) between a face and what is drawn on it. */
const ON_FACE = 1e-4;
/** §13.3: the categories that are drawn on a worktop or let into it. */
const TAP = 'batarya', SUNK: ReadonlySet<string> = new Set(['evye', 'ocak']);
/** Within half a degree a product stands straight. */
const STRAIGHT = Math.cos(Math.PI / 360);

export type UnfoldingLayer = 'WALL' | 'MODULE' | 'PRODUCT';
export interface UnfoldingLine { layer: UnfoldingLayer; a: Vec2; b: Vec2; existing: boolean }
export interface UnfoldingRect { u: Span; y: Span }

/** A product or module at the wall. */
export interface UnfoldingSubject {
  id: string;
  item: PlacedItem;
  size: { width: number; depth: number; height: number };
  u: Span;
  y: Span;
  /** `stops`: the heights of its zones, from its bottom to its top; `plinth`: the top of the plinth. `built`: its parts could be computed. */
  module?: { place: 'BASE' | 'WALL' | 'TALL'; stops: number[]; worktop: boolean; built: boolean; plinth?: number };
  /** A module at an angle to the wall: only its box is drawn. */
  outlineOnly: boolean;
  /** A product that does not stand with its back or front to the wall: `u` is its seen width. */
  turned: boolean;
  /** What it is built into. */
  host?: string;
  /** `BUILT_IN`: behind the full front of its module, or flush with its worktop. */
  seen: 'DRAWN' | 'BUILT_IN' | 'HIDDEN';
  /** What is seen of it, the largest part first. */
  faces: UnfoldingRect[];
}
export interface UnfoldingOpening { id: string; kind: OpeningKind; type: 'DOOR' | 'WINDOW' | 'OPENING'; u: Span; y: Span; faces: UnfoldingRect[] }
/** A front of a module that faces the viewer and opens; `faces`: what is seen of it, a glass door in several pieces. */
export interface UnfoldingFront { id: string; key: string; opening: FrontOpening; u: Span; y: Span; faces: UnfoldingRect[] }
/** A piece of the lower or upper line of the wall. */
export interface UnfoldingEdge { u: Span; y: Span }

export interface UnfoldingView {
  wall: UnfoldingWall;
  /** "Duvar 2", "Bölme 1, A yüzü": the sheet is in Turkish. */
  name: string;
  length: number;
  floor: UnfoldingEdge[];
  ceiling: UnfoldingEdge[];
  subjects: UnfoldingSubject[];
  openings: UnfoldingOpening[];
  fronts: UnfoldingFront[];
  /** Scanned furniture that stays. */
  existing: { id: string; faces: UnfoldingRect[] }[];
  lines: UnfoldingLine[];
  /** The tops of the cornices that are seen. */
  cornices: number[];
  /** Of an interior wall that hangs from the ceiling: the height of its lower edge. */
  hangingFrom?: number;
  /** §4: where a parallel wall goes on; `offset` is positive in front of this wall and 0 where a straight wall is in two pieces. */
  jogs: { side: 'left' | 'right'; offset: number; wallIndex: number }[];
  leftOut: UnfoldingLeftOut;
  /** The ids, as in `leftOut`, of what is drawn or built in, and of the interior wall itself with its openings when this is one of its faces. */
  shown: string[];
}

// ----- the frame of the wall --------------------------------------------------------------------------------------------------

interface Shape {
  id: string;
  layer: UnfoldingLayer;
  u: Span; y: Span; d: Span;
  /** Hides what is behind it; false for what is only drawn on a face. */
  covers: boolean;
  /** Edges that are not drawn: they lie in the floor or the ceiling. */
  open?: 'TOP' | 'BOTTOM' | 'BOTH';
  /** Not drawn above the ceiling or below the floor. */
  clip?: boolean;
  existing?: boolean;
}
type Local = [u: number, d: number];

const hull = (values: readonly number[]): Span => [Math.min(...values), Math.max(...values)];
const frameOf = (wall: WallSegment) => ([x, z]: Vec2): Local => {
  const dx = x - wall.start[0], dz = z - wall.start[1];
  return [dx * wall.dir[0] + dz * wall.dir[1], dx * wall.inwardNormal[0] + dz * wall.inwardNormal[1]];
};
/** The part of a convex ring where axis `i` is at least (`side` 1) or at most (−1) `limit`. */
function clipRing(ring: readonly Local[], i: 0 | 1, limit: number, side: 1 | -1): Local[] {
  const inside = (p: Local) => (p[i] - limit) * side >= 0;
  return ring.flatMap((p, k) => {
    const q = ring[(k + 1) % ring.length]!, out: Local[] = inside(p) ? [p] : [];
    if (inside(p) !== inside(q)) { const t = (limit - p[i]) / (q[i] - p[i]); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    return out;
  });
}
/** D3, rule 2. `face`: how far the visible face of the wall stands in front of the wall. */
function isAtWall(ring: readonly Local[], length: number, face = 0): boolean {
  const part = clipRing(clipRing(ring, 0, 0, 1), 0, length, -1);
  if (part.length === 0) return false;
  const [u0, u1] = hull(part.map((p) => p[0])), [d0, d1] = hull(part.map((p) => p[1]));
  return u1 - u0 >= IN_FRONT - 1e-9 && d1 > IN_FRONT && d0 <= face + AT_WALL + 1e-9;
}

/** The parts of the wall's line, 2 mm inside the room, that lie in the region (an outline and its holes). */
function lineIn(region: readonly (readonly Local[])[], length: number): Span[] {
  const D = 0.002, cuts = [0, length];
  for (const ring of region) ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    if ((p[1] > D) !== (q[1] > D)) cuts.push(p[0] + ((q[0] - p[0]) * (D - p[1])) / (q[1] - p[1]));
  });
  const at = cuts.filter((c) => c >= 0 && c <= length).sort((a, b) => a - b);
  return at.slice(1).flatMap((to, i): Span[] => {
    const from = at[i]!, middle: Vec2 = [(from + to) / 2, D];
    return to - from > 1e-6 && region.every((ring, k) => pointInPolygon(middle, ring as Vec2[]) === (k === 0)) ? [[from, to]] : [];
  });
}
/** One row of edges from 0 to the length without holes: narrow ones are closed, wide ones filled at `y`; equal neighbours are joined. */
function closeEdges(edges: readonly UnfoldingEdge[], length: number, y: number): UnfoldingEdge[] {
  const out: UnfoldingEdge[] = [];
  const push = (e: UnfoldingEdge) => {
    const last = out[out.length - 1];
    const flat = Math.abs(e.y[0] - e.y[1]) < 1e-6;
    if (last && flat && Math.abs(last.y[0] - last.y[1]) < 1e-6 && Math.abs(last.y[1] - e.y[0]) < 1e-6) last.u[1] = e.u[1];
    else out.push({ u: [...e.u], y: [...e.y] });
  };
  let at = 0;
  for (const e of [...edges].sort((a, b) => a.u[0] - b.u[0])) {
    if (e.u[0] - at > 0.005) { push({ u: [at, e.u[0]], y: [y, y] }); push(e); } else push({ u: [at, e.u[1]], y: e.y });
    at = e.u[1];
  }
  if (length - at > 0.005 || out.length === 0) push({ u: [at, length], y: [y, y] });
  else out[out.length - 1]!.u[1] = length;
  return out;
}
const heightAt = (edges: readonly UnfoldingEdge[], u: number): number => {
  const e = edges.find((x) => u <= x.u[1]) ?? edges[edges.length - 1]!;
  return e.y[0] + ((e.y[1] - e.y[0]) * (u - e.u[0])) / (e.u[1] - e.u[0] || 1);
};
/** The height of the ceiling over [u0, u1], or null where it is not one height. */
export function flatCeiling(view: Pick<UnfoldingView, 'ceiling'>, [u0, u1]: Span): number | null {
  const over = view.ceiling.filter((e) => e.u[1] > u0 + 1e-3 && e.u[0] < u1 - 1e-3);
  const y = over[0]?.y[0];
  return y !== undefined && over.every((e) => Math.abs(e.y[0] - y) < 1e-6 && Math.abs(e.y[1] - y) < 1e-6) ? y : null;
}

// ----- parts of a module ------------------------------------------------------------------------------------------------------

/** The box of a part in the frame of its module (origin at the bottom, in the middle), metres. */
function partBox(p: Part): Record<PartAxis, Span> {
  const size: Record<PartAxis, number> = { x: 0, y: 0, z: 0 };
  size[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  size[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  size[p.thicknessAxis] = p.sizeMm[2];
  const of = (axis: PartAxis, i: 0 | 1 | 2): Span => [(p.positionMm[i] - size[axis] / 2) / PART_UNITS_PER_METRE, (p.positionMm[i] + size[axis] / 2) / PART_UNITS_PER_METRE];
  return { x: of('x', 0), y: of('y', 1), z: of('z', 2) };
}

/** D8: a strip of worktop, plinth or cornice. Strips of one height that touch are one, whoever they belong to. */
type Band = { u: Span; y: Span; d: Span };
function joinBands(role: string, bands: readonly Band[]): Shape[] {
  const rows = new Map<string, Band[]>();
  for (const b of [...bands].sort((p, q) => p.u[0] - q.u[0])) {
    const key = b.y.map((v) => Math.round(v * TENTHS)).join(':'), row = rows.get(key) ?? [], last = row[row.length - 1];
    if (last && b.u[0] <= last.u[1] + 1e-3) { last.u[1] = Math.max(last.u[1], b.u[1]); last.d = [Math.min(last.d[0], b.d[0]), Math.min(last.d[1], b.d[1])]; } else row.push({ u: [...b.u], y: b.y, d: [...b.d] });
    rows.set(key, row);
  }
  return [...rows].flatMap(([key, row]) => row.map((b, i): Shape => ({ id: `run:${role}:${key}:${i}`, layer: 'MODULE', covers: true, ...b })));
}

// ----- what is seen (D4) --------------------------------------------------------------------------------------------------------

interface Tenths { u: Span; y: Span }
const tenths = ([a, b]: Span): Span => [Math.round(a * TENTHS) + 0, Math.round(b * TENTHS) + 0];
const metres = ([a, b]: Span): Span => [a / TENTHS, b / TENTHS];
const subtractSpans = (from: readonly Span[], cuts: readonly Span[]): Span[] =>
  cuts.reduce<Span[]>((left, [a, b]) => left.flatMap(([x, y]): Span[] => (b <= x || a >= y ? [[x, y]] : [...(a > x ? [[x, a] as Span] : []), ...(b < y ? [[b, y] as Span] : [])])), [...from]);
const common = (a: readonly Span[], b: readonly Span[]): Span[] =>
  a.flatMap(([p, q]) => b.flatMap(([r, s]): Span[] => (Math.min(q, s) > Math.max(p, r) ? [[Math.max(p, r), Math.min(q, s)]] : [])));
const cutRect = (r: Tenths, c: Tenths): Tenths[] => {
  const u0 = Math.max(r.u[0], c.u[0]), u1 = Math.min(r.u[1], c.u[1]), y0 = Math.max(r.y[0], c.y[0]), y1 = Math.min(r.y[1], c.y[1]);
  if (u0 >= u1 || y0 >= y1) return [r];
  const parts: Tenths[] = [
    { u: [r.u[0], u0], y: r.y }, { u: [u1, r.u[1]], y: r.y }, { u: [u0, u1], y: [r.y[0], y0] }, { u: [u0, u1], y: [y1, r.y[1]] },
  ];
  return parts.filter((p) => p.u[1] > p.u[0] && p.y[1] > p.y[0]);
};

/** The parts of the wall's outline on [u0, u1] that lie beyond the height `y`: above the ceiling, or below the floor. */
function beyond(edges: readonly UnfoldingEdge[], y: number, side: 1 | -1): Span[] {
  return edges.flatMap(({ u: [a, b], y: [ya, yb] }): Span[] => {
    const at = (h: number) => (y - h) * side > 1e-6, fa = at(ya), fb = at(yb);
    if (!fa && !fb) return [];
    if (fa && fb) return [tenths([a, b])];
    const cross = a + ((b - a) * (y - ya)) / (yb - ya);
    return [tenths(fa ? [a, cross] : [cross, b])];
  });
}

/** The visible lines and faces of the shapes. The nearer shape hides the farther one, of two at one depth the first by id. */
function visible(shapes: readonly Shape[], floor: readonly UnfoldingEdge[], ceiling: readonly UnfoldingEdge[], length: number): { lines: UnfoldingLine[]; faces: Map<string, UnfoldingRect[]> } {
  const all = shapes.map((s) => ({ s, u: tenths(s.u), y: tenths(s.y), front: Math.round(s.d[1] * TENTHS) })).sort((a, b) => b.front - a.front || (a.s.id < b.s.id ? -1 : 1));
  const covers = all.filter((s) => s.s.covers);
  const drawn = { h: new Map<number, Span[]>(), v: new Map<number, Span[]>() };
  const taken = (map: Map<number, Span[]>, at: number): Span[] => { const out: Span[] = []; for (let i = at - SAME; i <= at + SAME; i++) out.push(...(map.get(i) ?? [])); return out; };
  const add = (map: Map<number, Span[]>, at: number, span: Span) => map.set(at, [...(map.get(at) ?? []), span]);
  // The outline of the wall is drawn by the caller; nothing is drawn on it again.
  for (const e of [...floor, ...ceiling]) if (Math.abs(e.y[0] - e.y[1]) < 1e-6) add(drawn.h, tenths([e.y[0], 0])[0], tenths(e.u));
  for (const u of [0, length]) add(drawn.v, tenths([u, 0])[0], tenths([heightAt(floor, u), heightAt(ceiling, u)]));
  for (const row of [floor, ceiling]) row.slice(1).forEach((e, i) => add(drawn.v, tenths([e.u[0], 0])[0], tenths(hull([row[i]!.y[1], e.y[0]]))));

  const lines: UnfoldingLine[] = [], faces = new Map<string, UnfoldingRect[]>();
  for (const me of all) {
    const front = covers.filter((c) => c !== me && (c.front > me.front || (c.front === me.front && c.s.id < me.s.id)) && c.u[0] <= me.u[1] && c.u[1] >= me.u[0] && c.y[0] <= me.y[1] && c.y[1] >= me.y[0]);
    let seen: Tenths[] = [{ u: me.u, y: me.y }];
    for (const c of front) seen = seen.flatMap((r) => cutRect(r, c));
    const whole = seen.filter((r) => r.u[1] - r.u[0] >= SEEN && r.y[1] - r.y[0] >= SEEN).sort((a, b) => area(b) - area(a) || a.u[0] - b.u[0] || a.y[0] - b.y[0]);
    if (whole.length === 0) continue;
    faces.set(me.s.id, whole.map((r) => ({ u: metres(r.u), y: metres(r.y) })));
    /** Hidden where both sides of the line are hidden: a line between two shapes that touch is seen by neither. */
    const edge = (along: 'u' | 'y', at: number) => {
      const across = along === 'u' ? 'y' : 'u', map = along === 'u' ? drawn.h : drawn.v;
      const low = front.filter((c) => c[across][0] < at && at <= c[across][1]).map((c) => c[along]), high = front.filter((c) => c[across][0] <= at && at < c[across][1]).map((c) => c[along]);
      const out: Span[] = !me.s.clip ? [] : along === 'u' ? [...beyond(ceiling, at / TENTHS, 1), ...beyond(floor, at / TENTHS, -1)]
        : [[-Infinity, Math.round(heightAt(floor, at / TENTHS) * TENTHS)], [Math.round(heightAt(ceiling, at / TENTHS) * TENTHS), Infinity]];
      for (const span of subtractSpans([me[along]], [...common(low, high), ...out, ...taken(map, at)])) {
        if (span[1] - span[0] < SEEN) continue;
        add(map, at, span);
        const [p, q] = metres(span), c = at / TENTHS;
        lines.push({ layer: me.s.layer, a: along === 'u' ? [p, c] : [c, p], b: along === 'u' ? [q, c] : [c, q], existing: me.s.existing === true });
      }
    };
    if (me.s.open !== 'BOTTOM' && me.s.open !== 'BOTH') edge('u', me.y[0]);
    if (me.s.open !== 'TOP' && me.s.open !== 'BOTH') edge('u', me.y[1]);
    edge('y', me.u[0]);
    edge('y', me.u[1]);
  }
  return { lines, faces };
}
const area = (r: Tenths): number => (r.u[1] - r.u[0]) * (r.y[1] - r.y[0]);

// ----- the view -----------------------------------------------------------------------------------------------------------------

const sameWall = (a: UnfoldingWall, b: UnfoldingWall): boolean =>
  typeof a === 'number' || typeof b === 'number' ? a === b : a.structureId === b.structureId && a.side === b.side;
/** The linings of the design from floor to ceiling, which the engine also keeps as interior walls. */
const liningsOf = (scene: SceneDocument): ReadonlySet<string> => new Set((scene.designZones ?? []).filter((z) => isDesignZoneOfKind(z, 'WALL_ZONE')).map((z) => `${DESIGN_ID_PREFIX}${z.id}`));
/** The number of an interior wall: its place among all of them, as in the wall picker of the kitchen. */
const interiorWalls = (room: Pick<DesignRoom, 'structures'>, scene: SceneDocument) => {
  const linings = liningsOf(scene);
  return (room.structures ?? []).filter((s) => s.kind === 'WALL' && !linings.has(s.id));
};
const wallName = (number: number, side?: 'A' | 'B'): string => (side ? `Bölme ${number}, ${side} yüzü` : `Duvar ${number}`);

export interface UnfoldingWallChoice { wall: UnfoldingWall; number: number; side?: 'A' | 'B'; name: string; cabinets: boolean }
/**
 * §13.4: the walls that have a sheet, in the order of the select: those of the (effective) room, then both faces of every interior wall. A face of a
 * wall that hangs from the ceiling is one only with a run on it.
 */
export function unfoldingWalls(room: Pick<DesignRoom, 'floorPolygon' | 'walls' | 'structures'>, scene: SceneDocument): UnfoldingWallChoice[] {
  const filled = new Set(scene.items.map((i) => i.runId)), runs = (scene.kitchenRuns ?? []).filter((r) => filled.has(r.id)).map((r) => r.wall);
  return [
    // Two corners at one place have no wall between them; the others keep their numbers.
    ...wallsOf(ensureCounterClockwise(room.floorPolygon)).filter((w) => w.length > 0).map(({ index: wall }): UnfoldingWallChoice => {
      const id = room.walls?.[wall]?.id;
      return { wall, number: wall + 1, name: wallName(wall + 1), cabinets: id !== undefined && runs.some((r) => 'wallId' in r && r.wallId === id) };
    }),
    ...interiorWalls(room, scene).flatMap((s, i) => (['A', 'B'] as const).flatMap((side): UnfoldingWallChoice[] => {
      const wall = { structureId: s.id, side }, cabinets = runs.some((r) => 'structureId' in r && sameWall(r, wall));
      return isHangingWall(s) && !cabinets ? [] : [{ wall, number: i + 1, side, name: wallName(i + 1, side), cabinets }];
    })),
  ];
}

/** Everything that is seen of one wall, and everything that is left out, sorted by its reason. Throws a RangeError for a wall that is not there. */
export function unfoldingView(input: WallUnfoldingInput, which: UnfoldingWall): UnfoldingView {
  const { room, scene, dims, templates, products } = input;
  const outline = ensureCounterClockwise(room.floorPolygon), walls = wallsOf(outline), faced = typeof which === 'number' ? null : facedWall(room, which), wall = faced ? faced.segment : walls[which as number];
  if (!wall || !(wall.length > 0)) throw new RangeError(`no wall ${JSON.stringify(which)}`);
  /** Zones, lights, curtains and products are stored only for the walls of the room. */
  const wallIndex = typeof which === 'number' ? which : null, self = typeof which === 'number' ? undefined : room.structures!.find((s) => s.id === which.structureId)!;
  const at = frameOf(wall), { length } = wall, design = designOf(room);
  const ringOf = (ring: readonly Vec2[], to = at): Local[] => ring.map(to);
  const shapes: Shape[] = [], leftOut: UnfoldingLeftOut = {};
  /** `id` with its kind before it: one thing has one id on the views of all walls. */
  const leave = (reason: keyof UnfoldingLeftOut, id: string, name = '') => { (leftOut[reason] ??= []).push({ id, name }); };

  // The outline of the wall.
  const regions = ceilingRegions(room, input.ceilingOpenings);
  const ceiling = closeEdges(regions.flatMap((r) => lineIn(r.polygon.map((ring) => ringOf(ring)), length).map((u): UnfoldingEdge => {
    const h = (t: number) => regionHeightAt(r, wall.start[0] + wall.dir[0] * t, wall.start[1] + wall.dir[1] * t);
    return { u, y: [h(u[0]), h(u[1])] };
  })), length, room.ceilingHeight);
  const steps = hullsOf(room.raisedAreas.flatMap((a) => lineIn([raisedOutline(a), ...raisedHoles(a)].map((ring) => ringOf(ring)), length)), length);
  const floor = closeEdges(steps.map((u): UnfoldingEdge => {
    const t = (u[0] + u[1]) / 2, y = floorElevationAt(room, wall.start[0] + wall.dir[0] * t + wall.inwardNormal[0] * 0.002, wall.start[1] + wall.dir[1] * t + wall.inwardNormal[1] * 0.002);
    return { u, y: [y, y] };
  }), length, 0);

  /** What is fixed to the wall, to be named when nothing of it is seen. */
  const fixed: { id: string; name: string; within?: string }[] = [];
  // Zones of this wall: a lining is a solid, the rest is drawn on its face.
  const own = design.wallZones.filter((z) => z.wallIndex === wallIndex);
  const faceOver = ([u0, u1]: Span): number => Math.max(0, ...own.filter((z) => z.protrusion !== undefined && z.from < u1 && z.to > u0).map((z) => z.protrusion!));
  for (const z of own) {
    const u: Span = [z.from, z.to], y: Span = [z.bottom ?? 0, z.top], front = z.protrusion ?? 0;
    shapes.push({ id: `zone:${z.zoneId}`, layer: 'WALL', u, y, d: [0, front || ON_FACE], covers: front > 0, clip: true });
    fixed.push({ id: `zone:${z.zoneId}`, name: z.niche !== undefined ? 'duvar nişi' : 'duvar alanı' }, ...(z.recesses ?? []).map((r) => ({ id: `recess:${z.zoneId}:${r.id}`, name: 'duvar nişi', within: `zone:${z.zoneId}` })));
    for (const r of z.recesses ?? []) shapes.push({ id: `recess:${z.zoneId}:${r.id}`, layer: 'WALL', u: [r.from, r.to], y: [r.bottom, r.top], d: [front, front + ON_FACE], covers: false, clip: true });
    for (const { boxes } of recessParts(z)) for (const b of boxes) if (b.role === 'SHELF') shapes.push({ id: `recess:${z.zoneId}:${b.key}`, layer: 'WALL', u: b.s, y: b.y, d: [front, front + ON_FACE], covers: false, clip: true });
    if (z.panel) leave('PANEL_RELIEF', `relief:${z.zoneId}`);
    if (z.panel?.led || z.recesses?.some((r) => r.led || r.ledSides || r.ledShelves || r.backGlow)) leave('LED', `led:${z.zoneId}`);
  }
  // A cove and a slot are of the ceiling plan; the others lie on this wall.
  for (const l of design.lightLines) if (l.type !== 'COVE' && l.runs.some((r) => r.wallIndex === wallIndex)) leave('LED', `led:${l.zoneId}`);
  for (const o of design.obstacles) {
    if (o.kind !== 'joinery') continue;
    const ring = ringOf(o.footprint);
    if (!isAtWall(ring, length, faceOver(hull(ring.map((p) => p[0]))))) { leave('JOINERY_FAR', `joinery:${o.zoneId}`); continue; }
    shapes.push({ id: `joinery:${o.zoneId}`, layer: 'WALL', u: hull(ring.map((p) => p[0])), y: [o.baseY, o.topY], d: hull(ring.map((p) => p[1])), covers: true, clip: true });
    fixed.push({ id: `joinery:${o.zoneId}`, name: 'sabit mobilya' });
  }
  // Columns and interior walls. A lining from floor to ceiling is one of the zones above, and a wall for the engine.
  const linings = liningsOf(scene);
  const hangingFrom = self && isHangingWall(self) ? structureBottom(self, room.ceilingHeight) : undefined;
  if (hangingFrom !== undefined) shapes.push({ id: 'edge', layer: 'WALL', u: [0, length], y: [hangingFrom, Math.max(hangingFrom, ...ceiling.flatMap((e) => e.y))], d: [0, ON_FACE], covers: false, open: 'TOP', clip: true });
  for (const s of room.structures ?? []) {
    if (linings.has(s.id) || s.id === self?.id) continue;
    const ring = ringOf(structureCorners(s)), face = faceOver(hull(ring.map((p) => p[0])));
    if (!isAtWall(ring, length, face)) { leave('STRUCTURE_FAR', `structure:${s.id}`); continue; }
    const hanging = isHangingWall(s), near = clipRing(ring, 1, face + AT_WALL, -1);
    // Another wall can stand centred on the end of an interior wall: the part beyond the face is not on its sheet.
    const part = self ? clipRing(clipRing(near, 0, 0, 1), 0, length, -1) : near;
    shapes.push({
      id: `structure:${s.id}`, layer: 'WALL', u: hull(part.map((p) => p[0])), y: [hanging ? structureBottom(s, room.ceilingHeight) : 0, Math.max(room.ceilingHeight, ...ceiling.flatMap((e) => e.y))],
      d: hull(ring.map((p) => p[1])), covers: true, open: hanging ? 'TOP' : 'BOTH', clip: true,
    });
    fixed.push({ id: `structure:${s.id}`, name: s.kind === 'COLUMN' ? 'kolon' : 'iç duvar' });
    const { dir } = interiorWallAxis(s), endOn = Math.abs(dir[0] * wall.inwardNormal[0] + dir[1] * wall.inwardNormal[1]) >= STRAIGHT;
    for (const o of room.structureOpenings ?? []) if (o.structureId === s.id) leave(endOn ? 'STRUCTURE_OPENING_SIDE' : 'STRUCTURE_OPENING', `opening:${o.id}`, OPENING_NAME[effectiveOpeningKind(o)].toLocaleLowerCase('tr'));
  }
  const openings = (faced ? (room.structureOpenings ?? []).filter((o) => o.structureId === self!.id) : room.openings.filter((o) => o.wallIndex === wallIndex)).map((o) => ({
    id: o.id, kind: effectiveOpeningKind(o), type: o.type, u: faced ? hull([faced.alongOf(o.offset), faced.alongOf(o.offset + o.width)]) : ([o.offset, o.offset + o.width] as Span), y: [o.sillHeight, o.sillHeight + o.height] as Span,
  }));
  for (const o of openings) {
    const face = faceOver(o.u);
    shapes.push({ id: `opening:${o.id}`, layer: 'WALL', u: o.u, y: o.y, d: [face, face + 2 * ON_FACE], covers: false, ...(o.y[0] <= 1e-6 ? { open: 'BOTTOM' as const } : {}), clip: true });
  }

  // Products and modules.
  const byId = new Map(scene.items.map((i) => [i.id, i]));
  /** The frame of a run has only the structure; the side is in the run. */
  const isHere = ({ frame, run }: Pick<RunLayout, 'frame' | 'run'>): boolean => frame !== null && (typeof which === 'number' ? frame.roomWallIndex === which : 'structureId' in run.wall && sameWall(run.wall, which));
  /** Whether an item hangs on this wall or its run stands on it; null where it belongs to no wall. */
  const mountedOn = (item: PlacedItem): boolean | null => {
    const layout = item.runId !== undefined && input.layout.memberOf.get(item.id) === item.runId ? input.layout.runs.get(item.runId) : undefined;
    if (layout?.frame) return isHere(layout);
    const segment = itemWallSegment(item, room, input.layout, walls);
    return segment && segment.index === wallIndex;
  };
  /** The other walls that have a sheet. */
  const others = unfoldingWalls(room, scene).filter((w) => !sameWall(w.wall, which)).flatMap(({ wall: w }) => (typeof w === 'number' ? (walls[w] ?? []) : (facedWall(room, w)?.segment ?? [])));
  const rail = (id: string) => scene.curtainRails?.find((r) => r.id === id);
  const subjects: Omit<UnfoldingSubject, 'seen' | 'faces'>[] = [], bands: Record<'WORKTOP' | 'PLINTH' | 'CORNICE', Band[]> = { WORKTOP: [], PLINTH: [], CORNICE: [] };
  const fronts: (Omit<UnfoldingFront, 'faces'> & { shapes: string[] })[] = [];
  const drawnRings = new Map<string, readonly Vec2[]>(), waiting: PlacedItem[] = [], onTop: PlacedItem[] = [];
  const footprint = (item: PlacedItem, size: ProductDims): { ring: Vec2[]; yaw: number } => {
    const yaw = placedItemRotationY(item, outline);
    return { ring: footprintCorners({ cx: item.position.x, cz: item.position.z, width: size.width, depth: size.depth, rotationY: yaw }), yaw };
  };
  const nameOf = (item: PlacedItem): string => products.get(item.productId)?.name.trim() || 'adsız ürün';

  /** `from`: the height from which it is drawn, where the rest of it is let into its host. */
  function addSubject(item: PlacedItem, size: ProductDims, host?: string, from = -Infinity): void {
    const { ring, yaw } = footprint(item, size), local = ringOf(ring), bottom = item.position.y;
    const front: Vec2 = [Math.sin(yaw), Math.cos(yaw)];
    const toRoom = Math.abs(front[0] * wall!.inwardNormal[0] + front[1] * wall!.inwardNormal[1]), along = Math.abs(front[0] * wall!.dir[0] + front[1] * wall!.dir[1]);
    const facing = toRoom >= STRAIGHT, side = along >= STRAIGHT;
    const u = hull(local.map((p) => p[0])), y: Span = [bottom, bottom + size.height], d = hull(local.map((p) => p[1]));
    const subject: (typeof subjects)[number] = { id: item.id, item, size: { width: size.width, depth: size.depth, height: size.height }, u, y, outlineOnly: false, turned: !item.config && !facing, ...(host === undefined ? {} : { host }) };
    subjects.push(subject);
    drawnRings.set(item.id, ring);
    const box = () => shapes.push({ id: `item:${item.id}`, layer: 'MODULE', u, y, d, covers: true });
    if (!item.config) {
      // An appliance stands behind the plinth of its module, whose toe is set back.
      const plinth = host === undefined ? undefined : subjects.find((s) => s.id === host)?.module?.plinth;
      const seen: Span = [Math.max(y[0], plinth ?? -Infinity, from), y[1]], [low, high] = tenths(seen);
      if (from === -Infinity || high - low >= SEEN) shapes.push({ id: `item:${item.id}`, layer: 'PRODUCT', u, y: seen, d, covers: true });
      return;
    }

    const entry = templates.get(item.productId), moduleType = entry?.moduleType;
    const place = item.anchor === 'WALL' ? 'WALL' : size.height > FLOOR_TALL_MIN_HEIGHT ? 'TALL' : 'BASE';
    const plan = moduleCarcassPlan(entry, item.productId, item.config), layout = plan && carcassLayout(plan.input);
    if (layout ? layout.parts.some((p) => p.role === 'LED_STRIP') : item.config.interior?.led) leave('LED', `led:${item.id}`);
    const built = layout !== null && layout.issues.length === 0 && layout.parts.length > 0;
    const parts = built ? layout.parts.filter((p) => p.visible && p.kind === 'PANEL') : [];
    const zoneOf = (role: Part['role']): Span | null => { const y = parts.filter((p) => p.role === role).flatMap((p) => partBox(p).y); return y.length === 0 ? null : hull(y); };
    const plinth = zoneOf('PLINTH'), worktop = zoneOf('WORKTOP_STUB');
    subject.module = { place, built, ...(plinth ? { plinth: bottom + plinth[1] } : {}), worktop: worktop !== null, stops: [bottom, ...(plinth ? [bottom + plinth[1]] : []), ...(worktop ? [bottom + worktop[0]] : []), y[1]] };
    subject.outlineOnly = !facing && !side;
    if (!built || subject.outlineOnly) { box(); return; }

    // D8: only a member of a run on this wall leaves its plinth and worktop to the run.
    const byRun = mountedOn(item) === true && input.parts.inRun.has(item.id);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const inFrame = (x: number, z: number): Local => at([item.position.x + x * c + z * s, item.position.z - x * s + z * c]);
    const bandOf = (p: Part): Band => {
      const b = partBox(p), corners = b.x.flatMap((x) => b.z.map((z) => inFrame(x, z)));
      return { u: hull(corners.map((q) => q[0])), y: [bottom + b.y[0], bottom + b.y[1]], d: hull(corners.map((q) => q[1])) };
    };
    for (const f of moduleFronts(plan!, layout)) {
      // The second leg of a corner has its fronts on the x plane of the module.
      const out: Vec2 = f.parts[0]!.thicknessAxis === 'x' ? [c, -s] : front;
      if (out[0] * wall!.inwardNormal[0] + out[1] * wall!.inwardNormal[1] < STRAIGHT) continue;
      const rects = f.parts.map(bandOf);
      fronts.push({ id: item.id, key: f.key, opening: f.opening, u: metres(tenths(hull(rects.flatMap((x) => x.u)))), y: metres(tenths(hull(rects.flatMap((x) => x.y)))), shapes: f.parts.map((p) => `item:${item.id}:${p.key}`) });
    }
    parts.forEach((p) => {
      const rect = bandOf(p);
      if (p.role === 'PLINTH') {
        // Seen from the side a plinth is a strip from the back of the module to its front, not the edge of a board.
        if (!byRun) bands.PLINTH.push(side ? { ...rect, u: hull([...rect.u, inFrame(0, -size.depth / 2)[0]]) } : rect);
      } else if (p.role === 'WORKTOP_STUB') {
        if (!byRun) bands.WORKTOP.push(rect);
      } else shapes.push({ id: `item:${item.id}:${p.key}`, layer: 'MODULE', ...rect, covers: true });
    });
    // The plinth of an L module turns inside the corner; on both sheets it runs through to the wall.
    if (moduleType === 'BASE_CORNER_L' && plinth) bands.PLINTH.push({ u, y: [bottom + plinth[0], bottom + plinth[1]], d: [0, d[1]] });
  }

  for (const item of scene.items) {
    const size = itemDims(item, dims);
    if (!size) { leave('UNKNOWN_PRODUCT', `item:${item.id}`); continue; }
    if (item.parentItemId !== undefined) { onTop.push(item); continue; }
    if (item.slot && byId.has(item.slot.hostItemId)) { waiting.push(item); continue; }
    const { ring } = footprint(item, size), local = ringOf(ring), mounted = mountedOn(item);
    const here = isAtWall(local, length, faceOver(hull(local.map((p) => p[0]))));
    if (item.anchor === 'CEILING') { leave(here ? 'CEILING_NEAR' : 'CEILING_FAR', `item:${item.id}`); continue; }
    /** Whether it is a curtain of this wall; undefined for everything that is no curtain. */
    const hung = item.host?.kind === 'RAIL' ? rail(item.host.railId) : undefined, curtain = hung ? hung.wallIndex === wallIndex : item.host?.kind !== 'RAIL' && WINDOW_DRESSING.has(size.categorySlug ?? '') ? (mounted ?? here) : undefined;
    if (curtain) { leave('CURTAIN', `item:${item.id}`); continue; }
    if (mounted || (curtain === undefined && here)) { addSubject(item, size); continue; }
    leave(mounted !== null || others.some((w) => isAtWall(ringOf(ring, frameOf(w)), w.length)) ? 'OTHER_WALL' : 'FREE', `item:${item.id}`);
  }
  for (const r of scene.curtainRails ?? []) leave(r.wallIndex === wallIndex ? 'CURTAIN' : 'RAIL_OTHER_WALL', `rail:${r.id}`);

  // The pieces of the runs of this wall, and the cornice of the next wall's run over its modules that are seen here (D8).
  for (const [runId, { parts }] of input.parts.runs) {
    const run = input.layout.runs.get(runId), mine = run !== undefined && isHere(run);
    for (const p of parts) {
      const role = p.role === 'WORKTOP' ? 'WORKTOP' : p.role === 'PLINTH' || p.role === 'PLINTH_RETURN' ? 'PLINTH' : 'CORNICE';
      const quad = ringOf(p.quad);
      if (mine) bands[role].push({ u: hull(quad.map((q) => q[0])), y: p.y, d: hull(quad.map((q) => q[1])) });
      if (role !== 'CORNICE') continue;
      for (const m of run?.members ?? []) {
        const over = drawnRings.get(m.item.id);
        // Of a run on this wall only the corner unit: its cornice turns inside the corner, and like the plinth of an L module it runs through to the wall.
        const corner = m.moduleType === 'WALL_CORNER';
        if (!over || (mine && !corner)) continue;
        const box = ringOf(over), us = hull(box.map((q) => q[0])), ds = hull(box.map((q) => q[1]));
        const part = clipRing(clipRing(clipRing(clipRing(quad, 0, us[0] - 0.05, 1), 0, us[1] + 0.05, -1), 1, ds[0] - 0.05, 1), 1, ds[1] + 0.05, -1);
        if (part.length <= 2) continue;
        if (!corner) bands.CORNICE.push({ u: hull(part.map((q) => q[0])), y: p.y, d: hull(part.map((q) => q[1])) });
        else if (Math.abs(p.y[0] - subjects.find((q) => q.id === m.item.id)!.y[1]) < 1e-3) bands.CORNICE.push({ u: us, y: p.y, d: [0, ds[1]] });
      }
    }
  }
  for (const role of ['WORKTOP', 'PLINTH', 'CORNICE'] as const) shapes.push(...joinBands(role, bands[role]));

  // What is built into a module; the sink and the hob lie in its worktop.
  for (const item of waiting) {
    const { hostItemId, key } = item.slot!, host = byId.get(hostItemId)!, kind = templates.get(host.productId)?.revisions.get(host.config?.templateRev ?? NaN)?.slots?.find((s) => s.key === key)?.kind;
    if (kind === 'SINK' || kind === 'HOB') leave(drawnRings.has(hostItemId) ? 'WORKTOP_DEPTH' : 'ON_PRODUCT', `item:${item.id}`);
    else if (drawnRings.has(hostItemId)) addSubject(item, itemDims(item, dims)!, hostItemId);
    else leave(mountedOn(host) !== null ? 'OTHER_WALL' : 'FREE', `item:${item.id}`);
  }

  // What stands on a product of this sheet: a tap, and a sink or hob as far as it stands out of the worktop (§13.3).
  for (const item of onTop) {
    const size = itemDims(item, dims)!, host = byId.get(item.parentItemId!), kind = size.categorySlug ?? '';
    if (!host || !drawnRings.has(host.id) || (kind !== TAP && !SUNK.has(kind))) { leave('ON_PRODUCT', `item:${item.id}`); continue; }
    if (kind === TAP) { addSubject(item, size); continue; }
    const placed = recessPlacement(scene, dims, item, host, outline);
    // Let in, and it stands where that puts it; anything else would be drawn on the worktop with its whole height.
    if (placed.supported && Math.round(placed.baseY * TENTHS) === Math.round(item.position.y * TENTHS)) addSubject(item, size, host.id, placed.topY);
    else leave('WORKTOP_DEPTH', `item:${item.id}`);
  }

  // What the scan found and the design keeps.
  const kept = effectiveCapturedObjects(room, scene), existing: string[] = [];
  const keptIds = new Set(kept.map((o) => o.id));
  for (const o of room.capturedObjects) if (!keptIds.has(o.id)) leave('SCANNED_REMOVED', `scan:${o.id}`);
  for (const o of kept) {
    const ring = ringOf(footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY })), u = hull(ring.map((p) => p[0]));
    const here = isAtWall(ring, length, faceOver(u));
    if (!o.visible) leave('SCANNED_REMOVED', `scan:${o.id}`);
    else if (effectiveAnchor(o) === 'CEILING') leave(here ? 'CEILING_NEAR' : 'CEILING_FAR', `scan:${o.id}`);
    else if (!here) leave('SCANNED_FAR', `scan:${o.id}`);
    else { existing.push(o.id); shapes.push({ id: `scan:${o.id}`, layer: 'PRODUCT', u, y: [o.position.y, o.position.y + o.height], d: hull(ring.map((p) => p[1])), covers: true, existing: true }); }
  }
  for (const [i, s] of (input.stairs ?? []).entries()) if (isAtWall(ringOf(s), length, faceOver([0, length]))) leave('STAIR', `stair:${i}`);
  if (scene.baseboard) leave('SKIRTING', 'baseboard');

  const { lines, faces } = visible(shapes, floor, ceiling, length);
  const facesOf = (id: string): UnfoldingRect[] => shapes.filter((s) => s.id === id || s.id.startsWith(`${id}:`)).flatMap((s) => faces.get(s.id) ?? [])
    .sort((a, b) => (b.u[1] - b.u[0]) * (b.y[1] - b.y[0]) - (a.u[1] - a.u[0]) * (a.y[1] - a.y[0]));
  const seenIds = new Set(subjects.filter((s) => facesOf(`item:${s.id}`).length > 0).map((s) => s.id));
  const found = subjects.map((s): UnfoldingSubject => ({ ...s, faces: facesOf(`item:${s.id}`), seen: seenIds.has(s.id) ? 'DRAWN' : s.host !== undefined && seenIds.has(s.host) ? 'BUILT_IN' : 'HIDDEN' }));
  for (const s of found) if (s.seen === 'HIDDEN') leave('HIDDEN', `item:${s.id}`, nameOf(s.item));
  const unseen = new Set(fixed.filter((f) => facesOf(f.id).length === 0).map((f) => f.id));
  // A recess goes with its lining.
  for (const f of fixed) if (unseen.has(f.id) && !(f.within && unseen.has(f.within))) leave('FIXED_HIDDEN', f.id, f.name);
  const marks = existing.map((id) => ({ id, faces: facesOf(`scan:${id}`) }));
  for (const m of marks) if (m.faces.length === 0) leave('SCANNED_HIDDEN', `scan:${m.id}`);
  const shown = [
    ...found.filter((s) => s.seen !== 'HIDDEN').map((s) => `item:${s.id}`), ...fixed.filter((f) => !unseen.has(f.id)).map((f) => f.id), ...marks.filter((m) => m.faces.length > 0).map((m) => `scan:${m.id}`),
    ...(self ? [`structure:${self.id}`, ...openings.map((o) => `opening:${o.id}`)] : []),
  ];

  return {
    wall: which, name: typeof which === 'number' ? wallName(which + 1) : wallName(interiorWalls(room, scene).findIndex((s) => s.id === which.structureId) + 1, which.side), length, floor, ceiling, lines, leftOut, shown, subjects: found, openings: openings.map((o) => ({ ...o, faces: facesOf(`opening:${o.id}`) })),
    fronts: fronts.map(({ shapes: ids, ...f }) => ({ ...f, faces: ids.flatMap((id) => faces.get(id) ?? []) })), existing: marks.filter((m) => m.faces.length > 0),
    cornices: shapes.filter((s) => s.id.startsWith('run:CORNICE:') && faces.has(s.id)).map((s) => s.y[1]),
    ...(hangingFrom === undefined ? {} : { hangingFrom }),
    // An interior wall has no neighbour that goes on in its line.
    jogs: wallIndex === null ? [] : ([['left', -1], ['right', 1]] as const).flatMap(([side, step]) => {
      const along = (steps: number) => { const w = walls[(wallIndex + step * steps + walls.length) % walls.length]!; return w.dir[0] * wall.dir[0] + w.dir[1] * wall.dir[1] >= STRAIGHT ? w : null; };
      const inLine = along(1), next = inLine ?? (walls.length < 5 ? null : along(2));
      if (!next) return [];
      const offset = inLine ? 0 : at(side === 'left' ? next.end : next.start)[1];
      return inLine || Math.abs(offset) > 1e-3 ? [{ side, offset, wallIndex: next.index }] : [];
    }),
  };
}

/** The pieces between all ends of the spans. */
function hullsOf(spans: readonly Span[], length: number): Span[] {
  const at = [...new Set([0, length, ...spans.flat()])].sort((a, b) => a - b);
  return at.slice(1).map((to, i): Span => [at[i]!, to]).filter(([a, b]) => b - a > 1e-3);
}

