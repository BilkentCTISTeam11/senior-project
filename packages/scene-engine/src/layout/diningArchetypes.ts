import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { itemDims } from '../itemDims';
import { effectiveCapturedObjects } from '../capturedEdits';
import { aabbOf, convexPolygonsOverlap, doorSwingPolygon, footprintCorners, footprintInsidePolygon, polygonDistance } from '../geometry';
import { signedArea, validatePolygon, wallsOf } from '../polygon';
import { structureCorners } from '../structures';
import { footprintOf, isCapturedFloorObstacle, productKind, slidingDoorIds, validateScene, type ProductDims } from '../validation';
import { createWalkwayGrid } from '../walkway';
import { pathWidth, windowBlockCost } from './seatingArchetypes';
import { evaluateRules } from './rules/evaluate';
import { servingLowerBoundCost, servingPathRule, sourceSnapSlack } from './rules/servingPath';
import { servingSourcesOf } from './rules/servingSources';
import { FLUSH_END_COST, isTableEnd, pinchCost, sideClearance } from './rules/tableClearance';
import { createRuleCaches, type RuleCaches } from './rules/types';
import type { LayoutInput } from './types';
import { DESIGN_STANDARDS as DS, diningChairFrontTargetM } from './designStandards';
import { chairAtTable, tableFrameOf } from './diningMeasure';

/*
 * AI-29 step 3a: pure dining-group generator (table + 2..8 chairs, optional rug), no pipeline wiring. Same style as
 * seatingArchetypes.ts: enumerate, cheap geometric filter, room-dependent guideline cost, real validateScene + walkway raster.
 *
 * Candidate family: table centre on a 20 cm grid (plus flush-to-wall spots) x table turn (0 / 90 deg) x chair pattern
 * (chairs on the long sides A/B and the short ends A/B, symmetric about the table axes) x optional rug turn. Chairs face the table,
 * evenly spread along the side, at the shared default front offset (owner decision 2026-12-01, D3: `diningChairFrontTargetM`, partially
 * tucked 8 cm under the top when the geometry permits at that position, else pulled out 6 cm from the edge). No layout is hard-coded;
 * the cost decides per room.
 *
 * Hard gates (a candidate that fails one is not a candidate): everything inside the room and clear of the fixed items (a chair may
 * overlap its own table while its centre stays outside the top: the validator's rule; the depth is judged by the cost), 0.6 m pull-out
 * clearance behind every chair (to wall / furniture) from the seated reference pose (D3: a tucked chair's travel back to it counts), walkway raster >= 0.6 m, the real `validateScene` (door swing, opening frames).
 *
 * Cost (additive, lower is better, points; 1 point mild, >= 5 serious). The per-term breakdown goes to the trace.
 *   symmetry   chairs of a side off the table axis (> 6 cm, 8 pts/m), unequal long sides (1 pt per chair of difference), only one short end
 *              (0.7); an empty side that stands against a wall / furniture is exempt (table against the wall, rulebook DR-B/DR-C)
 *   endChairs  0.4 per chair at a short end (long sides are preferred while they have room)
 *   crowd      chairs closer than width + 8 cm to each other (8 pts/m), chair centre beyond the table end
 *   facing     a chair that does not face the table centre (2.5 each); `overlap`: a chair further under the table than its geometry permits
 *              (2 each; D3, owner decision 2026-12-01: a permitted partial tuck is the preferred pose and free; an earlier owner rating
 *              of chairs overlapping the table as a defect is kept for tucks the geometry does not permit); chair front more than 12 cm
 *              from the table edge (5 pts/m, <= 2 each); all measured as `dining.chairFrontOffsetM` (diningMeasure.ts `chairAtTable`)
 *   pullout    clearance behind a chair (back edge to wall / furniture): ideal 0.75-0.9 m, below 0.75 m 10 pts/m (0.6 m is the hard minimum)
 *   centring   table centre off the dining zone (centroid of the free floor) beyond 25 cm (2 pts/m, <= 4)
 *   axis       table long side not parallel to the room's long axis (0.5, only in rooms with an aspect ratio > 1.15)
 *   rug        (optional) table + 0.6 m not covered (5 pts/m, <= 4), rug larger than that + 0.6 m (3 pts/m, <= 3), rug off the table
 *              centre; a rug that does not fit the room is left to the ordinary solver (1 point)
 *   windowBlock window front covered by items taller than the sill - 10 cm (shared with the seating generator)
 *   doorSwing  a solid item in an enlarged door swing (4)
 *   path       (0.9 - walkway width) * 10 from the real walkway raster
 *   clearance  AI-31 C4, ONLY with `options.designRules.tableClearance`: an EMPTY side whose 0.6 m lane is blocked and that is not flush against the
 *              wall / furniture (rules/tableClearance.ts `sideClearance`) is "pinched": 2 + 2 x (0.6 - lane) points each. With the option a pinched
 *              side is no longer wall-exempt for symmetry; only a flush one is. Absent = no key, the old `against` test.
 *   flushEnd   AI-31 C4 (same option): an empty short END flush against a wall / solid costs 1 (owner rating h31-2); a flush long side is free.
 *   servingLb / servingPath   AI-31 T3b, ONLY with `options.designRules.servingPath`: `servingLb` is the Euclidean lower bound of the
 *              `dining.servingPath` cost (pool order); accepted candidates swap it for `servingPath`, the real rule cost (weight 1)
 */

export type DiningReason = 'INVALID_ROOM' | 'INVALID_INPUT' | 'NO_DINING' | 'LOCKED_OR_UNSUPPORTED' | 'CHAIR_COUNT' | 'NO_FEASIBLE_CANDIDATE';
export interface DiningCandidate {
  archetype: 'centred' | 'against-wall';
  items: PlacedItem[];
  wallIndex: number;
  walkwayWidthM: number;
  score: number;
  costs: Record<string, number>;
  metrics: Record<string, number>;
  /** Informational codes (never a fallback): TABLE_AGAINST_WALL, PULLOUT_TIGHT, RUG_LEFT_TO_SOLVER, RUG_SHORT, CHAIRS_ASYMMETRIC. */
  notes: string[];
  /** Distance of the table from where it stands now; ties only, never part of the cost. */
  movementTie: number;
}
export interface DiningOptions {
  limit?: number;
  /** Mixed kitchen layouts centre dining on the available space in front of a run. */
  zoneCentres?: readonly Vec2[];
  /** Additional footprint constraint for the group, applied before the ranked pool is capped. */
  candidateAllowed?: (items: readonly PlacedItem[]) => boolean;
  /** AI-31 T3b: opt-in design-rule cost terms. Absent (or every flag false) = byte-identical to the generator without it. */
  designRules?: { servingPath: boolean; tableClearance?: boolean };
}
export interface DiningGeneration { candidates: DiningCandidate[]; reasons: DiningReason[]; rejected: Record<string, number>; proposals: number }
export interface DiningLayoutEvaluation {
  valid: boolean; score: number; costs: Record<string, number>; metrics: Record<string, number>; archetype: DiningCandidate['archetype'];
  walkwayWidthM: number; notes: string[]; rank: number | null; distinctCandidates: number;
}

// B2 kept (not a registry population): exported archetype slugs; the dining archetype is a yemek-masasi + sandalye set (populations are wider).
export const DINING_TABLE = 'yemek-masasi', DINING_CHAIR = 'sandalye', DINING_RUG = 'hali';
export const MIN_DINING_CHAIRS = 2, MAX_DINING_CHAIRS = 8;
const PULLOUT_HARD = DS.dining.pulloutM.hard, PULLOUT_LOW = DS.dining.pulloutM.preferred,
  PULLOUT_HIGH: number = DS.dining.pulloutM.target, RUG_MARGIN = DS.rug.diningMarginM, GRID = 0.2, FACES_AWAY = 2.5;

interface Member { id: string; item: PlacedItem; dims: ProductDims }
interface Ctx {
  input: LayoutInput; polygon: Vec2[]; walls: ReturnType<typeof wallsOf>; fixed: PlacedItem[]; stationary: Vec2[][];
  table: Member; chairs: Member[]; rug?: Member; box: ReturnType<typeof aabbOf>; zones: readonly Vec2[];
  shapeOf: (item: PlacedItem) => Vec2[]; isSolid: (item: PlacedItem) => boolean; fits: (items: PlacedItem[]) => boolean;
  widths: number[]; grids: ReturnType<typeof createWalkwayGrid>[]; doorArcs: Vec2[][];
  /** AI-31 T3b: present only with `designRules.servingPath` AND at least one serving source in a room the rule applies to. */
  serving?: Serving;
  /** AI-31 C4: set only with `designRules.tableClearance`. */
  tableClearance?: true;
}
interface Serving {
  /** Serving sources of the fixed layout and the room context (the moving group never makes one), with their snap slack for the lower bound. */
  points: { point: Vec2; slack: number }[];
  /** Real `dining.servingPath` cost (weight applied) of a whole layout: fixed items plus the moving group. */
  cost(items: PlacedItem[]): number;
}
const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const dimsOf = (input: LayoutInput, item: PlacedItem) => input.products.get(item.productId);
const toWorld = (c: Vec2, theta: number, u: number, v: number): Vec2 => [c[0] + u * Math.cos(theta) + v * Math.sin(theta), c[1] - u * Math.sin(theta) + v * Math.cos(theta)];
const toLocal = (c: Vec2, theta: number, x: number, z: number): Vec2 => [(x - c[0]) * Math.cos(theta) - (z - c[1]) * Math.sin(theta), (x - c[0]) * Math.sin(theta) + (z - c[1]) * Math.cos(theta)];
const inside = (p: Vec2, poly: readonly Vec2[]) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
};

function membersOf(input: LayoutInput): Member[] {
  const map = new Map(input.scene.items.map((item) => [item.id, item]));
  for (const r of input.requests) {
    const old = map.get(r.itemId);
    map.set(r.itemId, old?.productId === r.productId ? { ...old, anchor: r.anchor, variantId: r.variantId, assetVersion: r.assetVersion } : {
      id: r.itemId, productId: r.productId, variantId: r.variantId, assetVersion: r.assetVersion, anchor: r.anchor, origin: 'AI', position: { x: 0, y: 0, z: 0 }, rotationY: 0,
    });
  }
  return [...map.values()].flatMap((item) => { const dims = input.products.get(item.productId); return dims ? [{ id: item.id, item, dims }] : []; }).sort((a, b) => lexical(a.id, b.id));
}

function prepare(input: LayoutInput, options: DiningOptions = {}): { ctx?: Ctx; reasons: DiningReason[] } {
  const polygon = input.room.floorPolygon as Vec2[];
  if (polygon.length > 64 || validatePolygon(polygon).length || signedArea(polygon) <= 0) return { reasons: ['INVALID_ROOM'] };
  if (input.requests.length > 64 || new Set(input.requests.map((r) => r.itemId)).size !== input.requests.length) return { reasons: ['INVALID_INPUT'] };
  if ([...input.products.values()].some((d) => ![d.width, d.depth, d.height].every((v) => Number.isFinite(v) && v > 0))) return { reasons: ['INVALID_INPUT'] };
  const box = aabbOf(polygon);
  if (Math.ceil((box.maxX - box.minX) / 0.1) * Math.ceil((box.maxZ - box.minZ) / 0.1) > 250_000) return { reasons: ['INVALID_ROOM'] };
  const requested = new Set(input.requests.map((r) => r.itemId));
  const members = membersOf(input).filter((m) => requested.has(m.id));
  const table = members.find((m) => m.dims.categorySlug === DINING_TABLE);
  const chairs = members.filter((m) => m.dims.categorySlug === DINING_CHAIR);
  if (!table || !chairs.length) return { reasons: ['NO_DINING'] };
  if (chairs.length < MIN_DINING_CHAIRS || chairs.length > MAX_DINING_CHAIRS) return { reasons: ['CHAIR_COUNT'] };
  const rugs = members.filter((m) => m.dims.categorySlug === DINING_RUG);
  const rug = rugs.length === 1 && !members.some((m) => m.dims.categorySlug === 'sehpa') ? rugs[0] : undefined;
  const moving = [table, ...chairs, ...(rug ? [rug] : [])];
  if (moving.some((m) => (m.item.origin === 'MANUAL' && !input.allowMoveManual) || m.item.anchor !== 'FLOOR' || !(m.dims.allowedAnchors ?? [m.dims.anchorType]).includes('FLOOR')
    || m.item.config || m.item.runId || m.item.compositionId || m.item.host || input.scene.items.some((child) => child.parentItemId === m.id))) return { reasons: ['LOCKED_OR_UNSUPPORTED'] };
  const fixed = input.scene.items.filter((i) => !requested.has(i.id));
  if (fixed.some((item) => !input.products.has(item.productId))) return { reasons: ['INVALID_INPUT'] };
  const shapes = new Map<string, Vec2[]>();
  const shapeOf = (item: PlacedItem): Vec2[] => {
    const key = `${item.id}:${item.position.x}:${item.position.z}:${item.rotationY}`;
    let shape = shapes.get(key);
    if (!shape) { shape = footprintCorners(footprintOf(item, input.products.get(item.productId)!, polygon)); shapes.set(key, shape); }
    return shape;
  };
  const isSolid = (item: PlacedItem) => item.anchor === 'FLOOR' && input.products.get(item.productId)?.categorySlug !== DINING_RUG;
  const stationary = [
    ...fixed.filter(isSolid).map(shapeOf),
    ...effectiveCapturedObjects(input.room, input.scene).filter(isCapturedFloorObstacle).map((c) => footprintCorners({ cx: c.position.x, cz: c.position.z, width: c.width, depth: c.depth, rotationY: c.rotationY })),
    ...(input.room.structures ?? []).map(structureCorners),
  ];
  // D3: a chair may overlap its own (moving) table while its centre stays outside the top (validator seat-centre rule).
  const kindOf = (item: PlacedItem) => productKind(itemDims(item, input.products)!, 'FLOOR');
  const tuckPair = (p: PlacedItem, q: PlacedItem) => {
    const [chair, table] = kindOf(p) === 'chair' && kindOf(q) === 'table' ? [p, q] : kindOf(q) === 'chair' && kindOf(p) === 'table' ? [q, p] : [];
    return !!chair && !!table && !inside([chair.position.x, chair.position.z], shapeOf(table));
  };
  const fits = (items: PlacedItem[]) => {
    if (items.some((item) => !footprintInsidePolygon(shapeOf(item), polygon))) return false;
    const solid = items.filter(isSolid);
    return solid.every((item, i) => !stationary.some((other) => convexPolygonsOverlap(shapeOf(item), other))
      && !solid.slice(i + 1).some((other) => convexPolygonsOverlap(shapeOf(item), shapeOf(other)) && !tuckPair(item, other)));
  };
  const sliding = slidingDoorIds(input.room, input.scene, input.products);
  const doorArcs = input.room.openings.filter((o) => o.type === 'DOOR' && !sliding.has(o.id)).flatMap((opening) => {
    const arc = doorSwingPolygon(polygon, opening, 16);
    if (!arc) return [];
    const hinge = arc[0]!, factor = (opening.width + 0.05) / opening.width;
    return [arc.map((p): Vec2 => [hinge[0] + (p[0] - hinge[0]) * factor, hinge[1] + (p[1] - hinge[1]) * factor])];
  });
  // Dining zone: centroid of the free floor (samples inside the room and outside the fixed obstacles).
  let sx = 0, sz = 0, n = 0;
  for (let x = box.minX + 0.125; x < box.maxX; x += 0.25) for (let z = box.minZ + 0.125; z < box.maxZ; z += 0.25) {
    if (inside([x, z], polygon) && !stationary.some((s) => inside([x, z], s))) { sx += x; sz += z; n++; }
  }
  const zone: Vec2 = n ? [sx / n, sz / n] : [(box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2];
  const widths = [...DS.circulation.walkwayLadderM];
  const serving = options.designRules?.servingPath ? servingOf(input, fixed, stationary) : undefined;
  return { reasons: [], ctx: { input, polygon, walls: wallsOf(polygon), fixed, stationary, table, chairs, rug, box, zones: options.zoneCentres?.length ? options.zoneCentres : [zone], shapeOf, isSolid, fits, widths, doorArcs,
    grids: widths.map((width) => createWalkwayGrid(polygon, input.room.openings, width)), ...(serving ? { serving } : {}), ...(options.designRules?.tableClearance ? { tableClearance: true as const } : {}) } };
}

/**
 * AI-31 T3b: the serving-path rule as a cost. Undefined (no terms at all, so costs are byte-identical) when the room has no serving source
 * or is a type the rule does not apply to. The walkway grids depend on the room only, so they are shared by every candidate; the masks,
 * floods and zones are per layout.
 */
function servingOf(input: LayoutInput, fixed: PlacedItem[], solids: Vec2[][]): Serving | undefined {
  const type = input.context?.roomType;
  if (type != null && !servingPathRule.rooms.includes('ANY') && !servingPathRule.rooms.includes(type)) return undefined;
  const points = servingSourcesOf({ input, items: fixed, caches: createRuleCaches() }).map((s) => ({ point: s.point, slack: sourceSnapSlack(s.point, solids) }));
  if (points.length === 0) return undefined;
  const shared = createRuleCaches();
  return {
    points,
    cost: (items) => {
      const local = createRuleCaches();
      const caches: RuleCaches = { get: (key, build) => (key.startsWith('serving.grid.') ? shared : local).get(key, build) };
      const [result] = evaluateRules({ input, items, caches }, { [servingPathRule.id]: 'active' }, [servingPathRule]);
      return result && (result.status === 'pass' || result.status === 'penalty') ? result.cost * servingPathRule.weight : 0;
    },
  };
}

/** Clear length behind a chair (back edge, away from the table): the longest of 0.9 .. 0.6 m (5 cm steps) whose strip is clear, else 0.55 (blocked). */
function pulloutOf(ctx: Ctx, chair: PlacedItem, others: PlacedItem[], travelM: number): number {
  const dims = dimsOf(ctx.input, chair)!;
  const blockers = [...ctx.stationary, ...others.filter((o) => o.id !== chair.id && ctx.isSolid(o)).map(ctx.shapeOf)];
  return chairPulloutM(chair, dims, ctx.polygon, blockers, travelM);
}

/**
 * AI-32 Phase 1 (shared with the functional quality gate): the clear length behind a chair, from its back edge along its own back direction:
 * the longest of 0.9 .. 0.6 m (5 cm steps) whose strip (90% of the chair width) lies inside `polygon` and overlaps none of `blockers`, else
 * 0.55 (blocked). D3 (owner decision 2026-12-01): measured from the seated reference pose, so the strip starts at the back edge and runs
 * `travelM` further (`diningPulloutTravelM`: the way a tucked chair moves back to that pose); the returned length excludes the travel.
 * `travelM` 0 (a chair at or beyond the reference pose) is the old measure, unchanged.
 */
export function chairPulloutM(chair: Pick<PlacedItem, 'position' | 'rotationY'>, dims: Pick<ProductDims, 'width' | 'depth'>, polygon: readonly Vec2[], blockers: readonly (readonly Vec2[])[], travelM = 0): number {
  const stripAt = chairPulloutStripOf(chair, dims, travelM);
  for (let length = PULLOUT_HIGH; length >= PULLOUT_HARD - 1e-9; length -= 0.05) {
    const strip = stripAt(length);
    if (footprintInsidePolygon(strip, polygon) && !blockers.some((b) => convexPolygonsOverlap(strip, b))) return Math.round(length * 100) / 100;
  }
  return 0.55;
}

/** Build the same swept chair footprint at any clearance tested from the seated reference pose. */
export function chairPulloutStripOf(chair: Pick<PlacedItem, 'position' | 'rotationY'>, dims: Pick<ProductDims, 'width' | 'depth'>, travelM = 0): (length: number) => Vec2[] {
  const back: Vec2 = [-Math.sin(chair.rotationY), -Math.cos(chair.rotationY)];
  const side: Vec2 = [Math.cos(chair.rotationY), -Math.sin(chair.rotationY)];
  return (length) => {
    const centre: Vec2 = [chair.position.x + back[0] * (dims.depth / 2 + (travelM + length) / 2), chair.position.z + back[1] * (dims.depth / 2 + (travelM + length) / 2)];
    const hw = dims.width * 0.45, hl = (travelM + length) / 2;
    return [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]].map(([a, b]) => [centre[0] + side[0] * a! + back[0] * b!, centre[1] + side[1] * a! + back[1] * b!]);
  };
}

interface Scored { costs: Record<string, number>; metrics: Record<string, number>; notes: string[] }

/** Cost of a dining group given as placed items (candidate or existing layout). A string is a hard rejection. */
function scoreDining(ctx: Ctx, table: PlacedItem, chairs: PlacedItem[], rug: PlacedItem | undefined): Scored | string {
  const input = ctx.input, td = dimsOf(input, table)!, theta = table.rotationY, c: Vec2 = [table.position.x, table.position.z];
  const a = td.width / 2, b = td.depth / 2, tableShape = ctx.shapeOf(table), frame = tableFrameOf(table, td, ctx.polygon);
  const all = [table, ...chairs];
  const notes: string[] = [];
  const sides: Record<'A' | 'B' | 'EA' | 'EB', number[]> = { A: [], B: [], EA: [], EB: [] };
  let facing = 0, overlap = 0, frontGap = 0, pullout = 0, minPullout = PULLOUT_HIGH, crowd = 0;
  for (const chair of chairs) {
    const cd = dimsOf(input, chair)!, [u, v] = toLocal(c, theta, chair.position.x, chair.position.z);
    const key = Math.abs(v) / b >= Math.abs(u) / a ? (v < 0 ? 'A' : 'B') : (u < 0 ? 'EA' : 'EB');
    sides[key].push(key === 'A' || key === 'B' ? u : v);
    // The chair's front must point across the table: along -v for a chair on side A.. in the table frame (axis u = width, v = depth).
    const fu = Math.sin(chair.rotationY) * Math.cos(theta) - Math.cos(chair.rotationY) * Math.sin(theta);
    const fv = Math.sin(chair.rotationY) * Math.sin(theta) + Math.cos(chair.rotationY) * Math.cos(theta);
    const toward = key === 'A' ? fv : key === 'B' ? -fv : key === 'EA' ? fu : -fu;
    if (toward < DS.dining.chairFacing.preferredMinCos) facing += FACES_AWAY;
    // D3: the shared front-offset measure; a permitted partial tuck is free, a deeper one costs `overlap`.
    const at = chairAtTable(chair, cd, frame, td, ctx.polygon);
    if (at.overTuckM > 0) overlap += 2;
    else frontGap += Math.min(2, Math.max(0, at.offsetM - DS.dining.chairFrontOffsetM.preferredMax) * 5);
    if (key === 'A' || key === 'B' ? Math.abs(u) > a - cd.width / 2 + 0.15 : Math.abs(v) > b - cd.width / 2 + 0.15) crowd += 1;
    const p = pulloutOf(ctx, chair, all, at.travelM);
    if (p < PULLOUT_HARD) return 'PULLOUT_BLOCKED';
    minPullout = Math.min(minPullout, p);
    pullout += p < PULLOUT_LOW ? (PULLOUT_LOW - p) * 10 : 0;
  }
  const maxW = Math.max(...chairs.map((ch) => dimsOf(input, ch)!.width));
  for (const key of ['A', 'B', 'EA', 'EB'] as const) {
    const list = [...sides[key]].sort((x, y) => x - y);
    for (let i = 1; i < list.length; i++) crowd += Math.max(0, maxW + DS.dining.chairSpacingExtraM - (list[i]! - list[i - 1]!)) * 8;
  }
  // An empty side stands "against" something when a table-edge strip of 0.6 m is blocked there (wall / furniture), then it is exempt.
  const against = (key: 'A' | 'B' | 'EA' | 'EB') => {
    const horizontal = key === 'A' || key === 'B', sign = key === 'A' || key === 'EA' ? -1 : 1;
    const half = horizontal ? b : a, span = horizontal ? a : b;
    const mid = toWorld(c, theta, horizontal ? 0 : sign * (half + 0.3), horizontal ? sign * (half + 0.3) : 0);
    const strip: Vec2[] = [[-span, -0.3], [span, -0.3], [span, 0.3], [-span, 0.3]].map(([p, q]) => toWorld(mid, theta, horizontal ? p! : q!, horizontal ? q! : p!));
    return !footprintInsidePolygon(strip, ctx.polygon) || ctx.stationary.some((s) => convexPolygonsOverlap(strip, s));
  };
  // AI-31 C4: with the option an empty side is exempt only when it is flush; a pinched one is charged `clearance` (chaired sides are `pulloutOf`'s).
  const flush = new Set<string>();
  let clearance = 0, flushEnd = 0, pinchedSides = 0, minLane = 0.6;
  if (ctx.tableClearance) {
    const empty = (['A', 'B', 'EA', 'EB'] as const).filter((key) => !sides[key].length);
    for (const side of sideClearance({ centre: c, theta, halfW: a, halfD: b }, ctx.polygon, ctx.stationary, undefined, empty)) {
      if (side.cls === 'flush') { flush.add(side.side); if (isTableEnd(side.side, a, b)) flushEnd += FLUSH_END_COST; continue; }
      minLane = Math.min(minLane, side.laneM);
      if (side.cls === 'pinched') { clearance += pinchCost(side.laneM); pinchedSides++; }
    }
  }
  let symmetry = 0;
  for (const key of ['A', 'B'] as const) {
    const list = sides[key];
    if (list.length) symmetry += Math.max(0, Math.abs(list.reduce((s, x) => s + x, 0) / list.length) - 0.06) * 8;
  }
  const wallSides: string[] = [];
  for (const key of ['A', 'B', 'EA', 'EB'] as const) if (!sides[key].length && (ctx.tableClearance ? flush.has(key) : against(key))) wallSides.push(key);
  if (sides.A.length !== sides.B.length) {
    const emptySide = sides.A.length ? 'B' : 'A';
    if (!(Math.min(sides.A.length, sides.B.length) === 0 && wallSides.includes(emptySide))) symmetry += Math.abs(sides.A.length - sides.B.length);
  }
  if (sides.EA.length !== sides.EB.length) {
    const emptyEnd = sides.EA.length ? 'EB' : 'EA';
    if (!wallSides.includes(emptyEnd)) symmetry += 0.7;
  }
  if (symmetry > 0.5) notes.push('CHAIRS_ASYMMETRIC');
  if (wallSides.length) notes.push('TABLE_AGAINST_WALL');
  if (minPullout < PULLOUT_LOW) notes.push('PULLOUT_TIGHT');
  const centreOffsetM = Math.min(...ctx.zones.map((zone) => Math.hypot(c[0] - zone[0], c[1] - zone[1])));
  const centring = Math.min(4, Math.max(0, centreOffsetM - 0.25) * 2);
  const roomLong = ctx.box.maxX - ctx.box.minX >= ctx.box.maxZ - ctx.box.minZ ? [1, 0] : [0, 1];
  const longAxis: Vec2 = [Math.cos(theta) * (td.width >= td.depth ? 1 : 0) + Math.sin(theta) * (td.width >= td.depth ? 0 : 1), -Math.sin(theta) * (td.width >= td.depth ? 1 : 0) + Math.cos(theta) * (td.width >= td.depth ? 0 : 1)];
  const aspect = Math.max(ctx.box.maxX - ctx.box.minX, ctx.box.maxZ - ctx.box.minZ) / Math.max(0.1, Math.min(ctx.box.maxX - ctx.box.minX, ctx.box.maxZ - ctx.box.minZ));
  const axis = aspect > 1.15 && Math.abs(longAxis[0] * roomLong[0]! + longAxis[1] * roomLong[1]!) < 0.9 ? 0.5 : 0;
  let rugCost = ctx.rug && !rug ? 1 : 0, rugShortfall = 0;
  if (rug) {
    const rd = dimsOf(input, rug)!, parallel = Math.abs(Math.cos(rug.rotationY - theta)) > 0.7;
    const hu = (parallel ? rd.width : rd.depth) / 2, hv = (parallel ? rd.depth : rd.width) / 2;
    rugShortfall = Math.max(0, a + RUG_MARGIN - hu) + Math.max(0, b + RUG_MARGIN - hv);
    const excess = hu - (a + RUG_MARGIN) + hv - (b + RUG_MARGIN);
    rugCost = Math.min(4, rugShortfall * 5) + (excess > RUG_MARGIN ? Math.min(3, (excess - RUG_MARGIN) * 3) : 0)
      + (Math.hypot(rug.position.x - c[0], rug.position.z - c[1]) > 0.1 ? 1 : 0);
    if (rugShortfall > 0.05) notes.push('RUG_SHORT');
  } else if (ctx.rug) notes.push('RUG_LEFT_TO_SOLVER');
  const solids = [...ctx.fixed, ...all].filter((i) => ctx.isSolid(i));
  const doorSwing = solids.some((item) => ctx.doorArcs.some((arc) => convexPolygonsOverlap(ctx.shapeOf(item), arc))) ? 4 : 0;
  const windowBlock = windowBlockCost({ input, walls: ctx.walls, isSolid: ctx.isSolid, shapeOf: ctx.shapeOf }, all);
  const lb = ctx.serving ? servingLowerBoundCost(ctx.serving.points, [tableShape, ...chairs.map(ctx.shapeOf).filter((shape) => polygonDistance(shape, tableShape) <= 0.3)]) : undefined;
  return {
    costs: { symmetry, endChairs: (sides.EA.length + sides.EB.length) * 0.4, crowd, facing, overlap, frontGap, pullout, centring, axis, rug: rugCost, windowBlock, doorSwing, path: 0,
      ...(lb !== undefined ? { servingLb: lb } : {}), ...(ctx.tableClearance ? { clearance, flushEnd } : {}) },
    metrics: { chairs: chairs.length, sideA: sides.A.length, sideB: sides.B.length, endA: sides.EA.length, endB: sides.EB.length, minPulloutM: minPullout,
      centreOffsetM, rugShortfallM: rugShortfall,
      ...(ctx.tableClearance ? { pinchedSides, minEmptyLaneM: minLane } : {}) },
    notes,
  };
}

const sum = (r: Record<string, number>) => Object.values(r).reduce((x, y) => x + y, 0);
const pose = (m: Member, x: number, z: number, rotationY: number): PlacedItem => ({ ...m.item, origin: 'AI', position: { x, y: 0, z }, rotationY: wrap(rotationY) });

function patterns(n: number, kmax: number): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (let nA = 0; nA <= kmax; nA++) for (let nB = 0; nB <= kmax; nB++) for (let eA = 0; eA <= 1; eA++) for (let eB = 0; eB <= 1; eB++) {
    if (nA + nB + eA + eB !== n) continue;
    if (!((Math.abs(nA - nB) <= 1 && eA === eB) || nA === 0 || nB === 0)) continue;
    out.push([nA, nB, eA, eB]);
  }
  return out;
}

/** Table, chairs (and the rug when it fits the room) of one proposal. */
/**
 * Table, chairs (and the rug when it fits the room) of one proposal. `pulledOut` (Phase 3 owner decision 4): every chair at the
 * conservative pulled-out pose (`chairFrontOffsetM.pulledOutTarget`) whatever the tuck geometry permits. `tucked` = some chair of the
 * default proposal stands closer than that pose (so a pulled-out variant differs from it).
 */
function materialise(ctx: Ctx, c: Vec2, theta: number, pattern: readonly [number, number, number, number], rugTurn: 0 | 1, pulledOut = false): { table: PlacedItem; chairs: PlacedItem[]; rug?: PlacedItem; tucked: boolean } {
  const [nA, nB, eA, eB] = pattern;
  const a = ctx.table.dims.width / 2, b = ctx.table.dims.depth / 2;
  const table = pose(ctx.table, c[0], c[1], theta);
  const chairs: PlacedItem[] = [];
  let k = 0;
  const place = (u: number, v: number, turn: number) => {
    const m = ctx.chairs[k++]!;
    const p = toWorld(c, theta, u, v);
    chairs.push(pose(m, p[0], p[1], theta + turn));
  };
  // D3: centre distance outside the edge = depth / 2 + the default front offset at this position along the side (`sideHalf`, `along`).
  const tucks = (m: Member) => productKind(m.dims, 'FLOOR') === 'chair' && productKind(ctx.table.dims, 'FLOOR') === 'table';
  let tucked = false;
  const reach = (m: Member, sideHalf: number, along: number) => {
    const front = pulledOut ? DS.dining.chairFrontOffsetM.pulledOutTarget : diningChairFrontTargetM({
      tucks: tucks(m), chairDepthM: m.dims.depth, tableHeightM: ctx.table.dims.height, lateralSlackM: sideHalf - (Math.abs(along) + m.dims.width / 2) });
    return m.dims.depth / 2 + front;
  };
  const maxW = Math.max(...ctx.chairs.map((m) => m.dims.width));
  // A side is a neat row: it tucks only when every chair of it may, else the whole row stands pulled out.
  const spread = (count: number, sign: number, turn: number) => {
    const us = Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * Math.max(ctx.table.dims.width / count, maxW + DS.dining.chairSpacingExtraM));
    const members = us.map((_, i) => ctx.chairs[k + i]!);
    const row = members.every((m, i) => reach(m, a, us[i]!) - m.dims.depth / 2 < DS.dining.chairFrontOffsetM.pulledOutTarget);
    if (row && count > 0 && !pulledOut) tucked = true;
    us.forEach((u, i) => {
      const m = members[i]!;
      place(u, sign * (b + (row ? reach(m, a, u) : m.dims.depth / 2 + DS.dining.chairFrontOffsetM.pulledOutTarget)), turn);
    });
  };
  spread(nA, -1, 0);
  spread(nB, 1, Math.PI);
  const end = (m: Member) => {
    const r = reach(m, b, 0);
    if (r - m.dims.depth / 2 < DS.dining.chairFrontOffsetM.pulledOutTarget - 1e-9) tucked = true;
    return r;
  };
  if (eA) place(-(a + end(ctx.chairs[k]!)), 0, Math.PI / 2);
  if (eB) place(a + end(ctx.chairs[k]!), 0, -Math.PI / 2);
  let rug: PlacedItem | undefined;
  if (ctx.rug) {
    const candidate = pose(ctx.rug, c[0], c[1], theta + (rugTurn ? Math.PI / 2 : 0));
    if (footprintInsidePolygon(ctx.shapeOf(candidate), ctx.polygon)) rug = candidate;
  }
  return { table, chairs, ...(rug ? { rug } : {}), tucked };
}

interface Pooled {
  score: number; tie: number; table: PlacedItem; chairs: PlacedItem[]; rug?: PlacedItem; scored: Scored;
  /** Phase 3 owner decision 4: the same proposal with every chair pulled out, tried when this (tucked) one fails validation. */
  pulledOut?: () => ReturnType<typeof materialise>;
  /** This entry IS the pulled-out fallback of a tucked proposal that failed (note `PULLED_OUT_FALLBACK`). */
  fallback?: true;
}

export function diningArchetypesWithReasons(input: LayoutInput, options: DiningOptions = {}): DiningGeneration {
  const prepared = prepare(input, options);
  const rejected: Record<string, number> = {};
  const count = (reason: string) => { rejected[reason] = (rejected[reason] ?? 0) + 1; };
  if (!prepared.ctx) return { candidates: [], reasons: prepared.reasons, rejected, proposals: 0 };
  const ctx = prepared.ctx, limit = options.limit ?? 16;
  const tableNow: Vec2 = [ctx.table.item.position.x, ctx.table.item.position.z];
  const maxW = Math.max(...ctx.chairs.map((m) => m.dims.width));
  const kmax = Math.max(1, Math.floor(ctx.table.dims.width / (maxW + DS.dining.chairSpacingExtraM)));
  const pats = patterns(ctx.chairs.length, kmax);
  const a = ctx.table.dims.width / 2, b = ctx.table.dims.depth / 2;
  let proposals = 0;
  const pool: Pooled[] = [];
  /** The cheap pool checks of one proposal: the scored proposal, or the rejection reason. */
  const screen = (g: { table: PlacedItem; chairs: PlacedItem[]; rug?: PlacedItem }): Scored | string => {
    const members = [g.table, ...g.chairs, ...(g.rug ? [g.rug] : [])];
    if (!ctx.fits(members)) return 'outsideOrBlocked';
    if (options.candidateAllowed && !options.candidateAllowed(members)) return 'kitchenWorkZone';
    return scoreDining(ctx, g.table, g.chairs, g.rug);
  };
  for (const theta of [0, Math.PI / 2]) {
    const hx = theta === 0 ? a : b, hz = theta === 0 ? b : a;
    // Grid centres plus spots flush (3 cm) to each room edge of the bounding box (axis-aligned rooms; others filter by `fits`).
    const xs: number[] = [], zs: number[] = [];
    for (let x = ctx.box.minX + hx; x <= ctx.box.maxX - hx + 1e-9; x += GRID) xs.push(x);
    for (let z = ctx.box.minZ + hz; z <= ctx.box.maxZ - hz + 1e-9; z += GRID) zs.push(z);
    xs.push(ctx.box.minX + hx + 0.03, ctx.box.maxX - hx - 0.03);
    zs.push(ctx.box.minZ + hz + 0.03, ctx.box.maxZ - hz - 0.03);
    for (const x of xs) for (const z of zs) {
      for (const pattern of pats) for (const rugTurn of (ctx.rug ? [0, 1] : [0]) as (0 | 1)[]) {
        const { tucked, ...g } = materialise(ctx, [x, z], theta, pattern, rugTurn);
        const tie = Math.hypot(x - tableNow[0], z - tableNow[1]);
        const first = screen(g);
        if (typeof first === 'string') {
          count(first);
          // Phase 3 owner decision 4: a rejected tucked proposal falls back to the same proposal with every chair pulled out.
          if (!tucked) continue;
          const { tucked: _t, ...p } = materialise(ctx, [x, z], theta, pattern, rugTurn, true);
          const second = screen(p);
          if (typeof second === 'string') continue;
          proposals++;
          pool.push({ score: sum(second.costs), tie, ...p, scored: second, fallback: true });
          continue;
        }
        proposals++;
        pool.push({ score: sum(first.costs), tie, ...g, scored: first,
          ...(tucked ? { pulledOut: () => materialise(ctx, [x, z], theta, pattern, rugTurn, true) } : {}) });
      }
    }
  }
  pool.sort((p, q) => p.score - q.score || p.tie - q.tie);
  const caches = ctx.grids.map(() => new Map<Vec2[], Int32Array>());
  const accepted: DiningCandidate[] = [];
  let validations = 0, challenges = 0;
  const near = (p: Pooled, q: DiningCandidate) => {
    const t = q.items.find((i) => i.id === ctx.table.id)!;
    return Math.hypot(p.table.position.x - t.position.x, p.table.position.z - t.position.z) <= 0.6 && Math.abs(Math.sin(p.table.rotationY - t.rotationY)) < 0.1
      && p.chairs.every((ch) => { const o = q.items.find((i) => i.id === ch.id); return !!o && Math.hypot(ch.position.x - o.position.x, ch.position.z - o.position.z) <= 0.6; });
  };
  for (const entry of pool) {
    if (accepted.length === limit || validations > 12 * limit) break;
    // Diversity: one candidate per 0.6 m cluster. The pool score is a lower bound of the final score (path >= 0, servingPath >= servingLb),
    // so an entry is skipped only when a nearby accepted candidate already scores no worse than that bound; otherwise it is validated and,
    // if it ends better, replaces its neighbours (AI-31: a narrow-walkway neighbour used to hide a better pose of the same cluster).
    const nearBy = accepted.filter((q) => near(entry, q));
    if (nearBy.some((q) => q.score <= entry.score + 1e-9)) continue;
    // A cluster challenger has its own budget, so one cluster cannot starve the search for other clusters.
    if (nearBy.length) { if (challenges >= 4 * limit) continue; challenges++; } else validations++;
    const validates = (e: Pooled): number | string => {
      const items = [e.table, ...e.chairs, ...(e.rug ? [e.rug] : [])];
      const width = pathWidth(ctx, items, caches);
      if (width === undefined) return 'walkway';
      if (!validateScene(input.room, { ...input.scene, items: [...ctx.fixed, ...items] }, input.products, { skipWalkway: true }).ok) return 'validateScene';
      return width;
    };
    let checked = validates(entry);
    if (typeof checked === 'string') {
      count(checked);
      // Phase 3 owner decision 4: the tucked proposal failed validation; try the same proposal with every chair pulled out.
      const pulled = entry.pulledOut?.();
      const scoredPulled = pulled ? screen(pulled) : 'none';
      if (!pulled || typeof scoredPulled === 'string') continue;
      const { tucked: _t, ...p } = pulled;
      Object.assign(entry, { ...p, scored: scoredPulled, score: sum(scoredPulled.costs), fallback: true as const });
      checked = validates(entry);
      if (typeof checked === 'string') continue;
    }
    const width = checked;
    const items = [entry.table, ...entry.chairs, ...(entry.rug ? [entry.rug] : [])];
    const path = (0.9 - width) * 10;
    const { servingLb, ...base } = entry.scored.costs;
    const costs: Record<string, number> = { ...base, path };
    let metrics = entry.scored.metrics;
    if (ctx.serving) {
      costs.servingPath = ctx.serving.cost([...ctx.fixed, ...items]);
      metrics = { ...metrics, servingLowerBound: servingLb ?? 0 };
    }
    let wall = 0, best = Infinity;
    ctx.walls.forEach((w, index) => {
      const t = Math.max(0, Math.min(w.length, (entry.table.position.x - w.start[0]) * w.dir[0] + (entry.table.position.z - w.start[1]) * w.dir[1]));
      const d = Math.hypot(entry.table.position.x - (w.start[0] + w.dir[0] * t), entry.table.position.z - (w.start[1] + w.dir[1] * t));
      if (d < best) { best = d; wall = index; }
    });
    const score = sum(costs);
    if (nearBy.some((q) => q.score <= score + 1e-9)) continue;
    for (const q of nearBy) accepted.splice(accepted.indexOf(q), 1);
    accepted.push({ archetype: entry.scored.notes.includes('TABLE_AGAINST_WALL') ? 'against-wall' : 'centred', items, wallIndex: wall, walkwayWidthM: width, costs, score,
      metrics, notes: entry.fallback ? [...entry.scored.notes, 'PULLED_OUT_FALLBACK'] : entry.scored.notes, movementTie: entry.tie });
  }
  accepted.sort((p, q) => p.score - q.score || p.movementTie - q.movementTie);
  if (!accepted.length) return { candidates: [], reasons: ['NO_FEASIBLE_CANDIDATE'], rejected, proposals };
  return { candidates: accepted, reasons: [], rejected, proposals };
}

/** Score an arbitrary layout (the existing one) with the same cost, walkway raster and validator; reports its rank among `candidates`. */
export function evaluateDiningLayout(input: LayoutInput, items: PlacedItem[], candidates?: DiningCandidate[], options: DiningOptions = {}): DiningLayoutEvaluation | null {
  const byId = new Map(items.map((i) => [i.id, i]));
  const judged: LayoutInput = { ...input, scene: { ...input.scene, items: input.scene.items.map((i) => byId.get(i.id) ?? i) } };
  const prepared = prepare(judged, options);
  if (!prepared.ctx) return null;
  const ctx = prepared.ctx;
  const table = byId.get(ctx.table.id), chairs = ctx.chairs.map((m) => byId.get(m.id));
  if (!table || chairs.some((c) => !c)) return null;
  const rug = ctx.rug ? byId.get(ctx.rug.id) : undefined;
  const scored = scoreDining(ctx, table, chairs as PlacedItem[], rug);
  const moving = [table, ...(chairs as PlacedItem[]), ...(rug ? [rug] : [])];
  const width = pathWidth(ctx, moving, ctx.grids.map(() => new Map()));
  const blocked = typeof scored === 'string';
  const costs: Record<string, number> = blocked ? { pullout: 9 } : { ...scored.costs, path: width === undefined ? 9 : (0.9 - width) * 10 };
  if (!blocked && ctx.serving) {
    delete costs.servingLb;
    costs.servingPath = ctx.serving.cost([...ctx.fixed, ...moving]);
  }
  const score = sum(costs);
  const list = candidates ?? diningArchetypesWithReasons(input, options).candidates;
  const better = list.filter((c) => c.score < score - 1e-9).length;
  return {
    valid: !blocked && width !== undefined && (options.candidateAllowed?.(moving) ?? true)
      && validateScene(input.room, { ...input.scene, items: [...ctx.fixed, ...moving] }, input.products, { skipWalkway: true }).ok,
    score, costs, metrics: blocked ? {} : scored.metrics, archetype: !blocked && scored.notes.includes('TABLE_AGAINST_WALL') ? 'against-wall' : 'centred',
    walkwayWidthM: width ?? 0, notes: blocked ? [scored] : scored.notes, rank: better < list.length ? better + 1 : null, distinctCandidates: list.length,
  };
}
