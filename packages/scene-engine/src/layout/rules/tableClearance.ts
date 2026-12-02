import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../../capturedEdits';
import { convexPolygonsOverlap, distancePointToSegment, footprintCorners, footprintInsidePolygon, placedItemRotationY, polygonDistance } from '../../geometry';
import { itemDims } from '../../itemDims';
import { pointInPolygon } from '../../polygon';
import { structureCorners } from '../../structures';
import { isCapturedFloorObstacle } from '../../validation';
import { DESIGN_STANDARDS as DS } from '../designStandards';
import type { RuleContext, RuleSpec } from './types';

/*
 * AI-31 C4 (spec docs/tasks/ai/AI-31-C4-C5-spec.md): `dining.tableClearance`. One pure function, `sideClearance`, is shared by the dining
 * generator (only with `designRules.tableClearance`, empty sides) and by this report rule (all four sides of the committed table, chaired
 * sides measured from the chair backs). A side is `open` with a 0.6 m lane outside it, `flush` when it stands against a wall or furniture
 * along most of its edge (a table pushed against a wall is a design, rulebook DR-B/DR-C), else `pinched`: a gap too narrow to walk through.
 */

/** Lane (m) a person needs to walk round the table. */
export const TABLE_LANE_M = DS.dining.laneM;
/** The lane probe grows in steps of this many metres. */
const LANE_STEP_M = 0.05;
/** A point of the side's edge is "in contact" with a wall or a solid within this distance (m). */
export const CONTACT_TOL_M = 0.05;
/** From this share of the edge in contact a short lane is flush rather than pinched. */
export const FLUSH_CONTACT = 0.95;
/** Samples along the side's edge for the contact share. */
const CONTACT_SAMPLES = 20;
/** The probe strip is inset by this much (m), so a strip that only touches a wall or a neighbour is not blocked by float noise. */
const EPS = 1e-6;
/** Cost of a pinched side: 2 points (the jump is deliberate; raised from 1 after the owner rated a pinched table worse than a 0.7 m walkway, 2026-11-25) plus 2 points per metre the lane falls short of 0.6 m. */
export const PINCH_BASE_COST = 2;
export const PINCH_COST_PER_M = 2;
/** A flush EMPTY end (short side) against a wall: allowed but not free, so a table with both ends open wins where the room has one
 *  (owner rating h31-2, 2026-11-25: an end flush on the inner wall was "worse"). A long side flush along a wall stays free (DR-B/DR-C). */
export const FLUSH_END_COST = 1;
/** Whether a side is a short END of the table: the sides across its longer axis; a square table has none (rotation-independent). */
export const isTableEnd = (side: string, halfW: number, halfD: number): boolean =>
  halfW > halfD + 1e-6 ? side === 'EA' || side === 'EB' : halfD > halfW + 1e-6 ? side === 'A' || side === 'B' : false;
export const pinchCost = (laneM: number): number => PINCH_BASE_COST + Math.max(0, TABLE_LANE_M - laneM) * PINCH_COST_PER_M;

export type TableSide = 'A' | 'B' | 'EA' | 'EB';
export const TABLE_SIDES: readonly TableSide[] = ['A', 'B', 'EA', 'EB'];
export interface TableFrame {
  centre: Vec2;
  theta: number;
  /** Half extent along the table's local u axis (width / 2). */
  halfW: number;
  /** Half extent along the local v axis (depth / 2). */
  halfD: number;
  /** A round or oval table (its footprint is the bounding rectangle): `flush` never applies, a side is `open` or `pinched`. */
  round?: boolean;
}
export interface SideClearance {
  side: TableSide;
  /** Clear depth outward from the side's outer line, 0 .. 0.6 m, in 0.05 m steps. */
  laneM: number;
  /** Share (0..1) of the side's edge within 0.05 m of a wall or a stationary solid. */
  contact: number;
  cls: 'open' | 'flush' | 'pinched';
}

// The same table frame as the dining generator (`toWorld`/`toLocal`): u along the table width, v along its depth.
const toWorld = (c: Vec2, theta: number, u: number, v: number): Vec2 => [c[0] + u * Math.cos(theta) + v * Math.sin(theta), c[1] - u * Math.sin(theta) + v * Math.cos(theta)];
export const toTableLocal = (c: Vec2, theta: number, x: number, z: number): Vec2 => [(x - c[0]) * Math.cos(theta) - (z - c[1]) * Math.sin(theta), (x - c[0]) * Math.sin(theta) + (z - c[1]) * Math.cos(theta)];

function pointToPolygonDistance(p: Vec2, shape: readonly Vec2[]): number {
  if (pointInPolygon(p, shape)) return 0;
  let best = Infinity;
  for (let i = 0; i < shape.length; i++) best = Math.min(best, distancePointToSegment(p, shape[i]!, shape[(i + 1) % shape.length]!));
  return best;
}

/**
 * The lane and contact of each side of a table. `solids` are the stationary footprints (furniture, captured obstacles, structures; never the
 * table's own chairs or rug). `sideOuter[i]` (order A, B, EA, EB) is the distance from the table centre to the side's outer line; the default
 * is the table edge, a chaired side passes the chair backs. `only` limits the work to some sides (the generator asks for the empty ones).
 */
export function sideClearance(
  table: TableFrame, polygon: readonly Vec2[], solids: readonly (readonly Vec2[])[], sideOuter?: readonly number[], only: readonly TableSide[] = TABLE_SIDES,
): SideClearance[] {
  const { centre: c, theta, halfW: a, halfD: b } = table;
  const out: SideClearance[] = [];
  TABLE_SIDES.forEach((side, index) => {
    if (!only.includes(side)) return;
    const horizontal = side === 'A' || side === 'B', sign = side === 'A' || side === 'EA' ? -1 : 1;
    const half = horizontal ? b : a, span = horizontal ? a : b;
    const outer = Math.max(half, sideOuter?.[index] ?? half);
    // Local (along, normal) -> world, the side's probe frame.
    const world = (along: number, normal: number): Vec2 => (horizontal ? toWorld(c, theta, along, sign * normal) : toWorld(c, theta, sign * normal, along));
    const clear = (depth: number): boolean => {
      const strip = [[-span + EPS, outer + EPS], [span - EPS, outer + EPS], [span - EPS, outer + depth - EPS], [-span + EPS, outer + depth - EPS]].map(([p, q]) => world(p!, q!));
      return footprintInsidePolygon(strip, polygon) && !solids.some((s) => convexPolygonsOverlap(strip, s));
    };
    let lane: number;
    if (clear(TABLE_LANE_M)) lane = TABLE_LANE_M;
    else {
      lane = 0;
      for (let k = 1; k * LANE_STEP_M < TABLE_LANE_M - 1e-9 && clear(k * LANE_STEP_M); k++) lane = Math.round(k * LANE_STEP_M * 1000) / 1000;
    }
    if (lane >= TABLE_LANE_M - 1e-6) { out.push({ side, laneM: TABLE_LANE_M, contact: 0, cls: 'open' }); return; }
    let touching = 0;
    for (let i = 0; i < CONTACT_SAMPLES; i++) {
      const p = world(-span + ((i + 0.5) / CONTACT_SAMPLES) * 2 * span, outer);
      let near = solids.some((s) => pointToPolygonDistance(p, s) <= CONTACT_TOL_M);
      for (let j = 0; !near && j < polygon.length; j++) near = distancePointToSegment(p, polygon[j]!, polygon[(j + 1) % polygon.length]!) <= CONTACT_TOL_M;
      if (near) touching++;
    }
    const contact = touching / CONTACT_SAMPLES;
    out.push({ side, laneM: lane, contact, cls: !table.round && contact >= FLUSH_CONTACT - 1e-9 ? 'flush' : 'pinched' });
  });
  return out;
}

// ---- the report rule (final layout) --------------------------------------------------------------------------------------------------

const TABLE_SLUG = 'yemek-masasi', CHAIR_SLUG = 'sandalye', RUG_SLUG = 'hali';
/** A chair belongs to the table when its footprint is within this distance (m); the same radius the generator uses for the serving bound. */
const CHAIR_NEAR_M = DS.dining.chairFrontOffsetM.floorMax;

export interface TableClearanceMetrics extends Record<string, number> {
  /** Sides (of four) whose lane is shorter than 0.6 m and that are not flush. */
  pinchedSides: number;
  /** Shortest lane of the sides that are not flush against a wall/solid (0.6 when all are open or flush), m. */
  minLaneM: number;
  /** Sum over pinched sides of (0.6 - lane), m; the cost's slope term. */
  laneDeficitM: number;
  /** The pinched side with the shortest lane: its lane (m) and whether it is a short end of the table (1) or a long side (0); both 0 when nothing is pinched. */
  worstLaneM: number;
  worstIsEnd: 0 | 1;
  /** Empty short ends flush against a wall or solid (each costs FLUSH_END_COST). */
  flushEnds: number;
}

interface Sized { item: PlacedItem; width: number; depth: number; slug: string }

export function measureTableClearance(ctx: RuleContext): TableClearanceMetrics | null {
  const poly = ctx.input.room.floorPolygon;
  const all = ctx.caches.get('tableClearance.sized', () => ctx.items.flatMap((item): Sized[] => {
    const d = itemDims(item, ctx.input.products);
    return d ? [{ item, width: d.width, depth: d.depth, slug: d.categorySlug ?? '' }] : [];
  }));
  const cornersOf = (s: Sized) => footprintCorners({ cx: s.item.position.x, cz: s.item.position.z, width: s.width, depth: s.depth, rotationY: placedItemRotationY(s.item, poly) });
  // Several tables: the lowest id wins, so the result never depends on item order.
  const table = all.filter((s) => s.slug === TABLE_SLUG).sort((x, y) => (x.item.id < y.item.id ? -1 : x.item.id > y.item.id ? 1 : 0))[0];
  if (!table) return null;
  const tableShape = cornersOf(table);
  const frame: TableFrame = { centre: [table.item.position.x, table.item.position.z], theta: placedItemRotationY(table.item, poly), halfW: table.width / 2, halfD: table.depth / 2 };
  const chairs = all.filter((s) => s.slug === CHAIR_SLUG).map((s) => ({ s, shape: cornersOf(s) })).filter((x) => polygonDistance(x.shape, tableShape) <= CHAIR_NEAR_M);
  // The outer line of a chaired side: the farthest chair corner along the side's outward normal (the chair back).
  const outer = [frame.halfD, frame.halfD, frame.halfW, frame.halfW];
  for (const { s, shape } of chairs) {
    const [u, v] = toTableLocal(frame.centre, frame.theta, s.item.position.x, s.item.position.z);
    const index = Math.abs(v) / frame.halfD >= Math.abs(u) / frame.halfW ? (v < 0 ? 0 : 1) : (u < 0 ? 2 : 3);
    for (const corner of shape) {
      const [cu, cv] = toTableLocal(frame.centre, frame.theta, corner[0], corner[1]);
      outer[index] = Math.max(outer[index]!, index === 0 ? -cv : index === 1 ? cv : index === 2 ? -cu : cu);
    }
  }
  const own = new Set([table, ...chairs.map((x) => x.s)]);
  const solids: Vec2[][] = [
    ...all.filter((s) => !own.has(s) && s.item.anchor === 'FLOOR' && s.slug !== RUG_SLUG).map(cornersOf),
    ...effectiveCapturedObjects(ctx.input.room, ctx.input.scene).filter(isCapturedFloorObstacle)
      .map((o) => footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY })),
    ...(ctx.input.room.structures ?? []).map(structureCorners),
  ];
  // A chaired side is never "flush": chair backs against a wall leave no pull-out room (the generator rejects that as PULLOUT_BLOCKED).
  const half = [frame.halfD, frame.halfD, frame.halfW, frame.halfW];
  const sides = sideClearance(frame, poly, solids, outer)
    .map((x, i) => (x.cls === 'flush' && outer[i]! > half[i]! + 1e-6 ? { ...x, cls: 'pinched' as const } : x));
  const pinched = sides.filter((x) => x.cls === 'pinched').sort((x, y) => x.laneM - y.laneM);
  return {
    pinchedSides: pinched.length,
    minLaneM: Math.min(TABLE_LANE_M, ...sides.filter((x) => x.cls !== 'flush').map((x) => x.laneM)),
    laneDeficitM: Math.round(pinched.reduce((sum, x) => sum + (TABLE_LANE_M - x.laneM), 0) * 1000) / 1000,
    worstLaneM: pinched[0]?.laneM ?? 0,
    worstIsEnd: pinched[0] && (pinched[0].side === 'EA' || pinched[0].side === 'EB') ? 1 : 0,
    flushEnds: sides.filter((x) => x.cls === 'flush' && isTableEnd(x.side, frame.halfW, frame.halfD)).length,
  };
}

const cm = (m: number) => Math.round(m * 100);

export const tableClearanceRule: RuleSpec<TableClearanceMetrics> = {
  id: 'dining.tableClearance',
  rooms: ['ANY'],
  needs: ['diningTable'],
  measure: measureTableClearance,
  cost: (m) => m.pinchedSides * PINCH_BASE_COST + m.laneDeficitM * PINCH_COST_PER_M + m.flushEnds * FLUSH_END_COST,
  weight: 1,
  defaultMode: 'active',
  source: 'AI-31 C4 (dining table clear of walls: 60 cm lane round it; owner rating h31-2, rulebook circulation)',
  explain: (m, locale) => {
    if (m.pinchedSides === 0 && m.flushEnds > 0) return locale === 'tr'
      ? 'Masanın ucu duvara dayalı; orada 60 cm boşluk bırakılırsa etrafından dolaşılabilir.'
      : "The table's end stands against the wall; 60 cm free there would let people walk round it.";
    if (m.pinchedSides === 0) return locale === 'tr' ? 'Masanın etrafından geçmek için yeterli boşluk var.' : 'There is enough room to walk round the table.';
    const lane = cm(m.worstLaneM);
    if (locale === 'tr') return `Masanın ${m.worstIsEnd ? 'uç' : 'yan'} tarafında duvara ${lane} cm kalıyor; etrafından geçmek için 60 cm gerekir.`;
    return `The table's ${m.worstIsEnd ? 'end' : 'side'} leaves ${lane} cm to the wall; 60 cm is needed to walk round it.`;
  },
};
