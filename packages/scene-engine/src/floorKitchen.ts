import { isDesignZoneOfKind, type CapturedObject, type DesignZone, type MaterialRef, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { roundPointInRoom } from './areaEdit';
import { deriveSplitRegion } from './ceilingSplit';
import { ringInsideRoom } from './designZones';
import { distanceToBoundary, footprintCorners, type Footprint } from './geometry';
import { capRings } from './homeFootprint';
import { differenceMulti, intersectMulti, multiArea, offsetMulti, unionMulti, type MultiPoly2, type Poly2 } from './offsetRing';
import { ensureCounterClockwise, pointInPolygon, polygonArea, signedArea, validatePolygon, wallsOf } from './polygon';
import { raisedRegion } from './raisedAreas';
import { polygonIntersectionArea } from './stairOverlap';
import { structureBottom, structureCorners } from './structures';
import { reflexCuts } from './zones';
import { attachReasons, bestWall, kitchenBoxKind, scanBoxes } from './kitchenFromScan/scan';
import { DEFAULT_KITCHEN_SCAN_OPTIONS } from './kitchenFromScan/types';

/**
 * M9-9 part 9d (docs/tasks/mobile/M9-9-floor-question-spec.md rev 2 §3): the open-plan kitchen's floor area, pure.
 *
 * - **Evidence** (§3.1 R2): the visible scanned boxes, RoomPlan/detector duplicates counted once, sorted by the kitchen adapter's
 *   `scanBoxes` (wall attachment, bands). Wall spans: attached kitchen boxes, sinks, a hob that passes the base box test, and attached
 *   `storage` boxes on the same wall within 0.15 m (along the wall) of one of those. Free footprints: islands and bar counters.
 * - **Area order**: a confirmed P3-4 `KITCHEN` room zone, an L-shaped room's reflex cut, a strip along the run (deepest box + aisle).
 * - **Piece rules** (R13): raised areas clipped first (a podium inside the piece becomes a hole), a 2 cm morphological opening drops necks,
 *   floor-reaching structures wholly inside kept as holes (≤ 8), ≤ 32 vertices, then a 1 cm snap: each outline vertex takes the nearest grid
 *   point inside the unsnapped piece that keeps its two edges in the room (`snapOutline`; grid points are stable under the save's own
 *   `roundPointInRoom` re-snap), holes take the save's rounding; finally `ringInsideRoom` against the floor, else refused.
 * - **Single area**: no evidence, a piece under 2 m², a remainder under 4 m², or a kitchen of ≥ 70 % of the floor (a kitchen room).
 *
 * The zone itself is a design-layer `FLOOR_ZONE` with the reserved id `floorq-kitchen` (kot-plan / LV own the layer and its validator).
 */
export const FLOORQ_ZONE_PREFIX = 'floorq-';
export const FLOORQ_KITCHEN_ZONE_ID = 'floorq-kitchen';

/** Spec O5 (a): the aisle in front of the run, 1.20 m, adjustable 0.60–2.40 m in 0.30 m steps. */
export const KITCHEN_AISLE_M = 1.2;
export const KITCHEN_AISLE_STEPS: readonly number[] = Object.freeze([0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4]);
/** The reflex cut moves parallel to itself by these offsets (positive = a larger kitchen). The ±0.90 m range is this part's choice. */
export const KITCHEN_REFLEX_OFFSETS: readonly number[] = Object.freeze([-0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9]);

export const KITCHEN_AREA_LIMITS = Object.freeze({
  /** The strip is at least this deep before the aisle (a wall cabinet row is shallower than the base row it hangs over). */
  minRunDepth: 0.6,
  /** The strip runs this far past both ends of the run. */
  endPad: 0.1,
  /** Boxes of one wall closer than this along the wall form one run (a missing unit leaves no notch). */
  runJoinGap: 0.6,
  /** The storage joiner: the worker's `ADJACENT_GAP_M`. */
  joinerGap: 0.15,
  /** RoomPlan + detector boxes of one kind overlapping by this share of the smaller footprint count once. */
  dedupeOverlap: 0.5,
  minKitchen: 2,
  minRemainder: 4,
  /** A kitchen covering this share of the floor is a kitchen room: one area. */
  kitchenRoomShare: 0.7,
  /** A reflex cut's kitchen side may cover at most this share of the floor. */
  reflexMaxShare: 0.6,
  maxHoles: 8,
  maxVertices: 32,
  /** Step inference: a stored vertex within this of the candidate's (1 cm, plus float slack). */
  matchTolerance: 0.01 + 1e-6,
});

// ───────────────────────────── evidence ─────────────────────────────

/** Spec §1 definition: the room's boxes with `visible !== false` and no `hidden` captured edit. Replaced boxes stay (a replaced oven is still a kitchen). */
export function visibleCapturedObjects(room: Pick<RoomDocument, 'capturedObjects'>, scene: Pick<SceneDocument, 'capturedEdits'> | null | undefined): CapturedObject[] {
  const hidden = new Set((scene?.capturedEdits ?? []).filter((e) => e.hidden === true).map((e) => e.capturedId));
  return room.capturedObjects.filter((o) => o.visible !== false && !hidden.has(o.id));
}

const boxFootprint = (box: CapturedObject): Footprint => ({ cx: box.position.x, cz: box.position.z, width: box.width, depth: box.depth, rotationY: box.rotationY });
/** The dedupe key of a kitchen box: its adapter kind, the category itself where one kind covers several (hob and microwave, fridge and freezer). */
const dedupeKey = (category: string): string | undefined => {
  const kind = kitchenBoxKind(category);
  return kind === undefined ? undefined : kind === 'noTemplate' || kind === 'fridge' ? category : kind;
};

/**
 * RoomPlan + detector duplicates (§3.1): a `DETECTOR` box whose footprint overlaps a non-detector box of the same kind by ≥ 50 % of the
 * smaller footprint is dropped (the RoomPlan box is kept). Other boxes pass through untouched. Runs before any count.
 */
export function dedupeKitchenBoxes(objects: readonly CapturedObject[]): CapturedObject[] {
  const scanned = objects.filter((o) => o.source !== 'DETECTOR' && dedupeKey(o.category) !== undefined);
  return objects.filter((o) => {
    if (o.source !== 'DETECTOR') return true;
    const key = dedupeKey(o.category);
    if (key === undefined) return true;
    const mine = footprintCorners(boxFootprint(o));
    return !scanned.some((r) => {
      if (dedupeKey(r.category) !== key) return false;
      const smaller = Math.min(o.width * o.depth, r.width * r.depth);
      return polygonIntersectionArea(mine, footprintCorners(boxFootprint(r))) >= KITCHEN_AREA_LIMITS.dedupeOverlap * smaller - 1e-9;
    });
  });
}

/** A kitchen box on a wall: its extent along the wall (from the wall start) and how far its front stands into the room. */
export interface KitchenSpan {
  wall: number;
  a: number;
  b: number;
  front: number;
  boxId: string;
  category: string;
  /** True for a storage box that joined because it stands next to a kitchen box. */
  joined: boolean;
}

export interface KitchenEvidence {
  /** ≥ 2 kitchen boxes after dedupe, one of them oven / range / hob / dishwasher / sink. */
  ok: boolean;
  spans: KitchenSpan[];
  islands: { boxId: string; category: string; footprint: Footprint }[];
  /** Every counted box's floor centre (the reflex rule's side test). */
  centres: Vec2[];
  /** Every counted box's floor footprint (the hallway rule: a part of the candidate a kitchen box stands in is kitchen). */
  footprints: Vec2[][];
  /** Distinct counted boxes. */
  count: number;
  /** Detector duplicates dropped. */
  deduped: number;
}

const COOKING_OR_WET = new Set(['appliances.oven', 'appliances.range', 'appliances.hob', 'appliances.dishwasher', 'kitchen.sink']);

/** §3.1 R2: the kitchen evidence of `objects` (pass `visibleCapturedObjects`). Pure geometry, no labels, no catalogue. */
export function kitchenEvidence(room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>, objects: readonly CapturedObject[]): KitchenEvidence {
  const o = DEFAULT_KITCHEN_SCAN_OPTIONS;
  const kept = dedupeKitchenBoxes(objects);
  const scan = scanBoxes(room, kept, new Map(), o);
  const spanOf = (box: CapturedObject, category: string, wall: number, a: number, b: number, gap: number, joined = false): KitchenSpan => ({
    wall, a, b, front: Math.max(0, gap) + box.depth, boxId: box.id, category, joined,
  });
  const core: KitchenSpan[] = [
    ...scan.attached.filter((s) => s.evidence).map((s) => spanOf(s.box, s.category, s.wall, s.a, s.b, s.gap)),
    ...scan.sinks.map((s) => spanOf(s.box, s.category, s.wall, s.a, s.b, s.gap)),
  ];
  // The hob has no template, so the adapter leaves it unmatched with no wall: it gets a span when it passes the base box's attachment test.
  for (const u of scan.unmatched) {
    if (u.category !== 'appliances.hob') continue;
    const fit = bestWall(u.box, scan.walls);
    if (attachReasons(fit, u.box.depth, 'base', o).length === 0) core.push(spanOf(u.box, u.category, fit.wall, fit.a, fit.b, fit.gap));
  }
  // The storage joiner (worker `kitchenCandidates`): an attached generic cabinet on the same wall, within 0.15 m along it of a kitchen box.
  const joined = scan.attached
    .filter((s) => s.kind === 'storage')
    .filter((s) => core.some((c) => c.wall === s.wall && Math.max(c.a - s.b, s.a - c.b) <= KITCHEN_AREA_LIMITS.joinerGap + 1e-9))
    .map((s) => spanOf(s.box, s.category, s.wall, s.a, s.b, s.gap, true));
  const spans = [...core, ...joined];
  const islands = scan.unmatched
    .filter((u) => kitchenBoxKind(u.category) === 'island')
    .map((u) => ({ boxId: u.box.id, category: u.category, footprint: boxFootprint(u.box) }));
  const byId = new Map<string, { category: string; centre: Vec2; footprint: Vec2[] }>();
  const boxes = new Map(kept.map((b) => [b.id, b] as const));
  for (const s of spans) {
    const b = boxes.get(s.boxId)!;
    byId.set(s.boxId, { category: s.category, centre: [b.position.x, b.position.z], footprint: footprintCorners(boxFootprint(b)) });
  }
  for (const i of islands) byId.set(i.boxId, { category: i.category, centre: [i.footprint.cx, i.footprint.cz], footprint: footprintCorners(i.footprint) });
  const counted = [...byId.values()];
  const ok = counted.length >= 2 && counted.some((c) => COOKING_OR_WET.has(c.category));
  return {
    ok, spans, islands, centres: counted.map((c) => c.centre), footprints: counted.map((c) => c.footprint), count: counted.length, deduped: objects.length - kept.length,
  };
}

// ───────────────────────────── the piece ─────────────────────────────

/** A kitchen area ready for a `FLOOR_ZONE`: outline counter-clockwise, holes clockwise, every vertex on the 1 cm grid inside the room. */
export interface KitchenPiece {
  polygon: Vec2[];
  holes: Vec2[][];
  /** m², outline minus holes. */
  area: number;
}

export type KitchenRefusal = 'NO_EVIDENCE' | 'NO_PIECE' | 'TOO_SMALL' | 'REMAINDER_TOO_SMALL' | 'KITCHEN_ROOM' | 'TOO_MANY_HOLES' | 'OUTSIDE_ROOM' | 'GEOMETRY';

type Room = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'raisedAreas' | 'structures' | 'zones'>;
type Layer = Pick<SceneDocument, 'designZones'> | null | undefined;

const closedPoly = (ring: readonly Vec2[], holes: readonly (readonly Vec2[])[] = []): Poly2 => [ring.map(([x, z]) => [x, z] as Vec2), ...holes.map((h) => h.map(([x, z]) => [x, z] as Vec2))];

/** The floor the kitchen may cover: the outline minus every raised level (scanned podiums and designed rises), so the piece lies on the base floor. */
function baseFloor(room: Room, layer: Layer): MultiPoly2 {
  const floor: MultiPoly2 = [[ensureCounterClockwise(room.floorPolygon)]];
  const raised: MultiPoly2 = room.raisedAreas.map((a) => {
    const r = raisedRegion(a);
    return closedPoly(r.outline, r.holes);
  });
  for (const z of layer?.designZones ?? []) if (isDesignZoneOfKind(z, 'FLOOR_ZONE') && z.elevation !== undefined) raised.push(closedPoly(z.polygon, z.holes ?? []));
  return raised.length ? differenceMulti(floor, ...raised.map((p) => [p])) : floor;
}

const largest = (mp: MultiPoly2): Poly2 | null => {
  let best: Poly2 | null = null;
  let bestArea = 0;
  for (const poly of mp) {
    const a = multiArea([poly]);
    if (a > bestArea) {
      bestArea = a;
      best = poly;
    }
  }
  return best;
};

const cm = (v: number) => Math.round(v * 100) / 100;
const lattice = (p: Vec2): Vec2[] => {
  const x0 = Math.floor(p[0] * 100 + 1e-9) / 100;
  const z0 = Math.floor(p[1] * 100 + 1e-9) / 100;
  return [[cm(p[0]), cm(p[1])], [x0, z0], [cm(x0 + 0.01), z0], [x0, cm(z0 + 0.01)], [cm(x0 + 0.01), cm(z0 + 0.01)]];
};
const near = (q: Vec2, ring: readonly Vec2[]) => pointInPolygon(q, ring) || distanceToBoundary(q, ring) <= 1e-3;
/** One edge stays in the room: `ringInsideRoom` of the edge's thin triangle (its two ends and a point a hair inside the edge's midpoint). */
const edgeInside = (a: Vec2, b: Vec2, room: readonly Vec2[], inside: readonly Vec2[]): boolean => {
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return near(mid, room) && near(mid, inside) && ringInsideRoom([a, b], room);
};

/**
 * The 1 cm snap of the outline. A plain room-side rounding (`roundPointInRoom`, the save's own snap) can move a corner of the piece that sits
 * on a corner of the room so that an edge crosses the room's outline (the owner's salon 1: a 3–15 mm skew). So each vertex takes the nearest
 * grid point (of the 4 around it and its rounding) that lies in the unsnapped piece and the room and keeps both its edges inside; a grid point is
 * stable under the save's re-snap. Vertices that have no such point keep the save's rounding (and the room test below refuses the piece).
 */
function snapOutline(room: Room, ring: readonly Vec2[]): Vec2[] {
  const n = ring.length;
  const options = ring.map((p) =>
    lattice(p)
      .filter((q) => near(q, ring) && near(q, room.floorPolygon))
      .sort((a, b) => Math.hypot(a[0] - p[0], a[1] - p[1]) - Math.hypot(b[0] - p[0], b[1] - p[1])),
  );
  const out = ring.map((p, i) => options[i]![0] ?? roundPointInRoom(room.floorPolygon, p));
  for (let pass = 0; pass < 3; pass++) {
    let fixed = true;
    for (let i = 0; i < n; i++) {
      const prev = out[(i + n - 1) % n]!;
      const next = out[(i + 1) % n]!;
      if (edgeInside(prev, out[i]!, room.floorPolygon, ring) && edgeInside(out[i]!, next, room.floorPolygon, ring)) continue;
      const better = options[i]!.find((q) => edgeInside(prev, q, room.floorPolygon, ring) && edgeInside(q, next, room.floorPolygon, ring));
      if (better) out[i] = better;
      else fixed = false;
    }
    if (fixed) break;
  }
  return dedupeRing(out);
}

const dedupeRing = (ring: readonly Vec2[]): Vec2[] => {
  const out: Vec2[] = [];
  for (const q of ring) {
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  }
  while (out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1]) out.pop();
  return out;
};
/** Drops straight and back-tracking vertices (the zero-width spikes a boolean difference leaves where a wall end meets an edge). */
function dropSpikes(mp: MultiPoly2): MultiPoly2 {
  const clean = (ring: Vec2[]): Vec2[] => {
    const r = [...ring];
    for (let changed = true; changed && r.length > 3; ) {
      changed = false;
      for (let i = 0; i < r.length && r.length > 3; i++) {
        const p = r[(i + r.length - 1) % r.length]!;
        const q = r[i]!;
        const n = r[(i + 1) % r.length]!;
        const cross = (q[0] - p[0]) * (n[1] - q[1]) - (q[1] - p[1]) * (n[0] - q[0]);
        if (Math.abs(cross) < 1e-9 || Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6) {
          r.splice(i, 1);
          changed = true;
          i--;
        }
      }
    }
    return r;
  };
  return mp.map((poly) => poly.map(clean)).filter((poly) => poly[0]!.length >= 3);
}

const snapHole = (room: Room, ring: readonly Vec2[]): Vec2[] => dedupeRing(ring.map((p) => roundPointInRoom(room.floorPolygon, p)));

/**
 * A candidate region → a writable piece, or why not (R13): intersected with the base floor (raised areas clipped), the largest part kept,
 * floor-reaching structures wholly inside it cut out as holes (≤ 8), ≤ 32 vertices, snapped to 1 cm, inside the room after the snap.
 */
export function kitchenPiece(room: Room, candidate: MultiPoly2, layer?: Layer): { ok: true; piece: KitchenPiece } | { ok: false; reason: KitchenRefusal } {
  let mp: MultiPoly2;
  try {
    // A morphological opening (2 cm) drops the necks a raised area or a skewed wall leaves (a 4 mm strip past a podium in salon 1).
    mp = offsetMulti(offsetMulti(intersectMulti(candidate, baseFloor(room, layer)), -0.01), 0.01);
  } catch {
    return { ok: false, reason: 'GEOMETRY' };
  }
  let poly = largest(mp);
  if (!poly) return { ok: false, reason: 'NO_PIECE' };
  // Columns and wall stubs standing wholly inside the piece are holes of it (the resolver nets every structure footprint out anyway).
  const inner = (room.structures ?? [])
    .filter((s) => structureBottom(s, room.ceilingHeight) <= 1e-9)
    .map((s) => structureCorners(s))
    .filter((c) => c.every((p) => pointInPolygon(p, poly![0]!) && !poly!.slice(1).some((h) => pointInPolygon(p, h))));
  if (inner.length) {
    try {
      poly = largest(differenceMulti([poly], ...inner.map((c) => [[c]] as MultiPoly2))) ?? poly;
    } catch {
      return { ok: false, reason: 'GEOMETRY' };
    }
  }
  if (poly.length - 1 > KITCHEN_AREA_LIMITS.maxHoles) return { ok: false, reason: 'TOO_MANY_HOLES' };
  const capped = dropSpikes(capRings([poly], 0.01, KITCHEN_AREA_LIMITS.maxVertices))[0];
  if (!capped?.[0]) return { ok: false, reason: 'GEOMETRY' };
  const outline = ensureCounterClockwise(snapOutline(room, capped[0]));
  if (outline.length < 3 || outline.length > KITCHEN_AREA_LIMITS.maxVertices || validatePolygon(outline).length) return { ok: false, reason: 'GEOMETRY' };
  if (!ringInsideRoom(outline, room.floorPolygon)) return { ok: false, reason: 'OUTSIDE_ROOM' };
  const holes: Vec2[][] = [];
  for (const h of capped.slice(1)) {
    const ring = snapHole(room, h);
    if (ring.length < 3 || validatePolygon(ring).length || !ring.every((p) => pointInPolygon(p, outline))) continue; // a hole the snap collapsed is dropped
    holes.push(signedArea(ring) > 0 ? [...ring].reverse() : ring);
  }
  const area = polygonArea(outline) - holes.reduce((s, h) => s + polygonArea(h), 0);
  return { ok: true, piece: { polygon: outline, holes, area } };
}

/** The single-area limits of a piece against the gross floor (§3.1). */
export function kitchenLimit(piece: KitchenPiece, floorArea: number): KitchenRefusal | null {
  if (piece.area < KITCHEN_AREA_LIMITS.minKitchen) return 'TOO_SMALL';
  if (piece.area >= KITCHEN_AREA_LIMITS.kitchenRoomShare * floorArea) return 'KITCHEN_ROOM';
  if (floorArea - piece.area < KITCHEN_AREA_LIMITS.minRemainder) return 'REMAINDER_TOO_SMALL';
  return null;
}

// ───────────────────────────── candidates ─────────────────────────────

const rect = (wall: { start: Vec2; dir: Vec2; inwardNormal: Vec2 }, s0: number, s1: number, d0: number, d1: number): Vec2[] => {
  const at = (s: number, d: number): Vec2 => [wall.start[0] + wall.dir[0] * s + wall.inwardNormal[0] * d, wall.start[1] + wall.dir[1] * s + wall.inwardNormal[1] * d];
  return [at(s0, d0), at(s1, d0), at(s1, d1), at(s0, d1)];
};

/** The run strip for one aisle (§3.1 rule 4): per wall, the runs from `a − 0.10` to `b + 0.10`, deepest box (≥ 0.60) plus the aisle; islands grown by the aisle. */
export function kitchenStrip(room: Pick<RoomDocument, 'floorPolygon'>, evidence: KitchenEvidence, aisle: number): MultiPoly2 {
  const walls = wallsOf(room.floorPolygon);
  const parts: MultiPoly2[] = [];
  for (const wall of walls) {
    const spans = evidence.spans.filter((s) => s.wall === wall.index).sort((x, y) => x.a - y.a);
    if (!spans.length) continue;
    const depth = Math.max(KITCHEN_AREA_LIMITS.minRunDepth, ...spans.map((s) => s.front)) + aisle;
    let run = { a: spans[0]!.a, b: spans[0]!.b };
    const runs: { a: number; b: number }[] = [];
    for (const s of spans.slice(1)) {
      if (s.a - run.b <= KITCHEN_AREA_LIMITS.runJoinGap) run.b = Math.max(run.b, s.b);
      else {
        runs.push(run);
        run = { a: s.a, b: s.b };
      }
    }
    runs.push(run);
    // The strip starts a little behind the wall plane, so after the floor intersection it is flush with the wall (no sliver).
    for (const r of runs) parts.push([[ensureCounterClockwise(rect(wall, r.a - KITCHEN_AREA_LIMITS.endPad, r.b + KITCHEN_AREA_LIMITS.endPad, -0.05, depth))]]);
  }
  for (const i of evidence.islands)
    parts.push([[ensureCounterClockwise(footprintCorners({ ...i.footprint, width: i.footprint.width + 2 * aisle, depth: i.footprint.depth + 2 * aisle }))]]);
  if (!parts.length) return [];
  const united = unionMulti(parts);
  const keep = largest(united);
  return keep ? [keep] : [];
}

/** One step of the stepper: its aisle (strip) or offset (reflex cut) and its piece; null where the step breaks a limit or saturates. */
export interface KitchenStep {
  value: number;
  piece: KitchenPiece | null;
}

export type KitchenSource = 'ROOM_ZONE' | 'REFLEX' | 'STRIP';

export type KitchenArea =
  | {
      ok: true;
      source: KitchenSource;
      piece: KitchenPiece;
      /** Share of the gross floor. */
      share: number;
      /** The stepper's candidates (empty for a room zone: not adjustable here). */
      steps: KitchenStep[];
      /** The index of `piece` in `steps` (null when not adjustable). */
      stepIndex: number | null;
    }
  | { ok: false; reason: KitchenRefusal };

const insideRegion = (p: Vec2, ring: readonly Vec2[]) => pointInPolygon(p, ring);

/** The reflex cut whose one side holds every evidence centre and the other none, kitchen side ≤ 60 % (the smallest such side wins). */
function reflexChoice(room: Room, evidence: KitchenEvidence, floorArea: number): { a: Vec2; b: Vec2; side: 1 | -1 } | null {
  let best: { a: Vec2; b: Vec2; side: 1 | -1; area: number } | null = null;
  for (const cut of reflexCuts(room.floorPolygon)) {
    for (const side of [1, -1] as const) {
      const mine = deriveSplitRegion(room.floorPolygon, { ...cut, side });
      const other = deriveSplitRegion(room.floorPolygon, { ...cut, side: side === 1 ? -1 : 1 });
      if (!mine.ok || !other.ok) continue;
      if (!evidence.centres.every((c) => insideRegion(c, mine.polygon)) || evidence.centres.some((c) => insideRegion(c, other.polygon))) continue;
      const area = polygonArea(mine.polygon);
      if (area > KITCHEN_AREA_LIMITS.reflexMaxShare * floorArea + 1e-9) continue;
      if (!best || area < best.area) best = { ...cut, side, area };
    }
  }
  return best && { a: best.a, b: best.b, side: best.side };
}

/** Two pieces with the same outline and holes (a saturated step against a wall gives the neighbour's polygon again). */
const samePiece = (p: KitchenPiece, q: KitchenPiece) => ringsMatch(p.polygon, q.polygon, 1e-9) && holesMatch(p.holes, q.holes, 1e-9);

/** The hallway rule's numbers: the gap a short interior wall may leave and still close off a part, and the least area worth cutting. */
export const KITCHEN_HALL = Object.freeze({ gap: 0.25, minArea: 0.5, clean: 0.05 });

/**
 * The hallway rule (9d review H1): the part of the default candidate that a floor-reaching interior wall closes off from every kitchen box
 * (the owner's salons: the entry behind the wall at z ≈ 2.5 m, ~22 % of the L-cut). `W` = the floor-reaching WALL structures (no columns);
 * the candidate minus `W` grown by 0.25 m falls into parts; the parts holding a kitchen box centre or footprint are the kitchen; what they
 * reach again (grown back by 0.25 m, inside the candidate) is kept; every other part of at least 0.5 m² is the hall `E`. A doorway wider than
 * 2 × 0.25 m connects the parts, so such a hall stays (a documented limit). Null when nothing is cut.
 */
export function kitchenHall(room: Room, layer: Layer, evidence: KitchenEvidence, candidate: MultiPoly2): MultiPoly2 | null {
  const walls = (room.structures ?? []).filter((s) => s.kind === 'WALL' && structureBottom(s, room.ceilingHeight) <= 1e-9);
  if (!walls.length || !candidate.length) return null;
  try {
    const W = unionMulti(walls.map((s) => [[ensureCounterClockwise(structureCorners(s))]] as MultiPoly2));
    const base = intersectMulti(candidate, baseFloor(room, layer));
    const parts = differenceMulti(base, offsetMulti(W, KITCHEN_HALL.gap));
    const inPart = (p: Vec2, part: Poly2) => pointInPolygon(p, part[0]!) && !part.slice(1).some((h) => pointInPolygon(p, h));
    const keep = parts.filter(
      (part) => evidence.centres.some((c) => inPart(c, part)) || evidence.footprints.some((f) => multiArea(intersectMulti([part], [[ensureCounterClockwise(f)]])) > 1e-4),
    );
    if (!keep.length) return null;
    // What the kitchen parts reach again. The wall's own footprint is not added back (the review's `∪ W`): the piece then ends flat at the
    // wall's face instead of wrapping the wall, whose ends next to a skewed room edge fold under the 1 cm snap (both salons). Only parts of
    // at least 0.5 m² are the hall, so a wall standing inside the kitchen leaves no hole.
    const reach = intersectMulti(offsetMulti(keep, KITCHEN_HALL.gap), base);
    const hall = differenceMulti(base, reach).filter((part) => multiArea([part]) >= KITCHEN_HALL.minArea);
    return hall.length ? hall : null;
  } catch {
    return null;
  }
}

function steppedArea(
  room: Room, layer: Layer, floorArea: number, source: KitchenSource, values: readonly number[], defaultIndex: number, evidence: KitchenEvidence, candidate: (value: number) => MultiPoly2 | null,
): KitchenArea {
  // The hall is found once, on the default step, and cut from EVERY step (recomputed per step, a wider step would bring it back).
  const hall = kitchenHall(room, layer, evidence, candidate(values[defaultIndex]!) ?? []);
  const build = (value: number): MultiPoly2 | null => {
    const region = candidate(value);
    if (!region || !region.length || !hall) return region;
    try {
      // The cut leaves slits and spikes where a wall end meets the room's edge: straight vertices go, then a 5 cm opening drops anything
      // thinner than 10 cm that sticks out of the piece (rectilinear corners survive the mitred offsets).
      return dropSpikes(offsetMulti(offsetMulti(dropSpikes(differenceMulti(region, hall)), -KITCHEN_HALL.clean), KITCHEN_HALL.clean));
    } catch {
      return null;
    }
  };
  const raw: (KitchenPiece | null)[] = values.map((v) => {
    const region = build(v);
    if (!region || !region.length) return null;
    const r = kitchenPiece(room, region, layer);
    return r.ok && kitchenLimit(r.piece, floorArea) === null ? r.piece : null;
  });
  const first = build(values[defaultIndex]!);
  const fallback = first && first.length ? kitchenPiece(room, first, layer) : ({ ok: false, reason: 'NO_PIECE' } as const);
  if (!fallback.ok) return fallback;
  const limit = kitchenLimit(fallback.piece, floorArea);
  if (limit) return { ok: false, reason: limit };
  // Outward from the default, every kept step is strictly larger (Genişlet) or smaller (Daralt) than the last kept one: a saturated step (the
  // same piece again, or no more area because the room or the hall cut stops it) is dropped, so a tap always changes the area the right way.
  const steps: KitchenStep[] = values.map((value, i) => ({ value, piece: i === defaultIndex ? fallback.piece : (raw[i] ?? null) }));
  for (const dir of [1, -1] as const) {
    let last = fallback.piece;
    for (let i = defaultIndex + dir; i >= 0 && i < steps.length; i += dir) {
      const piece = steps[i]!.piece;
      if (!piece) continue;
      if (samePiece(piece, last) || (dir === 1 ? piece.area <= last.area + 1e-6 : piece.area >= last.area - 1e-6)) steps[i] = { value: steps[i]!.value, piece: null };
      else last = piece;
    }
  }
  return { ok: true, source, piece: fallback.piece, share: fallback.piece.area / floorArea, steps, stepIndex: defaultIndex };
}

/**
 * §3.1 rules 2–4 (rule 1, a stored `floorq-kitchen` zone, is the caller's: it wins and nothing here runs for the area itself). `layer` is the
 * design's own layer (designed rises are levels). A room zone needs no scan evidence (it is a confirmed fact); the other two do.
 */
export function deriveKitchenArea(room: Room, evidence: KitchenEvidence, layer?: Layer): KitchenArea {
  const floorArea = polygonArea(room.floorPolygon);
  const roomZone = (room.zones ?? []).find((z) => z.roomType === 'KITCHEN');
  if (roomZone) {
    const r = kitchenPiece(room, [[ensureCounterClockwise(roomZone.polygon)]], layer);
    if (!r.ok) return r;
    const limit = kitchenLimit(r.piece, floorArea);
    return limit ? { ok: false, reason: limit } : { ok: true, source: 'ROOM_ZONE', piece: r.piece, share: r.piece.area / floorArea, steps: [], stepIndex: null };
  }
  if (!evidence.ok) return { ok: false, reason: 'NO_EVIDENCE' };
  const cut = reflexChoice(room, evidence, floorArea);
  if (cut) {
    const dx = cut.b[0] - cut.a[0];
    const dz = cut.b[1] - cut.a[1];
    const len = Math.hypot(dx, dz);
    // The left normal; the kitchen is on the `side` of the line, so a positive offset moves the line away from it (a larger kitchen).
    const nx = (-dz / len) * -cut.side;
    const nz = (dx / len) * -cut.side;
    const r = steppedArea(room, layer, floorArea, 'REFLEX', KITCHEN_REFLEX_OFFSETS, KITCHEN_REFLEX_OFFSETS.indexOf(0), evidence, (off) => {
      const a: Vec2 = [cut.a[0] + nx * off, cut.a[1] + nz * off];
      const b: Vec2 = [cut.b[0] + nx * off, cut.b[1] + nz * off];
      const region = deriveSplitRegion(room.floorPolygon, { a, b, side: cut.side });
      if (!region.ok || !evidence.centres.every((c) => insideRegion(c, region.polygon))) return null;
      return [[ensureCounterClockwise(region.polygon)]];
    });
    // A refused reflex piece (a limit, the snap, the room test) falls through to the run strip, which may still fit.
    if (r.ok) return r;
  }
  return steppedArea(room, layer, floorArea, 'STRIP', KITCHEN_AISLE_STEPS, KITCHEN_AISLE_STEPS.indexOf(KITCHEN_AISLE_M), evidence, (aisle) => kitchenStrip(room, evidence, aisle));
}

// ───────────────────────────── the stored zone ─────────────────────────────

/** Same ring within `tol` per vertex, any start vertex, either winding. */
export function ringsMatch(a: readonly Vec2[], b: readonly Vec2[], tol: number = KITCHEN_AREA_LIMITS.matchTolerance): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const n = a.length;
  const near = (p: Vec2, q: Vec2) => Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol;
  for (const order of [b, [...b].reverse()]) {
    for (let k = 0; k < n; k++) {
      let all = true;
      for (let i = 0; i < n && all; i++) all = near(a[i]!, order[(i + k) % n]!);
      if (all) return true;
    }
  }
  return false;
}
const holesMatch = (a: readonly (readonly Vec2[])[], b: readonly (readonly Vec2[])[], tol: number) =>
  a.length === b.length && a.every((h) => b.some((g) => ringsMatch(h, g, tol)));

/** §3.3: the step a stored zone stands at (its polygon equals one candidate within 1 cm per vertex), or null (hand-edited, a room zone, nothing matches). */
export function kitchenStepOf(zone: { polygon: readonly Vec2[]; holes?: readonly (readonly Vec2[])[] | undefined }, steps: readonly KitchenStep[]): number | null {
  const i = steps.findIndex((s) => s.piece && ringsMatch(zone.polygon, s.piece.polygon) && holesMatch(zone.holes ?? [], s.piece.holes, KITCHEN_AREA_LIMITS.matchTolerance));
  return i < 0 ? null : i;
}

type FloorZone = Extract<DesignZone, { kind: 'FLOOR_ZONE' }>;
export const isFloorqZone = (zone: DesignZone): boolean => zone.id.startsWith(FLOORQ_ZONE_PREFIX);
/** The design's stored kitchen zone. */
export function storedKitchenZone(layer: Layer): FloorZone | undefined {
  const z = (layer?.designZones ?? []).find((zone) => zone.id === FLOORQ_KITCHEN_ZONE_ID);
  return z && isDesignZoneOfKind(z, 'FLOOR_ZONE') ? z : undefined;
}
/** §3.4: the user's own finish zones ("Bölgeler") make the question whole-floor only; a designed rise (with `elevation`) is a level, not a finish, and does not. */
export const hasUserFloorZones = (layer: Layer): boolean =>
  (layer?.designZones ?? []).some((z) => isDesignZoneOfKind(z, 'FLOOR_ZONE') && !isFloorqZone(z) && z.elevation === undefined);

/** The `FLOOR_ZONE` the kitchen answer writes: a finish only (no elevation), the reserved id. */
export function kitchenFloorZone(piece: Pick<KitchenPiece, 'polygon' | 'holes'>, finish: MaterialRef, name?: string): FloorZone {
  return {
    id: FLOORQ_KITCHEN_ZONE_ID,
    kind: 'FLOOR_ZONE',
    ...(name ? { name: name.slice(0, 40) } : {}),
    polygon: piece.polygon.map(([x, z]) => [x, z] as Vec2),
    ...(piece.holes.length ? { holes: piece.holes.map((h) => h.map(([x, z]) => [x, z] as Vec2)) } : {}),
    finish: { ...finish },
  } as FloorZone;
}
