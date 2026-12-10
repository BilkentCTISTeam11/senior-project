/**
 * CV3-11 (spec §4.1-§4.5, §6) — the pure engine of the built-in light lines (`LIGHT_LINE`): strip runs, profile bodies and wash descriptors
 * (`lightLineRuns`), the layer pass with its `LIGHT_*` rules (`resolveLightLines`, called by `resolveDesign`) and the price lines
 * (`lightLinePrice`). Nothing here knows three.js. `STAIR_LIGHT` is not handled here yet.
 *
 * Frame: a run's box is `[s0, s1] × [y0, y1] × [d0, d1]` in its HOST frame (`LineFrame`): plan point = `origin + dir·s + normal·d`, `y` metres
 * above the base floor. A wall-hosted line (and every side of a cove ring) uses its wall's frame (`d` = distance from the wall face into the
 * room); a slot uses its own line (`origin` = `a`, `d` across it).
 */
import {
  BUILT_IN_LED_KELVIN,
  LIGHT_LINE_LIMITS,
  isDesignZoneOfKind,
  type CeilingFrame,
  type DesignZone,
  type LightLine,
  type LightLineType,
  type RoomDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { cachedTriangles, normalizeHoleWinding, overlapPieces, regionTriangles } from './areaRegion';
import { ceilingAreaRegion } from './ceilingRings';
import { ceilingFaces } from './ceilingSurface';
import type { DesignIssueCode } from './designZones';
import { frameBands, frameProfileGeometry, frameSlabOf, hasFrameEffect, hasFrameProfile } from './frameProfile';
import { distancePointToSegment } from './geometry';
import { ensureCounterClockwise, pointInPolygon, polygonArea, segmentsIntersect, wallsOf } from './polygon';
import { LED_STRIP_PER_M_KURUS } from './runs/storagePrice';
import { LED_STRIP } from './storage/constants';
import { wallPriceOf, type LedRun, type WallBox, type WallTreatmentPrice, type WallTreatmentPriceLine } from './wallTreatments';

// ───────────────────────────── constants ─────────────────────────────

/** The dark channel of a shadow gap (flush with the wall face), metres. */
export const SHADOW_GAP_PROFILE = Object.freeze({ width: 0.02, depth: 0.02 });
/** The body of a ceiling slot; `width` is the `[min, max, default]` triple of the limits table. A washer is such a slot at the default width. */
export const SLOT_PROFILE = Object.freeze({ width: LIGHT_LINE_LIMITS.slotWidth, depth: 0.06 });
/** Wash heights (metres) and opacity scales (of the normal `ledWashOpacity`), spec §4.2, §4.3, §4.5. */
export const LIGHT_WASH = Object.freeze({
  cove: Object.freeze({ maxHeight: 0.35, openWidthShare: 0.25, opacity: 1 }),
  shadowGap: Object.freeze({ height: 0.15, opacity: 0.7 }),
  washer: Object.freeze({ maxHeight: 1.2, wallShare: 0.5, opacity: 0.8 }),
});

/** Per metre of profile, on top of `LED_STRIP_PER_M_KURUS` (integer kuruş, excluding KDV). A cove has none: the lip is ceiling work. */
// TODO(owner Q2): price — placeholders SHADOW_GAP 350, SLOT 600, WASHER 400 TL per metre.
export const LIGHT_LINE_PROFILE_PER_M_KURUS: Readonly<Record<LightLineType, number>> = Object.freeze({ COVE: 0, SHADOW_GAP: 35_000, SLOT: 60_000, WASHER: 40_000 });
// TODO(owner Q2): price — placeholder 750 TL per stair wall step light (priced from S7).
export const STAIR_LIGHT_SPOT_PIECE_KURUS = 75_000;

const EPS = 1e-6;
/** Same slack as a wall zone's span past the wall's end, and as an opening overlap. */
const TOLERANCE = 0.001;
/** A line's footprint may miss or exceed a ceiling plane by this area (m²) before it counts. */
const PLANE_OVERLAP_MIN = 1e-4;
const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

// ───────────────────────────── types ─────────────────────────────

export interface LineFrame {
  origin: Vec2;
  dir: Vec2;
  normal: Vec2;
}
/** A strip of a light line: a `LedRun` in its host frame. `wallIndex` is set for a run in a wall's frame. */
export interface LightRun extends LedRun {
  frame: LineFrame;
  wallIndex?: number;
}
/** The aluminium channel or plaster groove (role `LED_PROFILE`), in its host frame. */
export interface LightProfilePart {
  frame: LineFrame;
  box: WallBox;
  wallIndex?: number;
}
export interface LightWash {
  plane: 'WALL' | 'CEILING';
  /** WALL: down from the ceiling or up from the floor. CEILING: inward from `ring`. */
  dir: 'UP' | 'DOWN' | 'INWARD';
  /** How far the wash reaches, metres. */
  height: number;
  /** Scale of the normal wash opacity. */
  opacity: number;
  /** Cove only: the lip edge (the open centre's outline), counter-clockwise. */
  ring?: Vec2[];
}
export interface LightLineGeometry {
  zoneId: string;
  type: LightLineType;
  runs: LightRun[];
  profile: LightProfilePart[];
  /** Null for a slot (a flush diffuser only). */
  wash: LightWash | null;
  /** SLOT / WASHER: the visible width of the diffuser face, metres. */
  width?: number;
}
export interface LightLineRefusal {
  zoneId: string;
  code: DesignIssueCode;
  details?: Record<string, string | number>;
}
export type LightLineResult = ({ ok: true } & LightLineGeometry) | ({ ok: false } & LightLineRefusal);

/** What the design adds that a line needs beyond the merged room. */
export interface LightLineContext {
  /** The ceiling preset whose frame the merged room carries (absent: `room.ceilingFrame` is the room's own). */
  presetFrame?: { zoneId: string; frame: CeilingFrame };
}

// ───────────────────────────── helpers ─────────────────────────────

const lightBox = (key: string, role: WallBox['role'], s: [number, number], y: [number, number], d: [number, number]): WallBox => ({
  key,
  role,
  s: [r6(s[0]), r6(s[1])],
  y: [r6(y[0]), r6(y[1])],
  d: [r6(d[0]), r6(d[1])],
});

const wallFrame = (wall: ReturnType<typeof wallsOf>[number]): LineFrame => ({ origin: wall.start, dir: wall.dir, normal: wall.inwardNormal });

const runOf = (zoneId: string, kind: LedRun['kind'], frame: LineFrame, box: WallBox, wallIndex?: number): LightRun => ({
  zoneId,
  kind,
  box,
  length: r6(box.s[1] - box.s[0]),
  kelvin: BUILT_IN_LED_KELVIN,
  frame,
  ...(wallIndex !== undefined ? { wallIndex } : {}),
});

/** The shortest distance between the segment `a`-`b` and the room outline; -1 when it leaves the room. */
function distanceToWalls(a: Vec2, b: Vec2, polygon: readonly Vec2[]): number {
  if (!pointInPolygon(a, polygon) || !pointInPolygon(b, polygon)) return -1;
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!;
    const q = polygon[(i + 1) % polygon.length]!;
    if (segmentsIntersect(a, b, p, q)) return -1;
    best = Math.min(best, distancePointToSegment(a, p, q), distancePointToSegment(b, p, q), distancePointToSegment(p, a, b), distancePointToSegment(q, a, b));
  }
  return best;
}

interface Plane {
  y: number;
  sloped: boolean;
  tris: Vec2[][];
}

/** The ceiling planes below the main ceiling: dropped areas, and the room's frame (a profile: each of its bands). */
function loweredPlanes(room: RoomDocument): Plane[] {
  const planes: Plane[] = room.ceilingAreas.map((a) => ({
    y: room.ceilingHeight - a.elevation,
    sloped: a.transition !== undefined,
    tris: cachedTriangles(a, () => ceilingAreaRegion(a)),
  }));
  const frame = room.ceilingFrame;
  if (!frame || !hasFrameEffect(frame)) return planes;
  const outline = ensureCounterClockwise(room.floorPolygon);
  const band = (outer: Vec2[], inner: Vec2[] | null, y: number, sloped: boolean): Plane => ({
    y,
    sloped,
    tris: regionTriangles({ outline: outer, holes: inner ? normalizeHoleWinding([inner]) : [] }),
  });
  if (hasFrameProfile(frame)) {
    const geo = frameProfileGeometry(room.floorPolygon, frame);
    if (geo.ok) return [...planes, ...frameBands(geo).map((b) => band(b.outer, b.inner, room.ceilingHeight - b.dropInner, !b.flat))];
  }
  // A plain frame is one flat band; a sloped or unusable one is refused as a whole.
  const inner = outline.map((p, i) => insetVertex(outline, i, frame.width) ?? p);
  return [...planes, band(outline, inner, room.ceilingHeight - frame.elevation, hasFrameProfile(frame) || frame.transition !== undefined)];
}

/** Vertex `i` of the outline moved `distance` inward on the mitre of its two edges (null on a degenerate corner). */
function insetVertex(outline: readonly Vec2[], i: number, distance: number): Vec2 | null {
  const walls = wallsOf(outline);
  const a = walls[(i + walls.length - 1) % walls.length]!.inwardNormal;
  const b = walls[i]!.inwardNormal;
  const k = 1 + a[0] * b[0] + a[1] * b[1];
  if (k < EPS) return null;
  return [outline[i]![0] + ((a[0] + b[0]) * distance) / k, outline[i]![1] + ((a[1] + b[1]) * distance) / k];
}

/**
 * The height of the ONE flat ceiling plane a straight slot of `width` from `a` to `b` lies in, or null when it crosses a step, a slope or a
 * beam (spec §4.4: refuse anything not on a flat plane).
 */
function ceilingPlaneY(room: RoomDocument, a: Vec2, b: Vec2, width: number): number | null {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n: Vec2 = [(-(b[1] - a[1]) / length) * (width / 2), ((b[0] - a[0]) / length) * (width / 2)];
  const footprint = ensureCounterClockwise([
    [a[0] + n[0], a[1] + n[1]],
    [b[0] + n[0], b[1] + n[1]],
    [b[0] - n[0], b[1] - n[1]],
    [a[0] - n[0], a[1] - n[1]],
  ]);
  const size = polygonArea(footprint);
  const overlap = (tris: readonly Vec2[][]): number => overlapPieces([footprint], tris).reduce((sum, piece) => sum + polygonArea(piece), 0);
  const faced = room as Parameters<typeof ceilingFaces>[0];
  if (faced.ceilingMembers?.length)
    for (const face of ceilingFaces(faced))
      if (face.source === 'MEMBER' && overlap(regionTriangles({ outline: ensureCounterClockwise(face.outline), holes: [] })) > PLANE_OVERLAP_MIN) return null;
  const touched = loweredPlanes(room).flatMap((plane) => {
    const area = overlap(plane.tris);
    return area > PLANE_OVERLAP_MIN ? [{ plane, area }] : [];
  });
  if (!touched.length) return room.ceilingHeight;
  const y = touched[0]!.plane.y;
  const same = touched.every((t) => !t.plane.sloped && Math.abs(t.plane.y - y) < EPS);
  return same && size - touched.reduce((sum, t) => sum + t.area, 0) < PLANE_OVERLAP_MIN ? y : null;
}

// ───────────────────────────── runs and rules ─────────────────────────────

/**
 * One light line in `room` (the merged, effective room): its strips, profile and wash, or the first rule it breaks. The cove's one-per-frame
 * rule is `resolveLightLines`'.
 */
export function lightLineRuns(zone: LightLine, room: RoomDocument, design: LightLineContext = {}): LightLineResult {
  const refuse = (code: DesignIssueCode, details?: Record<string, string | number>): LightLineResult => ({ ok: false, zoneId: zone.id, code, ...(details ? { details } : {}) });
  const geometry = (g: Omit<LightLineGeometry, 'zoneId' | 'type'>): LightLineResult => ({ ok: true, zoneId: zone.id, type: zone.type, ...g });
  const host = zone.host;
  const ceiling = room.ceilingHeight;

  if (zone.type === 'COVE') {
    if (host.kind !== 'FRAME') return refuse('LIGHT_LINE_HOST_MISMATCH');
    const preset = design.presetFrame;
    const frame = host.zoneId === undefined ? (preset ? undefined : room.ceilingFrame) : preset?.zoneId === host.zoneId ? preset.frame : undefined;
    if (!frame) return refuse('LIGHT_LINE_HOST_MISSING', host.zoneId !== undefined ? { frameZoneId: host.zoneId } : undefined);
    const slab = frameSlabOf(frame);
    if (!slab || !hasFrameProfile(frame)) return refuse('LIGHT_COVE_NEEDS_LIP');
    const geo = frameProfileGeometry(room.floorPolygon, frame);
    if (!geo.ok) return refuse('LIGHT_COVE_NEEDS_LIP');
    // The ledge is entry k-1 (its inner ring), the lip entry k: the strip sits on the lip's top, `setback` behind its inner face.
    const ring = geo.rings[slab.k - 1]!;
    const toLedge = geo.steps.slice(0, slab.k).reduce((sum, s) => sum + s.run, 0);
    const d1 = toLedge + Math.max(LED_STRIP.depth, geo.steps[slab.k]!.run - LED_STRIP.setback);
    const drop = geo.steps[slab.k]!.drop;
    const underside = ceiling - drop;
    const y: [number, number] = [underside + slab.thickness, underside + slab.thickness + LED_STRIP.height];
    const walls = wallsOf(geo.poly);
    const runs = walls.flatMap((wall) => {
      const along = (p: Vec2): number => (p[0] - wall.start[0]) * wall.dir[0] + (p[1] - wall.start[1]) * wall.dir[1];
      // An opening that reaches up into the frame interrupts the strip on that wall.
      let spans: [number, number][] = [[along(ring[wall.index]!), along(ring[(wall.index + 1) % ring.length]!)]];
      for (const o of room.openings) {
        if (o.wallIndex !== wall.index || o.sillHeight + o.height <= underside + TOLERANCE) continue;
        spans = spans.flatMap(([a, b]): [number, number][] => [
          [a, Math.min(b, o.offset)],
          [Math.max(a, o.offset + o.width), b],
        ]).filter(([a, b]) => b - a > TOLERANCE);
      }
      return spans.map((s, n) => runOf(zone.id, 'COVE', wallFrame(wall), lightBox(`led:${wall.index}:${n}`, 'LED_STRIP', s, y, [d1 - LED_STRIP.depth, d1]), wall.index));
    });
    const xs = geo.open.map((p) => p[0]);
    const zs = geo.open.map((p) => p[1]);
    const openWidth = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
    const { maxHeight, openWidthShare, opacity } = LIGHT_WASH.cove;
    return geometry({ runs, profile: [], wash: { plane: 'CEILING', dir: 'INWARD', height: r6(Math.min(maxHeight, openWidth * openWidthShare)), opacity, ring: geo.open } });
  }

  if (zone.type === 'SLOT') {
    if (host.kind !== 'CEILING') return refuse('LIGHT_LINE_HOST_MISMATCH');
    const { a, b } = host;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const bad = lengthRefusal(length);
    if (bad) return refuse('LIGHT_LINE_LENGTH', bad);
    if (distanceToWalls(a, b, room.floorPolygon) < LIGHT_LINE_LIMITS.wallClearance - EPS) return refuse('LIGHT_LINE_AT_WALL');
    const width = zone.width ?? SLOT_PROFILE.width[2];
    const planeY = ceilingPlaneY(room, a, b, width);
    if (planeY === null) return refuse('LIGHT_SLOT_CROSSES_PLANE');
    const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const frame: LineFrame = { origin: a, dir, normal: [-dir[1], dir[0]] };
    const strip = lightBox('led', 'LED_STRIP', [0, length], [planeY - LED_STRIP.height, planeY], [-LED_STRIP.depth / 2, LED_STRIP.depth / 2]);
    const body = lightBox('profile', 'LED_PROFILE', [0, length], [planeY, planeY + SLOT_PROFILE.depth], [-width / 2, width / 2]);
    return geometry({ runs: [runOf(zone.id, 'SLOT', frame, strip)], profile: [{ frame, box: body }], wash: null, width });
  }

  if (host.kind !== 'WALL') return refuse('LIGHT_LINE_HOST_MISMATCH');
  const wallIndex = room.walls && room.walls.length === room.floorPolygon.length ? room.walls.findIndex((w) => w.id === host.wallId) : -1;
  const wall = wallsOf(room.floorPolygon)[wallIndex];
  if (!wall) return refuse('LIGHT_LINE_HOST_MISSING', { wallId: host.wallId });
  if (host.to > wall.length + TOLERANCE) return refuse('DESIGN_ZONE_OUTSIDE_ROOM', { wallId: host.wallId });
  const frame = wallFrame(wall);
  const s: [number, number] = [host.from, host.to];

  if (zone.type === 'SHADOW_GAP') {
    const atCeiling = host.edge === 'CEILING';
    if (atCeiling && room.ceilingFrame && hasFrameEffect(room.ceilingFrame)) return refuse('LIGHT_LINE_UNDER_FRAME');
    const bandOf = (height: number): [number, number] => (atCeiling ? [ceiling - height, ceiling] : [0, height]);
    const channel = bandOf(SHADOW_GAP_PROFILE.width);
    const hit = room.openings.find(
      (o) =>
        o.wallIndex === wallIndex &&
        Math.min(host.to, o.offset + o.width) - Math.max(host.from, o.offset) > TOLERANCE &&
        Math.min(channel[1], o.sillHeight + o.height) - Math.max(channel[0], o.sillHeight) > TOLERANCE,
    );
    if (hit) return refuse('LIGHT_LINE_OVER_OPENING', { openingId: hit.id });
    const strip = lightBox('led', 'LED_STRIP', s, bandOf(LED_STRIP.height), [0, LED_STRIP.depth]);
    const body = lightBox('profile', 'LED_PROFILE', s, channel, [0, SHADOW_GAP_PROFILE.depth]);
    return geometry({
      runs: [runOf(zone.id, 'SHADOW_GAP', frame, strip, wallIndex)],
      profile: [{ frame, box: body, wallIndex }],
      wash: { plane: 'WALL', dir: atCeiling ? 'DOWN' : 'UP', ...LIGHT_WASH.shadowGap },
    });
  }

  // WASHER: a ceiling slot parallel to the wall; a door or window below it is normal.
  const bad = lengthRefusal(host.to - host.from);
  if (bad) return refuse('LIGHT_LINE_LENGTH', bad);
  const offset = host.offset ?? LIGHT_LINE_LIMITS.washerOffset[2];
  const point = (at: number): Vec2 => [wall.start[0] + wall.dir[0] * at + wall.inwardNormal[0] * offset, wall.start[1] + wall.dir[1] * at + wall.inwardNormal[1] * offset];
  const a = point(host.from);
  const b = point(host.to);
  if (distanceToWalls(a, b, room.floorPolygon) < LIGHT_LINE_LIMITS.wallClearance - EPS) return refuse('LIGHT_LINE_AT_WALL');
  const width = SLOT_PROFILE.width[2];
  const planeY = ceilingPlaneY(room, a, b, width);
  if (planeY === null) return refuse('LIGHT_SLOT_CROSSES_PLANE');
  const strip = lightBox('led', 'LED_STRIP', s, [planeY - LED_STRIP.height, planeY], [offset - LED_STRIP.depth / 2, offset + LED_STRIP.depth / 2]);
  const body = lightBox('profile', 'LED_PROFILE', s, [planeY, planeY + SLOT_PROFILE.depth], [offset - width / 2, offset + width / 2]);
  const { maxHeight, wallShare, opacity } = LIGHT_WASH.washer;
  return geometry({
    runs: [runOf(zone.id, 'WASHER', frame, strip, wallIndex)],
    profile: [{ frame, box: body, wallIndex }],
    wash: { plane: 'WALL', dir: 'DOWN', height: r6(Math.min(maxHeight, ceiling * wallShare)), opacity },
    width,
  });
}

function lengthRefusal(length: number): Record<string, number> | null {
  const [min, max] = LIGHT_LINE_LIMITS.length;
  return length < min - EPS || length > max + EPS ? { length: r6(length), min, max } : null;
}

/** The light lines of a layer: the ones that apply (in array order) and why each other one does not. One cove per frame: the first wins. */
export function resolveLightLines(zones: readonly DesignZone[], room: RoomDocument, design: LightLineContext = {}): { lines: LightLineGeometry[]; refused: LightLineRefusal[] } {
  const lines: LightLineGeometry[] = [];
  const refused: LightLineRefusal[] = [];
  const coves = new Map<string, string>();
  const seen = new Set<string>();
  for (const zone of zones) {
    // A duplicate id is `resolveDesign`'s `DESIGN_ZONE_ID_DUPLICATE`; the first zone of the id wins.
    if (seen.has(zone.id)) continue;
    seen.add(zone.id);
    if (!isDesignZoneOfKind(zone, 'LIGHT_LINE')) continue;
    const result = lightLineRuns(zone, room, design);
    if (!result.ok) {
      const { ok: _ok, ...refusal } = result;
      refused.push(refusal);
      continue;
    }
    if (zone.type === 'COVE' && zone.host.kind === 'FRAME') {
      const key = zone.host.zoneId ?? '';
      const first = coves.get(key);
      if (first !== undefined) {
        refused.push({ zoneId: zone.id, code: 'LIGHT_COVE_DUPLICATE', details: { otherZoneId: first } });
        continue;
      }
      coves.set(key, zone.id);
    }
    const { ok: _ok, ...line } = result;
    lines.push(line);
  }
  return { lines, refused };
}

// ───────────────────────────── price ─────────────────────────────

/**
 * The reference price of the applied light lines, one line each (`lightLine`, `lightType`): metres of strip (integer mm) ×
 * `LED_STRIP_PER_M_KURUS` plus metres × the type's profile rate; the band of `WALL_TREATMENT_SPREAD_BP`. Dark strips are still priced.
 */
export function lightLinePrice(design: { lightLines: readonly LightLineGeometry[] }): WallTreatmentPrice {
  const lines: WallTreatmentPriceLine[] = [];
  for (const line of design.lightLines) {
    const mm = line.runs.reduce((sum, run) => sum + Math.round(run.length * 1000), 0);
    if (mm <= 0) continue;
    const parts = { strip: Math.round((LED_STRIP_PER_M_KURUS * mm) / 1000), profile: Math.round((LIGHT_LINE_PROFILE_PER_M_KURUS[line.type] * mm) / 1000) };
    lines.push({ kind: 'lightLine', lightType: line.type, zoneId: line.zoneId, kurus: parts.strip + parts.profile, quantity: mm / 1000, unit: 'METRE', parts });
  }
  return wallPriceOf(lines);
}
