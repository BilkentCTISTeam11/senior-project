import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../../capturedEdits';
import { distancePointToSegment, footprintCorners, polygonDistance } from '../../geometry';
import { itemDims } from '../../itemDims';
import { structureCorners } from '../../structures';
import { footprintOf, isCapturedFloorObstacle, productKind } from '../../validation';
import { createWalkwayGrid, type WalkwayFlood, type WalkwayGrid } from '../../walkway';
import { foreignZones } from './zones';
import { servingSourcesOf } from './servingSources';
import { DESIGN_STANDARDS as DS } from '../designStandards';
import type { RuleContext, RuleSpec } from './types';

/*
 * AI-31 T3a (spec section 5): `dining.servingPath`, report only. How far is the dining table from where food comes from (a kitchen
 * run in the room, or the kitchen door), how wide is the best route, and how many other functional zones (sofa front, TV viewing
 * zone, coffee table, desk chair, bed sides) must a server cross. Pure geometry on the layout being scored; every grid, mask and
 * flood is memoised in `ctx.caches`, so one evaluation builds each once.
 */

const TABLE_SLUG = 'yemek-masasi', CHAIR_SLUG = 'sandalye';
/** The four walkway widths of the dining generator (diningArchetypes.ts), widest first. */
const WIDTHS = DS.circulation.walkwayLadderM;
const DISTANCE_WIDTH = 0.6;
/** A service point is a walkable cell at most this far beyond the clearance disc of the walker (0.6 m grid: 0.3 + 0.15 = 0.45 m from the table edge). */
const SERVICE_BAND_M = 0.15;
/** A chair this close (m) to the table edge belongs to the table. */
const CHAIR_OF_TABLE_M = DS.dining.chairFrontOffsetM.floorMax;
/** A free stretch of a table side shorter than this is no place to put a dish down (a side without any chair always counts). */
const MIN_GAP_M = 0.6;
const SAMPLE_STEP_M = 0.15;
/** Subset enumeration over zones is exponential: only the largest few can matter on a dining-room raster. */
const MAX_ZONES = 8;
export const SERVING_DISTANCE_FREE_M = 1.5, SERVING_DISTANCE_CAP = 6, SERVING_CROSSING_COST = 1.5, SERVING_NO_ROUTE_COST = 9;

export type ServingMetrics = {
  /** Walking distance from the nearest source to the nearest service point on the 0.6 m grid; -1 when no route. */
  servingDistanceM: number;
  /** Widest of 0.9 / 0.8 / 0.7 / 0.6 on which a service point is reached; 0 when no route. */
  servingWidthM: number;
  /** Fewest foreign zones a route must cross (the TV viewing zone counts 2). */
  servingCrossings: number;
  sourceCount: number;
  /** 1 when a service point is reachable, else 0. */
  servingReachable: number;
  /** 1 when no side of the table qualified and the points behind the chairs and at the corners were used instead. */
  servingPointsFallback: number;
};

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function tableOf(ctx: RuleContext): PlacedItem | undefined {
  return ctx.caches.get('serving.table', () => [...ctx.items]
    .filter((i) => i.anchor === 'FLOOR' && itemDims(i, ctx.input.products)?.categorySlug === TABLE_SLUG)
    .sort((a, b) => lexical(a.id, b.id))[0]);
}

/** Footprints of everything solid on the floor in this layout (rugs excluded), plus captured floor objects and structures. */
function obstaclesOf(ctx: RuleContext): Vec2[][] {
  return ctx.caches.get('serving.obstacles', () => {
    const { input, items } = ctx, polygon = input.room.floorPolygon, out: Vec2[][] = [];
    for (const item of items) {
      const dims = itemDims(item, input.products);
      if (!dims || item.anchor !== 'FLOOR' || productKind(dims, item.anchor) === 'rug') continue;
      out.push(footprintCorners(footprintOf(item, dims, polygon)));
    }
    const scene = { ...input.scene, items: [...items] };
    for (const c of effectiveCapturedObjects(input.room, scene)) {
      if (isCapturedFloorObstacle(c)) out.push(footprintCorners({ cx: c.position.x, cz: c.position.z, width: c.width, depth: c.depth, rotationY: c.rotationY }));
    }
    for (const s of input.room.structures ?? []) out.push(structureCorners(s));
    return out;
  });
}

const gridOf = (ctx: RuleContext, width: number): WalkwayGrid =>
  ctx.caches.get(`serving.grid.${width}`, () => createWalkwayGrid(ctx.input.room.floorPolygon, ctx.input.room.openings, width));

/** Walkable mask of one width with the layout's solid items blocked. Callers copy it before editing. */
function maskOf(ctx: RuleContext, width: number): Uint8Array {
  return ctx.caches.get(`serving.mask.${width}`, () => {
    const grid = gridOf(ctx, width), mask = grid.freeMask();
    for (const corners of obstaclesOf(ctx)) for (const k of grid.obstacleCells(corners)) mask[k] = 0;
    return mask;
  });
}

const floodOf = (ctx: RuleContext, width: number, source: number): WalkwayFlood =>
  ctx.caches.get(`serving.flood.${width}.${source}`, () => gridOf(ctx, width).flood(maskOf(ctx, width), servingSourcesOf(ctx)[source]!.point));

/**
 * Points along the table edge where a dish can be put down: every stretch of a side that no chair covers, when it is a whole chairless
 * side or at least 0.6 m long. Chairs are the dining chairs within 0.3 m of the table; a chair belongs to the side it stands on.
 */
export function servicePointsOf(ctx: RuleContext, table: PlacedItem): Vec2[] {
  return ctx.caches.get(`serving.service.${table.id}`, () => {
    const { input, items } = ctx, polygon = input.room.floorPolygon;
    const td = itemDims(table, input.products)!, theta = table.rotationY;
    const a = td.width / 2, b = td.depth / 2, c: Vec2 = [table.position.x, table.position.z];
    const toLocal = (p: Vec2): Vec2 => [(p[0] - c[0]) * Math.cos(theta) - (p[1] - c[1]) * Math.sin(theta), (p[0] - c[0]) * Math.sin(theta) + (p[1] - c[1]) * Math.cos(theta)];
    const toWorld = (u: number, v: number): Vec2 => [c[0] + u * Math.cos(theta) + v * Math.sin(theta), c[1] - u * Math.sin(theta) + v * Math.cos(theta)];
    const tableShape = footprintCorners(footprintOf(table, td, polygon));
    const sides: Record<'A' | 'B' | 'EA' | 'EB', [number, number][]> = { A: [], B: [], EA: [], EB: [] };
    for (const item of items) {
      const dims = itemDims(item, input.products);
      if (!dims || item.anchor !== 'FLOOR' || dims.categorySlug !== CHAIR_SLUG) continue;
      const shape = footprintCorners(footprintOf(item, dims, polygon));
      if (polygonDistance(shape, tableShape) > CHAIR_OF_TABLE_M) continue;
      const [u, v] = toLocal([item.position.x, item.position.z]);
      const key = Math.abs(v) / b >= Math.abs(u) / a ? (v < 0 ? 'A' : 'B') : (u < 0 ? 'EA' : 'EB');
      const along = shape.map((p) => toLocal(p)[key === 'A' || key === 'B' ? 0 : 1]);
      sides[key].push([Math.min(...along), Math.max(...along)]);
    }
    const points: Vec2[] = [];
    for (const key of ['A', 'B', 'EA', 'EB'] as const) {
      const horizontal = key === 'A' || key === 'B', sign = key === 'A' || key === 'EA' ? -1 : 1;
      const half = horizontal ? a : b, edge = (horizontal ? b : a) * sign;
      const taken = [...sides[key]].sort((x, y) => x[0] - y[0]);
      const free: [number, number][] = [];
      let at = -half;
      for (const [lo, hi] of taken) { if (lo > at) free.push([at, Math.min(lo, half)]); at = Math.max(at, hi); }
      if (at < half) free.push([at, half]);
      for (const [lo, hi] of free) {
        if (hi - lo <= 1e-9 || (taken.length > 0 && hi - lo < MIN_GAP_M - 1e-9)) continue;
        const n = Math.max(1, Math.ceil((hi - lo) / SAMPLE_STEP_M));
        for (let i = 0; i <= n; i++) {
          const t = lo + (hi - lo) * i / n;
          points.push(horizontal ? toWorld(t, edge) : toWorld(edge, t));
        }
      }
    }
    return points;
  });
}

/**
 * Fallback when no side qualifies (a table ringed by chairs): food is served from behind a seated guest or over a corner. The points
 * are the middle of each chair's back edge (the walker's cell band then lies 0.15 m beyond the clearance disc behind the chair)
 * and the four table corners. Chairs are the same ones `servicePointsOf` assigns to the table.
 */
export function fallbackServicePointsOf(ctx: RuleContext, table: PlacedItem): Vec2[] {
  return ctx.caches.get(`serving.fallback.${table.id}`, () => {
    const { input, items } = ctx, polygon = input.room.floorPolygon;
    const tableShape = footprintCorners(footprintOf(table, itemDims(table, input.products)!, polygon));
    const points: Vec2[] = [...tableShape];
    for (const item of items) {
      const dims = itemDims(item, input.products);
      if (!dims || item.anchor !== 'FLOOR' || dims.categorySlug !== CHAIR_SLUG) continue;
      if (polygonDistance(footprintCorners(footprintOf(item, dims, polygon)), tableShape) > CHAIR_OF_TABLE_M) continue;
      points.push([item.position.x - Math.sin(item.rotationY) * dims.depth / 2, item.position.z - Math.cos(item.rotationY) * dims.depth / 2]);
    }
    return points;
  });
}

/** Nearest service point of a flood: the least path length among the points' bands. */
function nearestService(flood: WalkwayFlood, points: readonly Vec2[], width: number): number | null {
  const radius = width / 2 + SERVICE_BAND_M;
  let best: number | null = null;
  for (const p of points) {
    const hit = flood.reached(p, radius);
    if (hit && (best === null || hit.distM < best)) best = hit.distM;
  }
  return best;
}

/** Walking distance on the 0.6 m grid from the nearest source, or null when no source reaches a service point. */
function distanceOf(ctx: RuleContext, points: readonly Vec2[]): number | null {
  let best: number | null = null;
  servingSourcesOf(ctx).forEach((_, i) => {
    const d = nearestService(floodOf(ctx, DISTANCE_WIDTH, i), points, DISTANCE_WIDTH);
    if (d !== null && (best === null || d < best)) best = d;
  });
  return best;
}

/** Widest grid on which any source reaches a service point (the bottleneck of the best route). */
function widthOf(ctx: RuleContext, points: readonly Vec2[]): number {
  const sources = servingSourcesOf(ctx);
  for (const width of WIDTHS) {
    if (sources.some((_, i) => nearestService(floodOf(ctx, width, i), points, width) !== null)) return width;
  }
  return 0;
}

/**
 * The fewest foreign zones a route must cross, on the 0.6 m raster. Exact over the (at most 8 largest) zones: try zone subsets from
 * the cheapest total weight up, blocking every zone outside the subset, and return the weight of the first subset a source can
 * walk to a service point through. Zones are cells whose centre lies inside them; a route along an edge is not a crossing.
 */
function crossingsOf(ctx: RuleContext, table: PlacedItem, points: readonly Vec2[]): number {
  const own = new Set<string>([table.id, ...ctx.items.filter((i) => itemDims(i, ctx.input.products)?.categorySlug === CHAIR_SLUG).map((i) => i.id)]);
  const grid = gridOf(ctx, DISTANCE_WIDTH);
  const zones = foreignZones(ctx.input, ctx.items, own)
    .map((zone) => ({ zone, cells: grid.centreCells(zone.polygon) }))
    .filter((z) => z.cells.length > 0)
    .sort((x, y) => y.cells.length - x.cells.length || lexical(x.zone.id, y.zone.id))
    .slice(0, MAX_ZONES);
  if (zones.length === 0) return 0;
  const sources = servingSourcesOf(ctx), base = maskOf(ctx, DISTANCE_WIDTH);
  const subsets = Array.from({ length: 1 << zones.length }, (_, bits) => ({
    bits, weight: zones.reduce((sum, z, i) => sum + (bits & (1 << i) ? z.zone.weight : 0), 0),
  })).sort((x, y) => x.weight - y.weight || x.bits - y.bits);
  for (const { bits, weight } of subsets) {
    const mask = base.slice();
    zones.forEach((z, i) => { if (!(bits & (1 << i))) for (const k of z.cells) mask[k] = 0; });
    for (const source of sources) {
      if (nearestService(grid.flood(mask, source.point), points, DISTANCE_WIDTH) !== null) return weight;
    }
  }
  return zones.reduce((sum, z) => sum + z.zone.weight, 0);
}

/**
 * A path to a service point ends this far (m) short of the point it serves: the walker's clearance band (0.3 + 0.15), the grid's cell
 * rounding, and 0.1 m for a source that was snapped to a walkable cell (it lies on the wall line or inside an obstacle).
 */
const LOWER_BOUND_REACH_M = 0.7 + 0.1;

/** Distance from a point to a convex polygon (0 inside). */
function distanceToConvex(p: Vec2, shape: readonly Vec2[]): number {
  let best = Infinity, positive = 0;
  for (let i = 0; i < shape.length; i++) {
    const a = shape[i]!, b = shape[(i + 1) % shape.length]!;
    if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= 0) positive++;
    best = Math.min(best, distancePointToSegment(p, a, b));
  }
  return positive === shape.length || positive === 0 ? 0 : best;
}

/**
 * How far (m) the flood's start may lie from a source point: a source inside or within the walker's clearance (0.3 m) of a solid snaps to the
 * nearest walkable cell, which can be most of a clearance disc plus a cell away. Sources in the open start on the point (the 0.1 m of
 * `LOWER_BOUND_REACH_M` covers the cell). Used only by the lower bound.
 */
export const SOURCE_SNAP_SLACK_M = 0.8;
export function sourceSnapSlack(point: Vec2, solids: readonly (readonly Vec2[])[]): number {
  return solids.some((shape) => distanceToConvex(point, shape) <= 0.3 + 1e-9) ? SOURCE_SNAP_SLACK_M : 0;
}

/**
 * T3b: a cheap lower bound of the distance term of `cost` for a dining group, with no flood and no crossings: the Euclidean distance from
 * the nearest source (less its snap slack) to the nearest of `shapes`, less the walker's reach. `shapes` are the table and the chairs within
 * 0.3 m of it: a table ringed by chairs is served from behind the chairs (fallback service points), which lie nearer the source than the
 * table itself. The route can only be longer than a straight line, so this stays below the real distance cost; the dining generator adds
 * it to the pool order and swaps it for the real cost on accepted candidates.
 */
export function servingLowerBoundCost(sources: readonly { point: Vec2; slack?: number }[], shapes: readonly (readonly Vec2[])[]): number {
  if (sources.length === 0 || shapes.length === 0) return 0;
  let best = Infinity;
  for (const { point, slack = 0 } of sources) for (const shape of shapes) best = Math.min(best, distanceToConvex(point, shape) - slack);
  return Math.min(SERVING_DISTANCE_CAP, Math.max(0, best - LOWER_BOUND_REACH_M - SERVING_DISTANCE_FREE_M) * 2);
}

const fmt = (x: number) => (Math.round(x * 10) / 10).toFixed(1);

export const servingPathRule: RuleSpec<ServingMetrics> = {
  id: 'dining.servingPath',
  rooms: ['DINING', 'LIVING', 'KITCHEN'],
  needs: ['diningTable', 'servingSource'],
  measure(ctx) {
    const table = tableOf(ctx);
    const sources = servingSourcesOf(ctx);
    if (!table || sources.length === 0) return null;
    const primary = servicePointsOf(ctx, table);
    const fallback = primary.length === 0;
    const points = fallback ? fallbackServicePointsOf(ctx, table) : primary;
    const distance = points.length ? distanceOf(ctx, points) : null;
    const flag = fallback ? 1 : 0;
    if (distance === null) return { servingDistanceM: -1, servingWidthM: 0, servingCrossings: 0, sourceCount: sources.length, servingReachable: 0, servingPointsFallback: flag };
    return {
      servingDistanceM: distance, servingWidthM: widthOf(ctx, points), servingCrossings: crossingsOf(ctx, table, points),
      sourceCount: sources.length, servingReachable: 1, servingPointsFallback: flag,
    };
  },
  cost: (m) => m.servingReachable === 0 ? SERVING_NO_ROUTE_COST
    : Math.min(SERVING_DISTANCE_CAP, Math.max(0, m.servingDistanceM - SERVING_DISTANCE_FREE_M) * 2) + m.servingCrossings * SERVING_CROSSING_COST,
  weight: 1,
  // AI-31 D1 (owner, 2026-11-23): the cost of section 5 as a guard, weight 1. Active under `AI_DESIGN_RULES=active`; the global `shadow` still caps it.
  defaultMode: 'active',
  source: 'AI-31 s5; AI-27 3.8',
  explain: (m, locale) => {
    if (m.servingReachable === 0) return locale === 'tr' ? 'Mutfaktan masaya ulaşılabilir bir servis yolu yok; yol mobilyalarla kapalı.' : 'No reachable serving route from the kitchen to the table: furniture blocks the way.';
    const d = fmt(m.servingDistanceM), n = m.servingCrossings, behind = m.servingPointsFallback === 1;
    if (locale === 'tr') return (n === 0
      ? `Masa mutfağa ${d} m yürüme mesafesinde; servis yolu başka bir oturma alanından geçmiyor.`
      : `Masa mutfağa ${d} m yürüme mesafesinde; servis yolu ${n} alandan geçiyor.`) + (behind ? ' Masanın çevresi sandalyelerle dolu; servis sandalyelerin arkasından yapılır.' : '');
    return (n === 0
      ? `The table is ${d} m walking distance from the kitchen; the serving route does not pass through another seating area.`
      : `The table is ${d} m walking distance from the kitchen; the serving route crosses ${n} other zone${n === 1 ? '' : 's'}.`) + (behind ? ' The table is ringed by chairs, so food is served from behind them.' : '');
  },
};
