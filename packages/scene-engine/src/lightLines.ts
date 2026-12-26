/**
 * CV3-11 (spec §4.1-§4.5, §6) — the pure engine of the built-in light lines (`LIGHT_LINE`): strip runs, profile bodies and wash descriptors
 * (`lightLineRuns`), the layer pass with its `LIGHT_*` rules (`resolveLightLines`, called by `resolveDesign`) and the price lines
 * (`lightLinePrice`). Nothing here knows three.js. The stair step lights (`STAIR_LIGHT`, spec §4.7) need the home's stairs, which the design layer does
 * not have: `resolveStairLights` / `stairLightPrice` run beside it, in the HOME frame of the stair layout.
 *
 * Frame: a run's box is `[s0, s1] × [y0, y1] × [d0, d1]` in its HOST frame (`LineFrame`): plan point = `origin + dir·s + normal·d`, `y` metres
 * above the base floor. A wall-hosted line (and every side of a cove ring) uses its wall's frame (`d` = distance from the wall face into the
 * room); a slot uses its own line (`origin` = `a`, `d` across it).
 */
import {
  BUILT_IN_LED_KELVIN,
  DESIGN_ID_PREFIX,
  LIGHT_LINE_LIMITS,
  isDesignZoneOfKind,
  type CeilingFrame,
  type DesignZone,
  type LightLine,
  type LightLineType,
  type RoomDocument,
  type StairLight,
  type StairLightMode,
  type StairParams,
  type Vec2,
} from '@keyif/scene-schema';
import { cachedTriangles, normalizeHoleWinding, overlapPieces, regionTriangles } from './areaRegion';
import { ceilingAreaRegion } from './ceilingRings';
import { ceilingFaces } from './ceilingSurface';
import type { DesignIssueCode } from './designZones';
import { frameBands, frameOpenOf, frameProfileGeometry, frameSlabOf, hasFrameEffect, hasFrameProfile, hasThickness, type FrameProfileResult } from './frameProfile';
import { distancePointToSegment } from './geometry';
import { offsetPolygonPerEdge } from './offset';
import { ensureCounterClockwise, pointInPolygon, polygonArea, segmentsIntersect, wallsOf } from './polygon';
import { LED_STRIP_PER_M_KURUS } from './runs/storagePrice';
import { LED_STRIP } from './storage/constants';
import { TREAD_THICKNESS, type StairLayout } from './stairs';
import { structureCorners } from './structures';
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

/** Per metre of profile, on top of `LED_STRIP_PER_M_KURUS` (integer kuruş, excluding KDV). A cove has none: the lip and the steps are ceiling work. */
// TODO(owner Q2): price — placeholders SHADOW_GAP 350, SLOT 600, WASHER 400 TL per metre.
export const LIGHT_LINE_PROFILE_PER_M_KURUS: Readonly<Record<LightLineType, number>> = Object.freeze({ COVE: 0, SHADOW_GAP: 35_000, SLOT: 60_000, WASHER: 40_000 });
// TODO(owner Q2): price — placeholder 750 TL per stair wall step light.
export const STAIR_LIGHT_SPOT_PIECE_KURUS = 75_000;

/** GENEL-28: the least width of a gap between two ceiling steps that holds a strip, and the least each step hangs under it (both hide the strip), metres. */
export const FRAME_GAP = Object.freeze({ minWidth: 0.03, minStep: 0.03 });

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
  /** WALL: down from the ceiling or up from the floor. CEILING: inward from `ring`; for a line between two steps outward from it, toward the wall. */
  dir: 'UP' | 'DOWN' | 'INWARD' | 'OUTWARD';
  /** How far the wash reaches, metres. */
  height: number;
  /** Scale of the normal wash opacity. */
  opacity: number;
  /** Cove only: the lip edge (the open centre's outline), counter-clockwise; between two steps the side of the next step, where the strip is. */
  ring?: Vec2[];
  /** Only for a cove between two steps: its wash lies on the gap's own ceiling and on the face of the outer step, not on the main ceiling. */
  between?: {
    /** The gap's ceiling, metres above the base floor. */
    y: number;
    /** The wall side of the gap: the face of the outer step stands on it and runs `riser` metres down from `y`. */
    outer: Vec2[];
    riser: number;
    /** An opening of a wall that reaches above this height interrupts the line there. */
    underside: number;
  };
}
export interface LightLineGeometry {
  zoneId: string;
  type: LightLineType;
  /** COVE: the line lies in the gap between two steps, not on the lip. */
  gap?: 1;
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
  /** The skylights that applied, with their plan outlines (`id` = the zone's id). Structures come with the room. */
  ceilingOpenings?: readonly { id: string; polygon: readonly Vec2[] }[];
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

/** The design zone behind a synthetic id (`dz:<zoneId>[:<n>]`); undefined for a fact. */
const designZoneOf = (id: string): string | undefined => (id.startsWith(DESIGN_ID_PREFIX) ? id.slice(DESIGN_ID_PREFIX.length).split(':')[0] : undefined);
const named = (zoneId: string | undefined): Record<string, string> | undefined => (zoneId === undefined ? undefined : { otherZoneId: zoneId });

/** The shortest distance between the segment `a`-`b` and a ring's boundary; 0 when they meet. */
function distanceToRing(a: Vec2, b: Vec2, ring: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    if (segmentsIntersect(a, b, p, q)) return 0;
    best = Math.min(best, distancePointToSegment(a, p, q), distancePointToSegment(b, p, q), distancePointToSegment(p, a, b), distancePointToSegment(q, a, b));
  }
  return best;
}

/** The shortest distance between the segment `a`-`b` and the room outline; -1 when it leaves the room. */
const distanceToWalls = (a: Vec2, b: Vec2, polygon: readonly Vec2[]): number => (pointInPolygon(a, polygon) && pointInPolygon(b, polygon) ? distanceToRing(a, b, polygon) : -1);

/** The plan rectangle of a line of `width` from `a` to `b`. */
function footprintOf(a: Vec2, b: Vec2, width: number): Vec2[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n: Vec2 = [(-(b[1] - a[1]) / length) * (width / 2), ((b[0] - a[0]) / length) * (width / 2)];
  return ensureCounterClockwise([
    [a[0] + n[0], a[1] + n[1]],
    [b[0] + n[0], b[1] + n[1]],
    [b[0] - n[0], b[1] - n[1]],
    [a[0] - n[0], a[1] - n[1]],
  ]);
}

const overlapWith = (footprint: Vec2[], tris: readonly Vec2[][]): number => overlapPieces([footprint], tris).reduce((sum, piece) => sum + polygonArea(piece), 0);

/**
 * A ceiling slot against what interrupts the ceiling besides its planes (the room's structures, the skylights): under one it crosses the plane,
 * closer than the wall clearance it is "at a wall".
 */
function obstacleRefusal(room: RoomDocument, design: LightLineContext, a: Vec2, b: Vec2, width: number): { code: DesignIssueCode; details: Record<string, string> | undefined } | null {
  const footprint = footprintOf(a, b, width);
  const obstacles = [
    ...(room.structures ?? []).map((st) => ({ ring: structureCorners(st), zoneId: designZoneOf(st.id) })),
    ...(design.ceilingOpenings ?? []).map((o) => ({ ring: [...o.polygon], zoneId: o.id as string | undefined })),
  ];
  const under = obstacles.find((o) => overlapWith(footprint, regionTriangles({ outline: ensureCounterClockwise(o.ring), holes: [] })) > PLANE_OVERLAP_MIN);
  if (under) return { code: 'LIGHT_SLOT_CROSSES_PLANE', details: named(under.zoneId) };
  const near = obstacles.find((o) => distanceToRing(a, b, o.ring) < LIGHT_LINE_LIMITS.wallClearance - EPS);
  return near ? { code: 'LIGHT_LINE_AT_WALL', details: named(near.zoneId) } : null;
}

interface Plane {
  y: number;
  sloped: boolean;
  tris: Vec2[][];
  /** The design zone that made the plane (a preset's area or frame). */
  zoneId: string | undefined;
}

/** The ceiling planes below the main ceiling: dropped areas, and the room's frame (a profile: each of its bands). */
function loweredPlanes(room: RoomDocument, design: LightLineContext): Plane[] {
  const planes: Plane[] = room.ceilingAreas.map((a) => ({
    y: room.ceilingHeight - a.elevation,
    sloped: a.transition !== undefined,
    tris: cachedTriangles(a, () => ceilingAreaRegion(a)),
    zoneId: designZoneOf(a.id),
  }));
  const frame = room.ceilingFrame;
  if (!frame || !hasFrameEffect(frame)) return planes;
  const zoneId = design.presetFrame?.zoneId;
  const band = (outer: Vec2[], inner: Vec2[] | null, y: number, sloped: boolean): Plane => ({
    y,
    sloped,
    tris: regionTriangles({ outline: outer, holes: inner ? normalizeHoleWinding([inner]) : [] }),
    zoneId,
  });
  if (hasFrameProfile(frame)) {
    const geo = frameProfileGeometry(room.floorPolygon, frame);
    if (geo.ok) return [...planes, ...frameBands(geo).map((b) => band(b.outer, b.inner, room.ceilingHeight - b.dropInner, !b.flat))];
  }
  // A plain frame is one flat band; a sloped or unusable one is refused as a whole.
  const open = frameOpenOf(room.floorPolygon, frame);
  return [...planes, band(ensureCounterClockwise(room.floorPolygon), open, room.ceilingHeight - frame.elevation, hasFrameProfile(frame) || frame.transition !== undefined)];
}

/**
 * The height of the ONE flat ceiling plane a straight line of `width` from `a` to `b` lies in; `y: null` when it crosses a step, a slope or a
 * beam (spec §4.4: refuse anything not on a flat plane), with the design zone that made the step when there is one.
 */
function ceilingPlane(room: RoomDocument, design: LightLineContext, a: Vec2, b: Vec2, width: number): { y: number } | { y: null; zoneId?: string | undefined } {
  const footprint = footprintOf(a, b, width);
  const size = polygonArea(footprint);
  const faced = room as Parameters<typeof ceilingFaces>[0];
  if (faced.ceilingMembers?.length)
    for (const face of ceilingFaces(faced))
      if (face.source === 'MEMBER' && overlapWith(footprint, regionTriangles({ outline: ensureCounterClockwise(face.outline), holes: [] })) > PLANE_OVERLAP_MIN) return { y: null };
  const touched = loweredPlanes(room, design).flatMap((plane) => {
    const area = overlapWith(footprint, plane.tris);
    return area > PLANE_OVERLAP_MIN ? [{ plane, area }] : [];
  });
  if (!touched.length) return { y: room.ceilingHeight };
  const y = touched[0]!.plane.y;
  const same = touched.every((t) => !t.plane.sloped && Math.abs(t.plane.y - y) < EPS);
  if (same && size - touched.reduce((sum, t) => sum + t.area, 0) < PLANE_OVERLAP_MIN) return { y };
  return { y: null, zoneId: touched.find((t) => t.plane.zoneId !== undefined)?.plane.zoneId };
}

// ───────────────────────────── runs and rules ─────────────────────────────

/**
 * GENEL-28: the gap between two steps of a frame profile, as the first and last of its entries, or null. Flat entries of one height, at least
 * 3 cm wide together, with an upright face at both sides to a step that hangs at least 3 cm lower: those faces hide the strip, a slope does not.
 * A profile has room for only one (at most 8 entries).
 */
export function frameGapOf(frame: Pick<CeilingFrame, 'profile'> | undefined | null): { from: number; to: number } | null {
  if (!hasFrameProfile(frame)) return null;
  const steps = frame.profile;
  for (let from = 2; from < steps.length; from++) {
    const [step, riser, before] = [steps[from]!, steps[from - 1]!, steps[from - 2]!];
    if (riser.run !== 0 || Math.abs(riser.drop - step.drop) > EPS || before.drop - step.drop < FRAME_GAP.minStep - EPS) continue;
    let to = from - 1;
    let width = 0;
    for (; to + 1 < steps.length; to++) {
      const next = steps[to + 1]!;
      if (!(next.run > 0) || Math.abs(next.drop - step.drop) > EPS || hasThickness(next.thickness)) break;
      width += next.run;
    }
    const after = steps[to + 1];
    if (width >= FRAME_GAP.minWidth - EPS && after?.run === 0 && after.drop - step.drop >= FRAME_GAP.minStep - EPS) return { from, to };
  }
  return null;
}

/**
 * The strips of a cove, one or more per wall: in the band `d` from the walls and at the height `y`, along `ring` (whose sides give the metres). An
 * opening that reaches above `underside`, up into the frame, interrupts the strip on its wall.
 */
function coveRuns(zoneId: string, geo: Extract<FrameProfileResult, { ok: true }>, room: RoomDocument, ring: readonly Vec2[], d: [number, number], y: [number, number], underside: number): LightRun[] {
  // The boxes end where the strips' own band ends, so neighbours never overlap in a corner; the metres stay on the ring.
  const edges = d.map((at) => {
    const inset = offsetPolygonPerEdge(geo.poly, geo.poly.map(() => at));
    return inset.ok ? inset.polygon : ring;
  });
  return wallsOf(geo.poly).flatMap((wall) => {
    const along = (p: Vec2): number => (p[0] - wall.start[0]) * wall.dir[0] + (p[1] - wall.start[1]) * wall.dir[1];
    const next = (wall.index + 1) % ring.length;
    const whole: [number, number] = [along(ring[wall.index]!), along(ring[next]!)];
    const boxStart = Math.max(...edges.map((e) => along(e[wall.index]!)));
    const boxEnd = Math.min(...edges.map((e) => along(e[next]!)));
    let spans: [number, number][] = [whole];
    for (const o of room.openings) {
      if (o.wallIndex !== wall.index || o.sillHeight + o.height <= underside + TOLERANCE) continue;
      spans = spans.flatMap(([a, b]): [number, number][] => [
        [a, Math.min(b, o.offset)],
        [Math.max(a, o.offset + o.width), b],
      ]).filter(([a, b]) => b - a > TOLERANCE);
    }
    return spans.map(([a, b], n) => {
      const s: [number, number] = [a === whole[0] ? boxStart : Math.max(a, boxStart), b === whole[1] ? boxEnd : Math.min(b, boxEnd)];
      const run = runOf(zoneId, 'COVE', wallFrame(wall), lightBox(`led:${wall.index}:${n}`, 'LED_STRIP', s, y, d), wall.index);
      return { ...run, length: r6(b - a) };
    });
  });
}

/**
 * One light line in `room` (the merged, effective room): its strips, profile and wash, or the first rule it breaks. The cove's one-per-place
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
    const frameZone = host.zoneId !== undefined ? { frameZoneId: host.zoneId } : undefined;
    if (!frame) return refuse('LIGHT_LINE_HOST_MISSING', frameZone);
    if (zone.gap !== undefined) {
      const gap = frameGapOf(frame);
      const geo = gap && frameProfileGeometry(room.floorPolygon, frame);
      // `context` picks the wording (`LIGHT_COVE_NEEDS_LIP_gap`): no such place in the steps, or (`_fit`) steps the room is too small for.
      if (!gap || !geo) return refuse('LIGHT_COVE_NEEDS_LIP', { ...frameZone, context: 'gap' });
      if (!geo.ok) return refuse('LIGHT_COVE_NEEDS_LIP', { ...frameZone, context: 'fit' });
      const { steps, rings } = geo;
      const drop = steps[gap.from]!.drop;
      const y = ceiling - drop;
      const inner = steps.slice(0, gap.to + 1).reduce((sum, s) => sum + s.run, 0);
      const width = steps.slice(gap.from, gap.to + 1).reduce((sum, s) => sum + s.run, 0);
      const underside = ceiling - Math.max(...steps.slice(0, gap.from).map((s) => s.drop));
      // Against the gap's ceiling, behind the wall-facing side of the next step: from the middle of the room that step hides it.
      const runs = coveRuns(zone.id, geo, room, rings[gap.to]!, [inner - LED_STRIP.depth, inner], [y - LED_STRIP.height, y], underside);
      const between = { y: r6(y), outer: rings[gap.from - 1]!, riser: r6(steps[gap.from - 2]!.drop - drop), underside: r6(underside) };
      return geometry({ gap: 1, runs, profile: [], wash: { plane: 'CEILING', dir: 'OUTWARD', height: r6(width), opacity: LIGHT_WASH.cove.opacity, ring: rings[gap.to]!, between } });
    }
    const slab = frameSlabOf(frame);
    if (!slab || !hasFrameProfile(frame)) return refuse('LIGHT_COVE_NEEDS_LIP', frameZone);
    const geo = frameProfileGeometry(room.floorPolygon, frame);
    if (!geo.ok) return refuse('LIGHT_COVE_NEEDS_LIP', { ...frameZone, context: 'fit' });
    // The ledge is entry k-1 (its inner ring), the lip entry k: the strip sits on the lip's top, `setback` behind its inner face.
    const ring = geo.rings[slab.k - 1]!;
    const toLedge = geo.steps.slice(0, slab.k).reduce((sum, s) => sum + s.run, 0);
    const d1 = toLedge + Math.max(LED_STRIP.depth, geo.steps[slab.k]!.run - LED_STRIP.setback);
    const underside = ceiling - geo.steps[slab.k]!.drop;
    const runs = coveRuns(zone.id, geo, room, ring, [d1 - LED_STRIP.depth, d1], [underside + slab.thickness, underside + slab.thickness + LED_STRIP.height], underside);
    // Approximate: the narrower side of the open centre's bounding box (an L-shaped centre has narrower arms); it only sizes the wash.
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
    const blocked = obstacleRefusal(room, design, a, b, width);
    if (blocked) return refuse(blocked.code, blocked.details);
    const plane = ceilingPlane(room, design, a, b, width);
    if (plane.y === null) return refuse('LIGHT_SLOT_CROSSES_PLANE', named(plane.zoneId));
    const planeY = plane.y;
    const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const frame: LineFrame = { origin: a, dir, normal: [-dir[1], dir[0]] };
    // The strip sits at the top of the body, inside it.
    const top = planeY + SLOT_PROFILE.depth;
    const strip = lightBox('led', 'LED_STRIP', [0, length], [top - LED_STRIP.height, top], [-LED_STRIP.depth / 2, LED_STRIP.depth / 2]);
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
    if (atCeiling && room.ceilingFrame && hasFrameEffect(room.ceilingFrame)) return refuse('LIGHT_LINE_UNDER_FRAME', named(design.presetFrame?.zoneId));
    // The ceiling edge follows the ceiling over the channel (a dropped area along the wall lowers it); one height per line.
    let top = ceiling;
    if (atCeiling) {
      const inward = SHADOW_GAP_PROFILE.depth / 2;
      const point = (at: number): Vec2 => [wall.start[0] + wall.dir[0] * at + wall.inwardNormal[0] * inward, wall.start[1] + wall.dir[1] * at + wall.inwardNormal[1] * inward];
      const plane = ceilingPlane(room, design, point(host.from), point(host.to), SHADOW_GAP_PROFILE.depth);
      // `context` picks the gap's own wording (`LIGHT_SLOT_CROSSES_PLANE_gap`).
      if (plane.y === null) return refuse('LIGHT_SLOT_CROSSES_PLANE', { ...named(plane.zoneId), context: 'gap' });
      top = plane.y;
    }
    const bandOf = (height: number): [number, number] => (atCeiling ? [top - height, top] : [0, height]);
    const channel = bandOf(SHADOW_GAP_PROFILE.width);
    const hit = room.openings.find(
      (o) =>
        o.wallIndex === wallIndex &&
        Math.min(host.to, o.offset + o.width) - Math.max(host.from, o.offset) > TOLERANCE &&
        Math.min(channel[1], o.sillHeight + o.height) - Math.max(channel[0], o.sillHeight) > TOLERANCE,
    );
    if (hit) {
      const other = designZoneOf(hit.id);
      return refuse('LIGHT_LINE_OVER_OPENING', { openingId: hit.id, ...named(other) });
    }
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
  const blocked = obstacleRefusal(room, design, a, b, width);
  if (blocked) return refuse(blocked.code, blocked.details);
  const plane = ceilingPlane(room, design, a, b, width);
  if (plane.y === null) return refuse('LIGHT_SLOT_CROSSES_PLANE', named(plane.zoneId));
  const planeY = plane.y;
  const top = planeY + SLOT_PROFILE.depth;
  const strip = lightBox('led', 'LED_STRIP', s, [top - LED_STRIP.height, top], [offset - LED_STRIP.depth / 2, offset + LED_STRIP.depth / 2]);
  const body = lightBox('profile', 'LED_PROFILE', s, [planeY, planeY + SLOT_PROFILE.depth], [offset - width / 2, offset + width / 2]);
  const { maxHeight, wallShare, opacity } = LIGHT_WASH.washer;
  return geometry({
    runs: [runOf(zone.id, 'WASHER', frame, strip, wallIndex)],
    profile: [{ frame, box: body, wallIndex }],
    wash: { plane: 'WALL', dir: 'DOWN', height: r6(Math.min(maxHeight, planeY * wallShare)), opacity },
    width,
  });
}

function lengthRefusal(length: number): Record<string, number> | null {
  const [min, max] = LIGHT_LINE_LIMITS.length;
  return length < min - EPS || length > max + EPS ? { length: r6(length), min, max } : null;
}

/** The light lines of a layer: the ones that apply (in array order) and why each other one does not. One cove per place of a frame (its lip, its gap): the first wins. */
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
      const key = JSON.stringify([zone.host.zoneId ?? null, zone.gap ?? null]);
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
    lines.push({ kind: 'lightLine', lightType: line.gap ? 'COVE_GAP' : line.type, zoneId: line.zoneId, kurus: parts.strip + parts.profile, quantity: mm / 1000, unit: 'METRE', parts });
  }
  return wallPriceOf(lines);
}

// ───────────────────────────── stair step light (§4.7) ─────────────────────────────

/** Sizes (metres) of the step lights: the strip stops short of the stair's sides; the wall spot is a square above its tread. */
export const STAIR_LIGHT = Object.freeze({ endInset: 0.05, washReach: 0.15, washOpacity: 1, spot: 0.08, spotDepth: 0.008, spotHeight: 0.3 });

/** A stair a light can hang on (one the room shows), in the HOME frame. `autoWall`: the sides the railing code found against a wall. */
export interface LightStair {
  connectionId: string;
  layout: StairLayout;
  params: StairParams;
  autoWall?: { left: boolean; right: boolean } | undefined;
}

type Point3 = [number, number, number];
export interface StairLightGeometry {
  zoneId: string;
  connectionId: string;
  mode: StairLightMode;
  /** NOSING: one strip per lit step. WALL_SPOT: one box per spot (length 0: priced by the piece). */
  runs: LightRun[];
  /** The glow below each strip: a quad, its first two corners at the strip. */
  washes: [Point3, Point3, Point3, Point3][];
}
export type StairLightResult = ({ ok: true } & StairLightGeometry) | ({ ok: false } & LightLineRefusal);

/** One step in walking order: the front edge `a`-`b` of the tread at `y`, over the tread (or floor) at `y0`; `forward` is the walking direction. */
interface Step {
  a: Vec2;
  b: Vec2;
  forward: Vec2;
  y: number;
  y0: number;
  /** Pie treads: the point of the outer side wall and the unit normal from it to the stair, null on the other side. */
  spot: (side: 'LEFT' | 'RIGHT') => { at: Vec2; normal: Vec2 } | null;
}

const leftOf = (d: Vec2): Vec2 => [d[1], -d[0]];
const midOf = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function stairSteps(layout: StairLayout, width: number): Step[] {
  const steps: Step[] = [];
  const push = (step: Step): void => {
    const last = steps[steps.length - 1];
    const [m0, m1] = [midOf(step.a, step.b), last ? midOf(last.a, last.b) : null];
    // A winder's first riser is also the flight's last one.
    if (m1 && Math.abs(last!.y - step.y) < 0.001 && Math.hypot(m0[0] - m1[0], m0[1] - m1[1]) < 0.05) return;
    steps.push(step);
  };
  const flight = (f: StairLayout['flights'][number]): void => {
    f.risers.forEach((riser, i) => {
      const at = riser.at;
      const half: Vec2 = [(f.perp[0] * width) / 2, (f.perp[1] * width) / 2];
      const tread = f.treads[i];
      const middle = tread ? (tread.u1 - tread.u0) / 2 : 0.12;
      push({
        a: [at[0] - half[0], at[1] - half[1]],
        b: [at[0] + half[0], at[1] + half[1]],
        forward: f.dir,
        y: riser.y1,
        y0: riser.y0,
        spot: (side) => {
          const l = leftOf(f.dir);
          const out: Vec2 = side === 'LEFT' ? l : [-l[0], -l[1]];
          return { at: [at[0] + f.dir[0] * middle + (out[0] * width) / 2, at[1] + f.dir[1] * middle + (out[1] * width) / 2], normal: [-out[0], -out[1]] };
        },
      });
    });
  };
  const winder = (w: StairLayout['winders'][number]): void => {
    const [inner, outer] = w.riser;
    const length = Math.hypot(outer[0] - inner[0], outer[1] - inner[1]);
    if (length < EPS) return;
    const centre = w.polygon.reduce<Vec2>((sum, p) => [sum[0] + p[0] / w.polygon.length, sum[1] + p[1] / w.polygon.length], [0, 0]);
    let forward: Vec2 = [-(outer[1] - inner[1]) / length, (outer[0] - inner[0]) / length];
    if ((centre[0] - inner[0]) * forward[0] + (centre[1] - inner[1]) * forward[1] < 0) forward = [-forward[0], -forward[1]];
    const l = leftOf(forward);
    const outerSide = (outer[0] - inner[0]) * l[0] + (outer[1] - inner[1]) * l[1] > 0 ? 'LEFT' : 'RIGHT';
    const previous = steps[steps.length - 1];
    push({
      a: inner,
      b: outer,
      forward,
      y: w.y,
      y0: previous ? previous.y : w.y - (layout.rises[0] ?? 0.18),
      spot: (side) => {
        if (side !== outerSide || w.outer.length < 2) return null;
        // The middle of the longest piece of the outer boundary.
        let best: { a: Vec2; b: Vec2; length: number } | null = null;
        for (let i = 0; i + 1 < w.outer.length; i++) {
          const [p, q] = [w.outer[i]!, w.outer[i + 1]!];
          const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (!best || len > best.length) best = { a: p, b: q, length: len };
        }
        if (!best || best.length < EPS) return null;
        const at = midOf(best.a, best.b);
        let normal: Vec2 = [-(best.b[1] - best.a[1]) / best.length, (best.b[0] - best.a[0]) / best.length];
        if ((centre[0] - at[0]) * normal[0] + (centre[1] - at[1]) * normal[1] < 0) normal = [-normal[0], -normal[1]];
        return { at, normal };
      },
    });
  };
  if (layout.flights[0]) flight(layout.flights[0]);
  layout.winders.forEach(winder);
  layout.flights.slice(1).forEach(flight);
  return steps;
}

/** Whether the stair stands against a wall on `side` (of the walking direction): `wallSide`, else the detected wall contact. */
export function stairHasWall(stair: LightStair, side: 'LEFT' | 'RIGHT'): boolean {
  const set = stair.params.wallSide;
  if (set !== undefined) return set === 'BOTH' || set === side;
  return (side === 'LEFT' ? stair.autoWall?.left : stair.autoWall?.right) === true;
}

/** One stair light on its stair (spec §4.7), or why it is not drawn or priced. */
export function stairLightRuns(zone: StairLight, stairs: readonly LightStair[]): StairLightResult {
  const refuse = (code: DesignIssueCode): StairLightResult => ({ ok: false, zoneId: zone.id, code });
  const stair = stairs.find((s) => s.connectionId === zone.connectionId);
  if (!stair) return refuse('STAIR_LIGHT_STAIR_MISSING');
  const { layout, params } = stair;
  const side = zone.side;
  if (zone.mode === 'WALL_SPOT' && (params.type === 'SPIRAL' || !side || !stairHasWall(stair, side))) return refuse('STAIR_LIGHT_NO_WALL');
  const runs: LightRun[] = [];
  const washes: StairLightGeometry['washes'] = [];
  const drop = params.openRisers ? TREAD_THICKNESS : 0.005;
  stairSteps(layout, params.width).forEach((step, i) => {
    if (i % zone.every !== 0) return;
    if (zone.mode === 'WALL_SPOT') {
      const spot = step.spot(side!);
      if (!spot) return;
      const frame: LineFrame = { origin: spot.at, dir: [spot.normal[1], -spot.normal[0]], normal: spot.normal };
      const y = step.y + STAIR_LIGHT.spotHeight;
      const face = lightBox(`spot:${i}`, 'LED_STRIP', [-STAIR_LIGHT.spot / 2, STAIR_LIGHT.spot / 2], [y, y + STAIR_LIGHT.spot], [0, STAIR_LIGHT.spotDepth]);
      runs.push({ ...runOf(zone.id, 'STAIR', frame, face), length: 0 });
      return;
    }
    const length = Math.hypot(step.b[0] - step.a[0], step.b[1] - step.a[1]);
    if (length - 2 * STAIR_LIGHT.endInset < 0.05) return;
    // The strip stands out of the riser face, toward who climbs: `normal` = [-dir.z, dir.x] = -forward.
    const normal: Vec2 = [-step.forward[0], -step.forward[1]];
    const dir: Vec2 = [normal[1], -normal[0]];
    const along = (p: Vec2): number => p[0] * dir[0] + p[1] * dir[1];
    const origin = along(step.a) <= along(step.b) ? step.a : step.b;
    const frame: LineFrame = { origin, dir, normal };
    const top = step.y - drop;
    const s: [number, number] = [STAIR_LIGHT.endInset, length - STAIR_LIGHT.endInset];
    const strip = lightBox(`step:${i}`, 'LED_STRIP', s, [top - LED_STRIP.height, top], [0, LED_STRIP.depth]);
    runs.push(runOf(zone.id, 'STAIR', frame, strip));
    const point = (at: number, out: number, y: number): Point3 => [r6(origin[0] + dir[0] * at + normal[0] * out), r6(y), r6(origin[1] + dir[1] * at + normal[1] * out)];
    const bottom = top - LED_STRIP.height;
    if (params.openRisers) {
      // On the tread below, from under the nosing back toward who climbs.
      const y = step.y0 + 0.002;
      washes.push([point(s[0], 0, y), point(s[1], 0, y), point(s[1], STAIR_LIGHT.washReach, y), point(s[0], STAIR_LIGHT.washReach, y)]);
    } else {
      const low = Math.max(step.y0, bottom - STAIR_LIGHT.washReach);
      washes.push([point(s[0], 0.001, bottom), point(s[1], 0.001, bottom), point(s[1], 0.001, low), point(s[0], 0.001, low)]);
    }
  });
  return { ok: true, zoneId: zone.id, connectionId: zone.connectionId, mode: zone.mode, runs, washes };
}

/** The stair lights of a layer on the given stairs: the ones that apply and why each other one does not. One per stair: the first wins. */
export function resolveStairLights(zones: readonly DesignZone[], stairs: readonly LightStair[]): { lights: StairLightGeometry[]; refused: LightLineRefusal[] } {
  const lights: StairLightGeometry[] = [];
  const refused: LightLineRefusal[] = [];
  const taken = new Set<string>();
  for (const zone of zones) {
    if (!isDesignZoneOfKind(zone, 'STAIR_LIGHT')) continue;
    if (taken.has(zone.connectionId)) {
      refused.push({ zoneId: zone.id, code: 'STAIR_LIGHT_DUPLICATE' });
      continue;
    }
    taken.add(zone.connectionId);
    const result = stairLightRuns(zone, stairs);
    if (result.ok) {
      const { ok: _ok, ...light } = result;
      lights.push(light);
    } else {
      const { ok: _ok, ...refusal } = result;
      refused.push(refusal);
    }
  }
  return { lights, refused };
}

/** The reference price of the applied stair lights: metres of strip (integer mm) × `LED_STRIP_PER_M_KURUS`, or spots × the piece price. */
export function stairLightPrice(lights: readonly StairLightGeometry[]): WallTreatmentPrice {
  const lines: WallTreatmentPriceLine[] = [];
  for (const light of lights) {
    if (light.mode === 'WALL_SPOT') {
      const pieces = light.runs.length;
      if (pieces) lines.push({ kind: 'stairLight', zoneId: light.zoneId, kurus: pieces * STAIR_LIGHT_SPOT_PIECE_KURUS, quantity: pieces, unit: 'PIECE', parts: { spot: pieces * STAIR_LIGHT_SPOT_PIECE_KURUS } });
      continue;
    }
    const mm = light.runs.reduce((sum, run) => sum + Math.round(run.length * 1000), 0);
    if (mm <= 0) continue;
    const kurus = Math.round((LED_STRIP_PER_M_KURUS * mm) / 1000);
    lines.push({ kind: 'stairLight', zoneId: light.zoneId, kurus, quantity: mm / 1000, unit: 'METRE', parts: { strip: kurus } });
  }
  return wallPriceOf(lines);
}
