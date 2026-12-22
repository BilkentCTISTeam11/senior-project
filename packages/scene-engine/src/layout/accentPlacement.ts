import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { previousAnchorsOf } from '../anchors';
import { convexPolygonsOverlap, distancePointToSegment, footprintCorners } from '../geometry';
import { lightBudget, resolveFixtureLights, type FixtureDims } from '../lighting';
import { wallsOf } from '../polygon';
import { footprintOf, productKind, validateScene, type ProductDims } from '../validation';
import { layoutUnreachableOpenings } from './solve';
import { POPULATION_SETS } from './graph/registry';

/*
 * AI-29 step 5: accent items that belong to no seating group (flag AI_SEATING_GROUPS only; the API calls this after the solve).
 *
 *  (a) FLOOR LAMP (`lambader`): a soft preference for a room CORNER (both walls within CORNER_GAP of the lamp's edge) next to the
 *      seating group; second choice a wall spot beside a seat end; a lamp standing free in the room costs most. Cost, never a
 *      rejection: the terms rank candidates, the real validator + walkway + a window/door-front strip decide admissibility.
 *      Applies to a moved lamp (rearrange) and to a lamp placed from scratch.
 *  (b) MINIMAL MOVEMENT (rearrange): a moved lamp keeps its INPUT pose when that pose is admissible and its cost is not worse than the
 *      cheapest admissible candidate by more than INPUT_MARGIN (ties go to the input). A moved ceiling spot that is admissible at its
 *      input pose is put back there (spots are spread by code and the owner prefers the input arrangement).
 *
 * Cost (points, lower is better; 1 = mild defect):
 *   corner    0 in a corner | WALL_ONLY on a wall | FREE + min(wall gap, 1 m) standing free
 *   seatDist  distance of the lamp edge to the nearest seat beyond SEAT_NEAR (1 point per m, capped at SEAT_CAP)
 *   tvUnit    lamp edge within TV_NEAR of a TV unit (behind or beside the screen)
 * `corner` outweighs `seatDist` (FREE > SEAT_CAP) so a lamp is never traded out of a corner for closeness alone.
 */
export const CORNER_GAP = 0.25;
export const CORNER_WALL_ONLY = 1.5;
export const CORNER_FREE = 3;
export const SEAT_NEAR = 1.5;
export const SEAT_CAP = 2;
export const TV_NEAR = 0.6;
export const TV_COST = 2;
/** The input pose wins unless the cheapest admissible candidate beats it by more than this many points. */
export const INPUT_MARGIN = 0.5;
/** Window/door front strip kept free of a lamp: opening width + FRONT_SIDE each side, FRONT_DEPTH deep. */
export const FRONT_DEPTH = 0.5;
export const FRONT_SIDE = 0.1;
const WALL_TOUCH = 0.03;

const SEAT_SLUGS: ReadonlySet<string> = POPULATION_SETS.livingSeat4; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)
// B2 kept (not a registry population): exported single slugs; no population for floor lamps, and lightingClass 'spot' also holds ray-spot.
export const FLOOR_LAMP_SLUG = 'lambader';
export const SPOT_SLUG = 'spot';

export interface LampTerms { corner: number; seatDist: number; tvUnit: number }
export interface LampCost { total: number; terms: LampTerms; wallGaps: [number, number]; seatDistM: number | null }
export interface PoseTrace { x: number; z: number; admissible: boolean; reason?: string; cost?: LampCost }
export interface LampDecision {
  itemId: string;
  choice: 'INPUT' | 'PROPOSED' | 'CORNER' | 'SEAT_END';
  moved: boolean;
  margin: number;
  input?: PoseTrace;
  proposed: PoseTrace;
  chosen: PoseTrace;
  nearestCornerM: number | null;
}
export interface AccentTrace { lamps: LampDecision[]; spots: { restored: string[]; kept: string[] } }

export interface AccentArgs {
  room: RoomDocument;
  /** The solved scene. */
  scene: SceneDocument;
  /** The scene the request started from: moved items have their input pose here. Absent for a from-scratch design. */
  input?: SceneDocument | null;
  products: ReadonlyMap<string, ProductDims>;
  fixtures?: ReadonlyMap<string, FixtureDims>;
  /** Items the solver placed in this run (candidates for the rules). */
  placedIds: ReadonlySet<string>;
  /** Ids the solver was asked to MOVE (they have an input pose); others are new. */
  movedIds: ReadonlySet<string>;
  /** Committed group members: never touched. */
  groupIds?: ReadonlySet<string>;
  /** Issue keys of the solved scene (`code|ids`): the baseline a candidate must not add to. */
  baselineIssues?: ReadonlySet<string>;
}

const key = (i: { code: string; itemIds: readonly string[]; details?: Record<string, unknown> }) =>
  JSON.stringify([i.code, [...i.itemIds].sort(), i.details?.kind]);
const UNSAFE = new Set(['DOOR_SWING', 'DOOR_CLEARANCE', 'ITEM_OVERLAP', 'CAPTURED_OVERLAP', 'WALKWAY_CLEARANCE', 'WALL_TOO_SHORT']);

const round = (v: number) => Math.round(v * 1000) / 1000;
const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Samples of a convex polygon boundary (corners and edge midpoints): enough to measure small gaps. */
function samples(poly: readonly Vec2[]): Vec2[] {
  return poly.flatMap((p, i) => {
    const q = poly[(i + 1) % poly.length]!;
    return [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as Vec2];
  });
}
/** Distance between two convex footprints (0 when they overlap). */
function polyDistance(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (convexPolygonsOverlap(a, b)) return 0;
  let best = Infinity;
  for (const p of a) for (let i = 0; i < b.length; i++) best = Math.min(best, distancePointToSegment(p, b[i]!, b[(i + 1) % b.length]!));
  for (const p of b) for (let i = 0; i < a.length; i++) best = Math.min(best, distancePointToSegment(p, a[i]!, a[(i + 1) % a.length]!));
  return best;
}

export function lampCost(room: RoomDocument, corners: readonly Vec2[], seats: readonly (readonly Vec2[])[], tvUnits: readonly (readonly Vec2[])[]): LampCost {
  const pts = samples(corners);
  const gaps = wallsOf(room.floorPolygon)
    .map((w) => ({ w, gap: Math.min(...pts.map((p) => distancePointToSegment(p, w.start, w.end))) }))
    .sort((a, b) => a.gap - b.gap);
  const first = gaps[0]!;
  // The second wall must not be parallel to the first (two walls of one straight run are not a corner).
  const second = gaps.find((g) => Math.abs(g.w.dir[0] * first.w.dir[0] + g.w.dir[1] * first.w.dir[1]) < 0.9) ?? gaps[1] ?? first;
  const g1 = first.gap, g2 = second.gap;
  const corner = g1 <= CORNER_GAP && g2 <= CORNER_GAP ? 0 : g1 <= CORNER_GAP ? CORNER_WALL_ONLY : CORNER_FREE + Math.min(g1, 1);
  const seatDistM = seats.length ? Math.min(...seats.map((s) => polyDistance(corners, s))) : null;
  const seatDist = seatDistM === null ? 0 : Math.min(SEAT_CAP, Math.max(0, seatDistM - SEAT_NEAR));
  const tvDist = tvUnits.length ? Math.min(...tvUnits.map((t) => polyDistance(corners, t))) : Infinity;
  const tvUnit = tvDist < TV_NEAR ? TV_COST : 0;
  const total = round(corner + seatDist + tvUnit);
  return { total, terms: { corner: round(corner), seatDist: round(seatDist), tvUnit }, wallGaps: [round(g1), round(g2)], seatDistM: seatDistM === null ? null : round(seatDistM) };
}

/** Footprint strip in front of a window or door (inward from its wall): a lamp never stands in front of an opening. */
function openingFronts(room: RoomDocument): Vec2[][] {
  const walls = wallsOf(room.floorPolygon);
  return room.openings.flatMap((o) => {
    const w = walls[o.wallIndex];
    if (!w) return [];
    const a = o.offset - FRONT_SIDE, b = o.offset + o.width + FRONT_SIDE;
    const p = (along: number, out: number): Vec2 => [w.start[0] + w.dir[0] * along + w.inwardNormal[0] * out, w.start[1] + w.dir[1] * along + w.inwardNormal[1] * out];
    return [[p(a, 0), p(b, 0), p(b, FRONT_DEPTH), p(a, FRONT_DEPTH)]];
  });
}

/** The pure step: returns the (possibly) updated scene, the changed ids and a per-term trace. Never throws on a malformed lamp. */
export function placeAccents(args: AccentArgs): { scene: SceneDocument; changed: string[]; trace: AccentTrace; litFixtureItemIds?: string[]; unlitFixtureItemIds?: string[] } {
  const { room, products } = args;
  const polygon = room.floorPolygon;
  const trace: AccentTrace = { lamps: [], spots: { restored: [], kept: [] } };
  const slugOf = (item: PlacedItem) => products.get(item.productId)?.categorySlug ?? '';
  let scene = args.scene;
  const group = args.groupIds ?? new Set<string>();
  const inputItem = (id: string) => (args.input && args.movedIds.has(id) ? args.input.items.find((i) => i.id === id) : undefined);
  const baseline = args.baselineIssues ?? new Set(validateScene(room, scene, products, { previousAnchors: previousAnchorsOf(args.input ?? scene), walkwayWidth: 0.6, skipWalkway: true }).issues.map(key));
  const fronts = openingFronts(room);
  const cornersOf = (item: PlacedItem) => footprintCorners(footprintOf(item, products.get(item.productId)!, polygon));
  const withItem = (sc: SceneDocument, next: PlacedItem): SceneDocument => ({ ...sc, items: sc.items.map((i) => (i.id === next.id ? next : i)) });

  /** Real validator (no new unsafe issue against the solved scene), reachability, non-floor volume overlap. */
  const admissible = (trial: SceneDocument, item: PlacedItem): { ok: boolean; reason?: string } => {
    const v = validateScene(room, trial, products, { previousAnchors: previousAnchorsOf(args.input ?? args.scene), walkwayWidth: 0.6, skipWalkway: true });
    if (!v.ok) return { ok: false, reason: v.issues.find((i) => i.severity === 'BLOCK')?.code ?? 'INVALID' };
    const added = v.issues.find((i) => UNSAFE.has(i.code) && !baseline.has(key(i)));
    if (added) return { ok: false, reason: added.code };
    const dims = products.get(item.productId)!;
    const mine = footprintCorners(footprintOf(item, dims, polygon));
    for (const other of trial.items) {
      if (other.id === item.id) continue;
      const od = products.get(other.productId);
      if (!od || productKind(od, other.anchor) === 'rug' || productKind(dims, item.anchor) === 'rug') continue;
      if (item.anchor === 'FLOOR' && other.anchor === 'FLOOR') continue;
      if (other.parentItemId === item.id || item.parentItemId === other.id) continue;
      if (Math.min(item.position.y + dims.height, other.position.y + od.height) - Math.max(item.position.y, other.position.y) <= 1e-6) continue;
      if (convexPolygonsOverlap(mine, footprintCorners(footprintOf(other, od, polygon)))) return { ok: false, reason: 'VOLUME_OVERLAP' };
    }
    if (layoutUnreachableOpenings({ room, products }, trial).length) return { ok: false, reason: 'UNREACHABLE' };
    if (item.anchor === 'FLOOR' && fronts.some((f) => convexPolygonsOverlap(mine, f))) return { ok: false, reason: 'OPENING_FRONT' };
    return { ok: true };
  };

  const seatsOf = (sc: SceneDocument) => sc.items.filter((i) => i.anchor === 'FLOOR' && SEAT_SLUGS.has(slugOf(i)));
  const tvOf = (sc: SceneDocument) => sc.items.filter((i) => i.anchor === 'FLOOR' && slugOf(i) === 'tv-unitesi');
  const changed: string[] = [];

  // ── (a)+(b) floor lamps ──────────────────────────────────────────────────────────────────────────────────────
  const lamps = scene.items.filter((i) => i.anchor === 'FLOOR' && slugOf(i) === FLOOR_LAMP_SLUG && args.placedIds.has(i.id) && !group.has(i.id));
  for (const lamp of lamps) {
    const seatItems = seatsOf(scene);
    // Without a placed seat there is no group to stand beside: the solver's pose stands.
    if (!seatItems.length) continue;
    const dims = products.get(lamp.productId)!;
    const seats = seatItems.map(cornersOf), tvs = tvOf(scene).map(cornersOf);
    const at = (x: number, z: number, from: PlacedItem): PlacedItem => ({ ...from, position: { ...from.position, x: round(x), z: round(z) } });
    const costOf = (item: PlacedItem) => lampCost(room, cornersOf(item), seats, tvs);
    type Cand = { item: PlacedItem; choice: LampDecision['choice']; order: number };
    const cands: Cand[] = [];
    const orig = inputItem(lamp.id);
    if (orig) cands.push({ item: { ...lamp, position: { ...orig.position }, rotationY: orig.rotationY }, choice: 'INPUT', order: 0 });
    cands.push({ item: lamp, choice: 'PROPOSED', order: 1 });
    // Convex corners: the footprint edge CORNER_TOUCH off both walls (linear system on the two inward normals).
    const walls = wallsOf(polygon);
    const half = (n: Vec2) => {
      const c = Math.cos(lamp.rotationY), s = Math.sin(lamp.rotationY);
      // local x axis = (c, -s), local z axis = (s, c) (see footprintCorners)
      return (dims.width / 2) * Math.abs(n[0] * c - n[1] * s) + (dims.depth / 2) * Math.abs(n[0] * s + n[1] * c);
    };
    let order = 2;
    for (let i = 0; i < walls.length; i++) {
      const w1 = walls[(i + walls.length - 1) % walls.length]!, w2 = walls[i]!;
      const cross = w1.dir[0] * w2.dir[1] - w1.dir[1] * w2.dir[0];
      if (cross <= 0.2) continue; // convex vertex of a CCW polygon turns left
      const [n1, n2] = [w1.inwardNormal, w2.inwardNormal];
      const r1 = half(n1) + WALL_TOUCH, r2 = half(n2) + WALL_TOUCH;
      const v = w2.start;
      // (c - v).n1 = r1 ; (c - v).n2 = r2
      const det = n1[0] * n2[1] - n1[1] * n2[0];
      if (Math.abs(det) < 1e-6) continue;
      const cx = v[0] + (r1 * n2[1] - r2 * n1[1]) / det, cz = v[1] + (n1[0] * r2 - n2[0] * r1) / det;
      cands.push({ item: at(cx, cz, lamp), choice: 'CORNER', order: order++ });
    }
    // Beside a seat end: 10 and 30 cm off the seat edge (rulebook), on the seat's lateral axis, then pushed against the nearest wall.
    for (const seat of seatItems) {
      const sd = products.get(seat.productId)!;
      const c = Math.cos(seat.rotationY), s = Math.sin(seat.rotationY);
      const lateral: Vec2 = [c, -s];
      for (const sign of [-1, 1]) for (const gap of [0.1, 0.3]) {
        const reach = sd.width / 2 + gap + (dims.width / 2);
        const px = seat.position.x + sign * lateral[0] * reach, pz = seat.position.z + sign * lateral[1] * reach;
        cands.push({ item: at(px, pz, lamp), choice: 'SEAT_END', order: order++ });
        for (const w of walls) {
          const off = (px - w.start[0]) * w.inwardNormal[0] + (pz - w.start[1]) * w.inwardNormal[1];
          const target = half(w.inwardNormal) + WALL_TOUCH;
          if (off < 0 || off - target > 1.0) continue;
          cands.push({ item: at(px - w.inwardNormal[0] * (off - target), pz - w.inwardNormal[1] * (off - target), lamp), choice: 'SEAT_END', order: order++ });
        }
      }
    }
    const scored = cands.map((cand) => {
      const test = admissible(withItem(scene, cand.item), cand.item);
      return { ...cand, ok: test.ok, reason: test.reason, cost: costOf(cand.item) };
    });
    const trace1 = (c: (typeof scored)[number]): PoseTrace => ({ x: c.item.position.x, z: c.item.position.z, admissible: c.ok, ...(c.reason ? { reason: c.reason } : {}), cost: c.cost });
    const proposed = scored.find((c) => c.choice === 'PROPOSED')!;
    const input = scored.find((c) => c.choice === 'INPUT');
    const valid = scored.filter((c) => c.ok);
    // The solver's own pose is admissible by construction; if it is somehow not, it is still the fallback.
    const best = valid.length ? valid.reduce((a, b) => (b.cost.total < a.cost.total - 1e-9 ? b : a)) : proposed;
    // Tie order: input, proposed, then generation order (reduce keeps the earlier one on a tie).
    let chosen = best;
    if (input?.ok && input.cost.total <= best.cost.total + INPUT_MARGIN + 1e-9) chosen = input;
    else if (proposed.ok && proposed.cost.total <= best.cost.total + 1e-9) chosen = proposed;
    const nearest = (item: PlacedItem) => {
      const verts = polygon.filter((_, i) => {
        const w1 = walls[(i + walls.length - 1) % walls.length]!, w2 = walls[i]!;
        return w1.dir[0] * w2.dir[1] - w1.dir[1] * w2.dir[0] > 0.2;
      });
      return verts.length ? round(Math.min(...verts.map((v) => dist(v, [item.position.x, item.position.z])))) : null;
    };
    trace.lamps.push({
      itemId: lamp.id, choice: chosen.choice, moved: args.movedIds.has(lamp.id), margin: INPUT_MARGIN,
      ...(input ? { input: trace1(input) } : {}), proposed: trace1(proposed), chosen: trace1(chosen), nearestCornerM: nearest(chosen.item),
    });
    if (chosen.item !== lamp && (chosen.item.position.x !== lamp.position.x || chosen.item.position.z !== lamp.position.z || chosen.item.rotationY !== lamp.rotationY)) {
      scene = withItem(scene, chosen.item);
      changed.push(lamp.id);
    }
  }

  // ── (b) ceiling spots: back to the input pose when it is admissible ───────────────────────────────────────────
  const spots = scene.items.filter((i) => i.anchor === 'CEILING' && slugOf(i) === SPOT_SLUG && args.placedIds.has(i.id) && !group.has(i.id) && inputItem(i.id));
  const poseOf = (spot: PlacedItem): PlacedItem => {
    const o = inputItem(spot.id)!;
    return { ...spot, position: { ...o.position }, rotationY: o.rotationY };
  };
  const differs = (spot: PlacedItem) => { const o = inputItem(spot.id)!; return o.position.x !== spot.position.x || o.position.y !== spot.position.y || o.position.z !== spot.position.z || o.rotationY !== spot.rotationY; };
  const pending = spots.filter(differs);
  if (pending.length) {
    // All at once first (the common case: the input arrangement was valid); otherwise one by one in id order.
    const all = pending.reduce((sc, s) => withItem(sc, poseOf(s)), scene);
    if (pending.every((s) => admissible(all, poseOf(s)).ok)) {
      scene = all;
      for (const s of pending) { trace.spots.restored.push(s.id); changed.push(s.id); }
    } else {
      for (const s of [...pending].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        const next = poseOf(s), trial = withItem(scene, next);
        if (admissible(trial, next).ok) { scene = trial; trace.spots.restored.push(s.id); changed.push(s.id); }
        else trace.spots.kept.push(s.id);
      }
    }
  }
  const lit = args.fixtures && changed.length
    ? (() => {
        const lights = resolveFixtureLights({ room, scene, fixtures: args.fixtures, budget: lightBudget('touch') }).map((l) => l.itemId);
        return { litFixtureItemIds: lights, unlitFixtureItemIds: scene.items.filter((i) => { const f = args.fixtures!.get(i.productId); return f && f.fixtureType !== 'NONE' && !lights.includes(i.id); }).map((i) => i.id) };
      })()
    : {};
  return { scene, changed, trace, ...lit };
}
