import type { SceneDocument, Vec2 } from '@keyif/scene-schema';
import { distancePointToSegment } from '../geometry';
import { pointInPolygon, wallsOf } from '../polygon';
import { footprintOf, productKind, type ProductDims } from '../validation';
import { detectGroups, ROLE_ORDER, type GroupRole } from './groups';
import { BAR_STOOLS, layoutKinds, type LayoutKind } from './kinds';
import { POPULATION_SETS } from './graph/registry';
import type { LayoutRelation, LayoutRelations } from './relations';
import type { LayoutInput } from './types';
import { DESIGN_STANDARDS as DS, degToRad, diningChairFrontTargetM, diningTuckLimitM } from './designStandards';

/**
 * AI-07 E9b (spec 3.2): the functional position of an item towards the item it faces, used only when the model gave the item no
 * positional field. `seat`: a seat around a table or desk (any edge, front first). `front`: in front of the target (its local +Z).
 * `ring`: around the target at an edge gap (an armchair or pouf at a coffee table). `focal`: a TV unit on the wall the seat faces,
 * on the seat's axis (the inverted R1b rule: the larger seat is placed first). `flank` (AI-19 G): a secondary seat facing the same TV
 * as a larger main seat, beside the main seat's ends (target: the main seat).
 */
export type PairRule = 'seat' | 'front' | 'ring' | 'focal' | 'flank';

export interface EffectivePair {
  rule: PairRule;
  /** The item this one is positioned against (its `facing` target, or for `focal` the seat that faces it). */
  target: string;
  /** Distance from the target's edge to this item's centre (unused by `focal`). */
  offsetM: number;
  /** Shared slot layout for the requested chairs of a dining table. */
  diningSeats?: { count: number; pitchM: number };
  /**
   * Owner decision 2026-12-01 (D3): set on a tucking seat whose default pose is partially tucked (`offsetM` = the tucked centre offset).
   * A slot where the chair's width does not lie `dining.tuck.legInsetM` inside its side's ends falls back to this pulled-out centre
   * offset (`pairGeometry`), and the residual accepts both poses (pulled out stays a supported alternative). `deepOffsetM`: the centre
   * offset at the geometric tuck limit (`diningTuckLimitM`); each default slot is followed by its deep variant (a fallback for a tight room).
   */
  tuck?: { pulledOffsetM: number; deepOffsetM?: number };
}

/**
 * Owner decision 2026-12-01 (D3): the solver's seat pair of a seat `own` at a table `table`. A tucking chair (validator kinds chair +
 * table) stands at the shared default front offset (`diningChairFrontTargetM`: partially tucked when the geometry permits, else pulled
 * out), measured as `DESIGN_STANDARDS.dining.chairFrontOffsetM`; `offsetM` is the centre's distance outside the table edge, so it is
 * depth / 2 + that offset. Any other seat keeps its front edge `solidSeatGap` from the table. Shared by the solver defaults, cohesion,
 * the quality gate and the API guard (via `diningChairFacingRad`).
 */
export function diningSeatPair(own: ProductDims, table: ProductDims, target: string): EffectivePair {
  if (productKind(own, 'FLOOR') !== 'chair' || productKind(table, 'FLOOR') !== 'table') {
    return { rule: 'seat', target, offsetM: own.depth / 2 + PAIR_OFFSETS.solidSeatGap };
  }
  const geometry = { tucks: true, chairDepthM: own.depth, tableHeightM: table.height };
  const front = diningChairFrontTargetM(geometry), limit = diningTuckLimitM(geometry);
  const pulled = DS.dining.chairFrontOffsetM.pulledOutTarget;
  return { rule: 'seat', target, offsetM: own.depth / 2 + front,
    ...(front < pulled ? { tuck: { pulledOffsetM: own.depth / 2 + pulled, deepOffsetM: own.depth / 2 - limit } } : {}) };
}

/**
 * AI-07 E9c switches for the group rules that reinterpret a model field. All are easy to flip and covered by tests.
 * - `reseatBesideChains` (owner decision 5, accepted 2026-10-31: on): a dining/desk seat the model chained with `beside` (to its
 *   table or to another seat of that table) is re-seated around the table. Narrow: bar stools never, and only chains whose
 *   `beside` links reach the table. Off gives slots only to seats without a positional field.
 * - `zoneCentreYields`: a group member whose only positional field is `centeredOn` a zone keeps that zone as a constraint (a
 *   `violation` outside it) but takes its group position inside it instead of the zone's centre.
 * - `seatZoneYields`: model zones yield to table slots for dining chairs.
 * - `armchairBesideYields` (on): in a seating group with a coffee table, an armchair whose only positional field is `beside` the
 *   sofa takes its group position (around the coffee table, facing it). A literal `beside` left the armchair in the sofa's row facing
 *   the same way (live eval: cohesion armchair 1/4 before, 3/4 after).
 */
export interface GroupOptions {
  reseatBesideChains: boolean;
  zoneCentreYields: boolean;
  seatZoneYields: boolean;
  armchairBesideYields: boolean;
}
export const GROUP_OPTIONS: Readonly<GroupOptions> = Object.freeze({
  reseatBesideChains: true,
  zoneCentreYields: true,
  seatZoneYields: true,
  armchairBesideYields: true,
});

/**
 * A relation as the solver uses it (spec 3.4): the model relation plus code defaults that only fill absent fields. Built per solve,
 * never written back to the input, never part of a model schema. `source: 'default'` marks an item whose placement intent came
 * from code (the wall default), so the facing post-pass and the metrics can tell it apart.
 */
export interface EffectiveRelation extends LayoutRelation {
  source?: 'default';
  /** E9b.3: against the best free wall (any wall; back to it), free floor when no wall fits. */
  wallDefault?: true;
  /** E9b.4: the kind-pair position (spec 3.2), applied while `pair.target` is placed. */
  pair?: EffectivePair;
  /** E9b.4a: an order-only edge. The ready order prefers `after` first; never a dependency, never a failure reason. */
  after?: string;
  /** E9c: more order-only edges (a rug waits for its sofa and its coffee table); same semantics as `after`. */
  waits?: string[];
  /** E9c: the functional group (spec E9c.1) this request belongs to; the anchor has `order` 0, members their role order. */
  group?: { anchor: string; order: number; role?: GroupRole };
  /** E9c: the group filled a default field (coffee table position, rug, nightstand side, seat slot, pendant). */
  groupDefault?: true;
  /** The group reduced a zone centre to a constraint or dropped a dining chair's zone to use its table slot. */
  relaxedZone?: true;
  /**
   * AI-07 E9 no-loss retry: this item took the room of items named on its wall. On that named wall its side-on poses come first
   * and are not a `violation` (E9b.1 keeps them as a fallback), so it leaves the wall length to them. Never set by the model.
   */
  relaxWallPose?: true;
  /**
   * AI-14 F9b: a TV unit the model put `against` a wall, paired by `facing` (either way) with a seat that has a position of its own.
   * Its wall samples start at, and its residual measures the distance to, the point of that wall the seat looks at (`aimAlong`);
   * an order-only edge lets the seat go first unless the seat is deferred. Never a model field, never overrides one.
   */
  aim?: string;
  /**
   * AI-14 follow-up 1: the seat side of `aim`. While its TV unit is not placed yet (the seat goes first), the seat turns towards
   * this wall (the TV's named wall): its relation angle and its `facing` key aim at the seat's projection onto it (`wallFacePoint`).
   * Once the TV is placed, the ordinary `facing` towards it applies. Never a model field.
   */
  faceWall?: number;
  /**
   * AI-18 F3: an armchair of a seating group with a coffee table, whose relation has no `facing`, never turns its back (> 90°) to
   * this coffee table: a `violation` key in `candidateScore` and one candidate angle, the quarter turn of its neighbour's rotation
   * closest to facing the table (`candidates.ts`); no `facing` key, no exact angle, no order edge, no post-pass rotation (a real
   * `facing` default swung a c15 armchair into the walkway). Set for model-positioned armchairs too, but not for a member whose
   * model zone does not overlap its anchor's (E9c keeps those out of the group defaults). Inert while the coffee table is not placed
   * yet (no order edge: an armchair placed before its coffee table, e.g. one with its own zone, is not covered). Not applied with
   * `relaxWallPose` or when it equals `facing` (`f3Target`). Never a model field.
   */
  notAwayFrom?: string;
}

/** Spec 3.2 offsets (metres). */
export const PAIR_OFFSETS = Object.freeze({
  /** A solid seat keeps this gap between its front edge and the table. */
  solidSeatGap: 0.05,
  /** Coffee table in front of a sofa, armchair or pouf around a coffee table: edge gap. */
  coffeeGap: DS.coffeeTable.gapM.target,
  /** Any other `facing` without a position: the item's centre this far in front of the target's front edge. */
  frontGap: 1.0,
  /**
   * Seating facing a TV unit the model placed: edge gap, inside the spec 3.2 viewing band of 1.5-3.5 m (review finding 2). The legacy
   * fixed solver band (`DESIGN_STANDARDS.tvViewing.solverBandM`, owner decision 2026-12-01 D4 keeps it for the solver heuristics).
   */
  viewGap: DS.tvViewing.solverBandM.target,
  /** Pitch of the seat positions tried along a table edge. */
  seatPitch: DS.dining.seatPitchM,
  /** AI-19 G: the gap between a flanking secondary seat and its main seat. */
  flankGap: 0.3,
  /** E9c: how far a default seating rug reaches past the coffee table (or the coffee-table gap). */
  rugMargin: DS.rug.solverMarginM,
  /** E9c: a default nightstand's gap to the bed's side. */
  nightstandGap: DS.bed.nightstandGapM.target,
});

/**
 * AI-16 B (rev 2 item 1): the solver's seat-TV viewing band with its 0.1 m tolerance, used by `focal`, `aimAlong` and the living-pair
 * check (livingPair.ts). Owner decision 2026-12-01 (D4): the quality judgements (gate, guard, cohesion, generator) use the screen-size-aware
 * `tvViewingDistance`; this band stays the legacy fixed `DESIGN_STANDARDS.tvViewing.solverBandM` because here it only decides which wall
 * can carry a TV and where a free TV stands, before the pair knows the TV product (see designStandards.ts C1).
 */
export const VIEWING_BAND = Object.freeze({
  minM: DS.tvViewing.solverBandM.floor[0],
  maxM: DS.tvViewing.solverBandM.floor[1],
  toleranceM: DS.tvViewing.solverBandM.toleranceM,
});

/**
 * AI-18 (rev 2 item 2): the seat-TV viewing angle, the TV's centre within 30° of the seat's front. One constant for the
 * `groupCohesion` focal predicate (`COHESION_LIMITS.focalAngleRad`), the API pair check (`viewingOf`) and the solver's F1
 * facing violation (`candidateScore`).
 */
export const VIEWING_ANGLE_RAD = degToRad(DS.tvViewing.angleDeg.floor);

/** Table order of the kind pairs (spec 3.2), used to break a mutual pair: the earlier row waits. */
const RULE_RANK: Record<string, number> = { seat: 0, coffee: 1, ring: 2, focal: 3, front: 4, flank: 5 };

// AI-33 B2: role registry populations (graph/registry.ts; parity pinned in graph/roles.parity.test.ts).
const ARMCHAIRS = POPULATION_SETS.seatingMember;
/** AI-19 G: sofas are never flanking seats. */
const SOFA_SLUGS = POPULATION_SETS.sofa;
const COFFEE_TABLES = POPULATION_SETS.coffee;

/** Positional fields: an item with none of them is placed by the solver's free search. */
export const hasPositionalField = (r: LayoutRelation | undefined): boolean =>
  !!r &&
  [r.against, r.centeredOn, r.beside, r.under, r.onWindow, r.above, r.onSurface].some(
    (v) => v !== undefined,
  );

/** Items a relation is positioned relative to (`itemReferences` without the order-only `facing`). */
const positionalItemRefs = (r: LayoutRelation): string[] =>
  [r.onSurface, r.above, r.beside?.itemId, ...(r.under ?? []), r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined]
    .filter((id): id is string => id !== undefined);

interface Described {
  dims: ProductDims;
  anchor: LayoutInput['requests'][number]['anchor'];
  kinds: LayoutKind[];
  slug: string;
}

/** The named wall of a relation (`against`, else `centeredOn` wall). */
export const namedWallOf = (r: LayoutRelation): number | undefined =>
  r.against?.wallIndex ?? (r.centeredOn?.type === 'wall' ? r.centeredOn.wallIndex : undefined);

/** The centre of a perimeter window, in metres along its own wall. */
export function centeredOpening(input: LayoutInput, target: LayoutRelation['centeredOn']) {
  if (target?.type !== 'opening') return undefined;
  const opening = input.room.openings.find((o) => o.id === target.openingId && o.type === 'WINDOW');
  const wall = opening && wallsOf(input.room.floorPolygon)[opening.wallIndex];
  if (opening && wall) return { opening, wall, along: opening.offset + opening.width / 2 };
}

/**
 * Spec 3.4: the effective relation of every request. Defaults fill only absent fields and never touch a model field: the wall
 * default (E9b.3) for a FLOOR wall-hugging or bed item without a positional field, and the kind-pair position plus an order-only
 * edge (E9b.4) for an item without a positional field that faces a target. Neither adds a dependency, so neither can close a
 * dependency cycle or fail `layoutRelationErrors`.
 */
export function effectiveRelations(
  input: LayoutInput,
  relations: LayoutRelations,
  options: GroupOptions = GROUP_OPTIONS,
): Map<string, EffectiveRelation> {
  const requests = new Map(input.requests.map((r) => [r.itemId, r]));
  const sceneItems = new Map(input.scene.items.map((i) => [i.id, i]));
  const describe = (id: string): Described | undefined => {
    const owner = requests.get(id) ?? sceneItems.get(id);
    const dims = owner && input.products.get(owner.productId);
    if (!owner || !dims) return undefined;
    return {
      dims,
      anchor: owner.anchor,
      kinds: layoutKinds(dims, owner.anchor),
      slug: dims.categorySlug ?? '',
    };
  };
  const out = new Map<string, EffectiveRelation>();
  const rank = new Map<string, number>();
  for (const relation of relations.items) out.set(relation.item, { ...relation });
  const free = (r: LayoutRelation) => {
    const request = requests.get(r.item);
    return request?.anchor === 'FLOOR' && !hasPositionalField(r);
  };
  const isSeat = (d: Described) =>
    d.kinds.includes('tuckingSeat') ||
    d.kinds.includes('solidSeat') ||
    productKind(d.dims, d.anchor) === 'chair';
  const isFocal = (d: Described) => d.kinds.includes('focal');
  const isSeating = (d: Described) => d.kinds.includes('seating');
  const area = (d: Described) => d.dims.width * d.dims.depth;

  for (const relation of relations.items) {
    if (!free(relation)) continue;
    const own = describe(relation.item);
    if (!own || productKind(own.dims, 'FLOOR') === 'rug') continue;
    const effective = out.get(relation.item)!;
    const wallKind = own.kinds.includes('wallHugging') || own.kinds.includes('bed');
    if (wallKind || isFocal(own)) {
      effective.wallDefault = true;
      effective.source = 'default';
    }
    const target = relation.facing === undefined ? undefined : describe(relation.facing);
    if (!target || target.anchor !== 'FLOOR' || productKind(target.dims, 'FLOOR') === 'rug')
      continue;
    let pair: EffectivePair | undefined;
    let ruleRank = RULE_RANK.front!;
    const id = relation.facing!;
    if (isSeat(own) && target.kinds.includes('table')) {
      pair = diningSeatPair(own.dims, target.dims, id);
      ruleRank = RULE_RANK.seat!;
    } else if (COFFEE_TABLES.has(own.slug) && isSeating(target)) {
      pair = { rule: 'front', target: id, offsetM: PAIR_OFFSETS.coffeeGap + own.dims.depth / 2 };
      ruleRank = RULE_RANK.coffee!;
    } else if (ARMCHAIRS.has(own.slug) && COFFEE_TABLES.has(target.slug)) {
      pair = { rule: 'ring', target: id, offsetM: PAIR_OFFSETS.coffeeGap + own.dims.depth / 2 };
      ruleRank = RULE_RANK.ring!;
    } else if (isFocal(own) && isSeating(target)) {
      pair = { rule: 'focal', target: id, offsetM: 0 };
      ruleRank = RULE_RANK.focal!;
    } else if (isSeating(own) && isFocal(target)) {
      // A free TV unit is placed relative to the seat instead (R1b, below); a placed one sets the viewing distance.
      const targetRelation = out.get(id);
      if (targetRelation && free(targetRelation)) continue;
      pair = { rule: 'front', target: id, offsetM: PAIR_OFFSETS.viewGap + own.dims.depth / 2 };
      ruleRank = RULE_RANK.focal!;
    } else if (!wallKind && !isFocal(own) && !isSeating(target) && area(own) <= area(target)) {
      // A larger item never waits for a smaller one (R1); seating facing a TV is the inverted rule below.
      pair = { rule: 'front', target: id, offsetM: PAIR_OFFSETS.frontGap };
    }
    if (!pair) continue;
    effective.pair = pair;
    rank.set(relation.item, ruleRank);
    if (requests.has(id)) effective.after = id;
  }

  groupDefaults(input, relations, out, describe, options);

  // R1b: seating that faces a TV unit without a position puts the TV on the wall the seat faces (the seat, larger, goes first).
  // Several seats facing one TV: the largest footprint, then the smaller id, wins, whatever order the model listed them in.
  const seatsFirst = [...relations.items].sort((a, b) => {
    const da = describe(a.item),
      db = describe(b.item);
    const delta = (db ? area(db) : 0) - (da ? area(da) : 0);
    return Math.abs(delta) > 1e-12 ? delta : a.item < b.item ? -1 : a.item > b.item ? 1 : 0;
  });
  for (const relation of seatsFirst) {
    if (relation.facing === undefined) continue;
    const seat = describe(relation.item);
    const focal = out.get(relation.facing);
    const focalInfo = describe(relation.facing);
    if (!seat || !isSeating(seat) || !focal || !focalInfo || !isFocal(focalInfo)) continue;
    if (!free(focal) || focal.pair) continue;
    focal.pair = { rule: 'focal', target: relation.item, offsetM: 0 };
    focal.after = relation.item;
    rank.set(focal.item, RULE_RANK.focal!);
  }

  // AI-14 F9b (R1b extended): a TV unit against a named wall with a positioned seat it faces, or that faces it. The largest seat
  // wins (`seatsFirst`); a wall or opening centre already fixes the position along the wall.
  for (const relation of seatsFirst) {
    const own = describe(relation.item);
    if (!own) continue;
    const partner = relation.facing;
    let seatId: string | undefined, focalId: string | undefined;
    if (isSeating(own) && partner !== undefined) [seatId, focalId] = [relation.item, partner];
    else if (isFocal(own) && partner !== undefined) [seatId, focalId] = [partner, relation.item];
    if (seatId === undefined || focalId === undefined) continue;
    const seatInfo = describe(seatId),
      focalInfo = describe(focalId);
    const focal = out.get(focalId);
    if (!seatInfo || !focalInfo || !isSeating(seatInfo) || !isFocal(focalInfo) || focalInfo.anchor !== 'FLOOR') continue;
    if (!focal || focal.aim !== undefined || focal.pair || focal.against === undefined ||
      focal.centeredOn?.type === 'wall' || focal.centeredOn?.type === 'opening')
      continue;
    // The seat must have a position of its own: a fixed scene item, or a request with a positional field (a free seat already
    // follows the TV through the `front` pair above).
    const seatRelation = out.get(seatId);
    if (requests.has(seatId) ? !hasPositionalField(seatRelation) : !sceneItems.has(seatId)) continue;
    // Review nit: a seat positioned relative to the TV itself (beside it, centred on it, ...) depends on the TV; an aim edge back
    // would close an order cycle that only the solver's global `ignoreOrder` round could break.
    if (seatRelation && positionalItemRefs(seatRelation).includes(focalId)) continue;
    focal.aim = seatId;
    if (seatRelation && requests.has(seatId)) seatRelation.faceWall = focal.against.wallIndex;
  }

  // AI-19 G (rev 3): several seats facing one TV compete for its single `front` point. The main seat (largest footprint, then the
  // smaller id: the `seatsFirst` order R1b aims a free TV at) keeps its position rule; every other seat facing that TV with no
  // positional field whose pair is the E9b `front` pair towards it (or none: the TV is free) flanks the main seat instead, beside
  // its ends, and waits (order only) for it. Ring defaults and model positions are untouched.
  for (const relation of seatsFirst) {
    const focalInfo = describe(relation.item);
    if (!focalInfo || !isFocal(focalInfo)) continue;
    const tv = relation.item;
    const seats = seatsFirst
      .filter((r) => {
        const d = describe(r.item);
        return d && isSeating(d) && d.anchor === 'FLOOR' && (r.facing === tv || relation.facing === r.item);
      })
      .map((r) => r.item);
    const main = seats[0];
    if (main === undefined) continue;
    const mainRelation = out.get(main);
    for (const id of seats.slice(1)) {
      const e = out.get(id);
      const model = relations.items.find((r) => r.item === id);
      if (!e || !model || !free(model) || e.facing !== tv) continue;
      // A second sofa is not flanked parallel beside the first (an architect would set an L); it keeps its own rule.
      if (SOFA_SLUGS.has(describe(id)?.slug ?? '')) continue;
      if (e.pair && !(e.pair.rule === 'front' && e.pair.target === tv)) continue;
      // Never against an order or position edge from the main seat to this one (no cycle).
      if (mainRelation && (positionalItemRefs(mainRelation).includes(id) || mainRelation.after === id || (mainRelation.waits ?? []).includes(id)))
        continue;
      e.pair = { rule: 'flank', target: main, offsetM: PAIR_OFFSETS.flankGap };
      rank.set(id, RULE_RANK.flank!);
      // The only `after` such a seat can carry here is its E9b edge to the TV (the main seat waits for that TV itself).
      if (requests.has(main)) e.after = main;
      else delete e.after;
    }
  }

  // A mutual order pair: the earlier table row waits, then the larger id waits (the smaller id is placed first).
  for (const [id, effective] of [...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const other = effective.after === undefined ? undefined : out.get(effective.after);
    if (!other || other.after !== id) continue;
    const mine = rank.get(id) ?? RULE_RANK.front!,
      theirs = rank.get(other.item) ?? RULE_RANK.front!;
    const iWait = mine !== theirs ? mine < theirs : id > other.item;
    if (iWait) delete other.after;
    else delete effective.after;
  }
  return out;
}

/** Whether two zone polygons share area: a 0.1 m grid over the first one's box, any cell centre inside both (pure, bounded). */
function zonesOverlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  const xs = a.map((p) => p[0]),
    zs = a.map((p) => p[1]);
  const step = 0.1;
  const x0 = Math.min(...xs),
    z0 = Math.min(...zs);
  const nx = Math.min(400, Math.ceil((Math.max(...xs) - x0) / step)),
    nz = Math.min(400, Math.ceil((Math.max(...zs) - z0) / step));
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      const p: Vec2 = [x0 + (i + 0.5) * step, z0 + (j + 0.5) * step];
      if (pointInPolygon(p, a) && pointInPolygon(p, b)) return true;
    }
  return false;
}


/** The zone a model relation names (`centeredOn` a zone, else `zone`). */
const zoneOf = (r: LayoutRelation | undefined): string | undefined =>
  r?.centeredOn?.type === 'zone' ? r.centeredOn.zoneId : r?.zone;

/**
 * Owner decision 5 (narrowed, architect re-read): a seat's model `beside` links, followed seat to seat, reach the table anchor
 * of its group. A chain that ends at anything else (a counter, a wall item) is a row the model meant and stays.
 */
function besideChainReachesAnchor(
  start: string,
  anchor: string,
  members: readonly { id: string; role: GroupRole }[],
  relations: ReadonlyMap<string, LayoutRelation>,
): boolean {
  const seats = new Set(members.filter((m) => m.role === 'seat').map((m) => m.id));
  const seen = new Set<string>();
  for (let id: string | undefined = start; id !== undefined && !seen.has(id);) {
    seen.add(id);
    const next: string | undefined = relations.get(id)?.beside?.itemId;
    if (next === anchor) return true;
    if (next === undefined || !seats.has(next)) return false;
    id = next;
  }
  return false;
}

/** Positional fields other than `centeredOn` a zone: an item without them may yield its zone centre to its group. */
const hasPositionalBesideZone = (r: LayoutRelation): boolean =>
  [r.against, r.beside, r.under, r.onWindow, r.above, r.onSurface].some((v) => v !== undefined) ||
  (r.centeredOn !== undefined && r.centeredOn.type !== 'zone');

/**
 * AI-07 E9c.2: group defaults (spec 3.4: they fill absent fields only, add no dependency, so they can neither close a dependency
 * cycle nor fail `layoutRelationErrors`). Members of a group without a positional field get: coffee table in front of the sofa
 * (0.45 m); armchair or pouf around the coffee table (ends first), facing it; rug in front of the sofa covering the coffee
 * table and the sofa's front, or under the lower
 * two thirds of the bed; nightstand beside the bed, left then right; seat at a slot around its dining table or desk (spec 3.2
 * per `productKind`); pendant above the dining table, else the coffee table. Every member waits (order only) for what it is
 * placed against, and carries its group so the solver places it right after its anchor.
 */
function groupDefaults(
  input: LayoutInput,
  relations: LayoutRelations,
  out: Map<string, EffectiveRelation>,
  describe: (id: string) => Described | undefined,
  options: GroupOptions,
): void {
  const requestIds = new Set(input.requests.map((r) => r.itemId));
  const entities = [
    ...input.requests.map((r) => ({ id: r.itemId, productId: r.productId, anchor: r.anchor })),
    ...input.scene.items
      .filter((i) => !requestIds.has(i.id))
      .map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
  ];
  const groups = detectGroups(entities, input.products, relations.items);
  const modelRelations = new Map(relations.items.map((r) => [r.item, r]));
  const zonePolygon = (id: string | undefined) =>
    id === undefined ? undefined : relations.zones.find((z) => z.id === id)?.polygon;
  const waitFor = (e: EffectiveRelation, id: string) => {
    if (!requestIds.has(id) || id === e.item) return;
    if (e.after === undefined) e.after = id;
    else if (e.after !== id && !(e.waits ?? []).includes(id)) e.waits = [...(e.waits ?? []), id];
  };
  for (const group of groups) {
    const anchor = out.get(group.anchor);
    if (anchor) anchor.group = { anchor: group.anchor, order: 0 };
    const anchorInfo = describe(group.anchor);
    if (!anchorInfo) continue;
    const diningSeats: NonNullable<EffectivePair['diningSeats']> = { count: 0, pitchM: PAIR_OFFSETS.seatPitch };
    const seatIds = new Set(group.members.filter((m) => m.role === 'seat').map((m) => m.id));
    const coffee = group.members.find((m) => m.role === 'coffee')?.id;
    // Sides of the bed the model already gave a `beside` item.
    const takenSides = new Set(
      relations.items.flatMap((r) => (r.beside?.itemId === group.anchor ? [r.beside.side] : [])),
    );
    for (const member of group.members) {
      const e = out.get(member.id);
      if (!e) continue;
      e.group = { anchor: group.anchor, order: ROLE_ORDER[member.role], role: member.role };
      const own = describe(member.id);
      if (!own) continue;
      const diningChair =
        options.seatZoneYields && requestIds.has(member.id) && member.role === 'seat' &&
        anchorInfo.slug === 'yemek-masasi' && own.slug === 'sandalye';
      // The legacy room-wide retry can restore a chair row when it is also placing the table.
      const diningBeside =
        diningChair && (options.reseatBesideChains || !requestIds.has(group.anchor)) && e.beside !== undefined &&
        (e.beside.itemId === group.anchor || seatIds.has(e.beside.itemId));
      const diningSlot = diningChair && !hasPositionalBesideZone({ ...e, beside: diningBeside ? undefined : e.beside });
      const seatChain =
        options.reseatBesideChains &&
        member.role === 'seat' &&
        !BAR_STOOLS.has(own.slug) &&
        e.beside !== undefined &&
        [e.against, e.under, e.onWindow, e.above, e.onSurface, e.centeredOn].every(
          (v) => v === undefined,
        ) &&
        besideChainReachesAnchor(member.id, group.anchor, group.members, modelRelations);
      // An explicit zone wins (review finding 1): a member whose model zone does not overlap its anchor's model zone keeps E9b
      // behaviour (its group position could only be reached by leaving the zone). Overlapping zones (a coffee-table zone
      // inside the living zone) keep the default; the sampler then searches the member's own zone first.
      const memberZone = zonePolygon(zoneOf(modelRelations.get(member.id)));
      const anchorZone = zonePolygon(zoneOf(modelRelations.get(group.anchor)));
      if (!diningSlot && memberZone && anchorZone && !zonesOverlap(memberZone, anchorZone)) continue;
      const zoneOnly =
        options.zoneCentreYields &&
        e.centeredOn?.type === 'zone' &&
        !hasPositionalBesideZone(e) &&
        ['coffee', 'armchair', 'seat', 'rug'].includes(member.role);
      const seatingPose =
        options.armchairBesideYields &&
        group.type === 'seating' &&
        member.role === 'armchair' &&
        coffee !== undefined &&
        e.beside?.itemId === group.anchor &&
        [e.against, e.under, e.onWindow, e.above, e.onSurface, e.centeredOn].every((v) => v === undefined);
      // AI-18 F3: set before the positional `continue` below, so a model-positioned armchair (`beside` a side table) gets it too.
      if (member.role === 'armchair' && coffee !== undefined && e.facing === undefined) e.notAwayFrom = coffee;
      if (hasPositionalField(e) && !seatChain && !zoneOnly && !seatingPose && !diningSlot) continue;
      // A kind-pair position from the model's own `facing` (E9b) stays, except the generic `front` rule towards a non-group item
      // (itself a code default). Such a coffee table keeps the model's `facing` (e.g. towards a TV): harmless for a symmetric
      // table, and deliberate (S-E9c-2).
      if (
        e.pair && !diningSlot &&
        !(e.pair.rule === 'front' && e.pair.target !== group.anchor && member.role === 'coffee')
      )
        continue;
      const apply = () => {
        if (seatChain || seatingPose || diningBeside) delete e.beside;
        if (diningSlot && (e.zone !== undefined || e.centeredOn?.type === 'zone')) {
          delete e.zone;
          delete e.centeredOn;
          e.relaxedZone = true;
        } else if (zoneOnly && e.centeredOn?.type === 'zone') {
          e.zone ??= e.centeredOn.zoneId;
          delete e.centeredOn;
          e.relaxedZone = true;
        }
        e.groupDefault = true;
      };
      switch (member.role) {
        case 'coffee':
          if (anchorInfo.anchor !== 'FLOOR') break;
          apply();
          e.pair = {
            rule: 'front',
            target: group.anchor,
            offsetM: PAIR_OFFSETS.coffeeGap + own.dims.depth / 2,
          };
          e.facing ??= group.anchor;
          waitFor(e, group.anchor);
          break;
        case 'armchair':
          if (!coffee) break;
          apply();
          e.pair = {
            rule: 'ring',
            target: coffee,
            offsetM: PAIR_OFFSETS.coffeeGap + own.dims.depth / 2,
          };
          e.facing ??= coffee;
          waitFor(e, coffee);
          break;
        case 'rug':
          if (group.type === 'seating') {
            // In front of the sofa: the rug's far edge 0.1 m past the coffee table (or 0.55 m past the sofa's front without one),
            // so it covers the whole coffee table and the sofa's front legs (spec 6.1: >= 80% / >= 15%).
            const coffeeInfo = coffee ? describe(coffee) : undefined;
            const reach =
              PAIR_OFFSETS.coffeeGap +
              (coffeeInfo ? coffeeInfo.dims.depth : 0) +
              PAIR_OFFSETS.rugMargin;
            apply();
            e.pair = { rule: 'front', target: group.anchor, offsetM: reach - own.dims.depth / 2 };
            waitFor(e, group.anchor);
            if (coffee) waitFor(e, coffee);
          } else if (group.type === 'bed') {
            // Under the lower two thirds: the rug's centre a third of the bed's half length towards the foot.
            apply();
            e.pair = { rule: 'front', target: group.anchor, offsetM: -anchorInfo.dims.depth / 3 };
            waitFor(e, group.anchor);
          }
          break;
        case 'nightstand': {
          const side = (['left', 'right'] as const).find((s) => !takenSides.has(s));
          if (!side) break;
          takenSides.add(side);
          apply();
          e.beside = { itemId: group.anchor, side, gapM: PAIR_OFFSETS.nightstandGap };
          waitFor(e, group.anchor);
          break;
        }
        case 'seat': {
          apply();
          e.pair = diningSeatPair(own.dims, anchorInfo.dims, group.anchor);
          if (diningSlot) {
            diningSeats.count++;
            diningSeats.pitchM = Math.max(diningSeats.pitchM, own.dims.width);
            e.pair.diningSeats = diningSeats;
            e.facing = group.anchor;
            delete e.after;
          } else {
            e.facing ??= group.anchor;
          }
          waitFor(e, group.anchor);
          break;
        }
        case 'pendant': {
          const target = group.type === 'dining' ? group.anchor : coffee;
          if (!target || own.anchor !== 'CEILING') break;
          apply();
          e.above = target;
          waitFor(e, target);
          break;
        }
        default:
          break;
      }
    }
  }
}

/** World frame of a placed item's footprint: centre, front (+Z) and right (+X) unit vectors, half extents. */
function frameOf(input: LayoutInput, scene: SceneDocument, id: string) {
  const item = scene.items.find((entry) => entry.id === id);
  const dims = item && input.products.get(item.productId);
  if (!item || !dims) return undefined;
  const fp = footprintOf(item, dims, input.room.floorPolygon);
  const s = Math.sin(fp.rotationY),
    c = Math.cos(fp.rotationY);
  return {
    centre: [fp.cx, fp.cz] as Vec2,
    front: [s, c] as Vec2,
    right: [c, -s] as Vec2,
    hw: fp.width / 2,
    hd: fp.depth / 2,
  };
}

const at = (o: Vec2, a: Vec2, ka: number, b: Vec2, kb: number): Vec2 => [
  o[0] + a[0] * ka + b[0] * kb,
  o[1] + a[1] * ka + b[1] * kb,
];

/**
 * The kind-pair geometry of a placed target (spec 3.2): candidate points, best first, and the set the residual measures the
 * distance to (one point, or the edge segments of a ring). Undefined while the target is not placed.
 */
export function pairGeometry(
  input: LayoutInput,
  scene: SceneDocument,
  pair: EffectivePair,
  own: ProductDims,
): { points: Vec2[]; segments: Array<[Vec2, Vec2]> } | undefined {
  const t = frameOf(input, scene, pair.target);
  if (!t) return undefined;
  if (pair.rule === 'front') {
    const point = at(t.centre, t.front, t.hd + pair.offsetM, t.right, 0);
    return { points: [point], segments: [[point, point]] };
  }
  if (pair.rule === 'flank') {
    // AI-19 G: level with the main seat (backs aligned), beside its right end, then its left end.
    const back = own.depth / 2 - t.hd;
    const reach = t.hw + pair.offsetM + own.width / 2;
    const points = [at(t.centre, t.right, reach, t.front, back), at(t.centre, t.right, -reach, t.front, back)];
    return { points, segments: points.map((p): [Vec2, Vec2] => [p, p]) };
  }
  if (pair.rule === 'focal') {
    // The wall the seat faces: the nearest wall hit by the seat's forward ray whose inward side looks back at the seat. AI-16 B: a
    // hit beyond the viewing band (the TV's front more than 3.5 m from the seat's front) is not a TV wall: the TV then stands free
    // at the `viewGap` edge gap in front of the seat.
    let best: { distance: number; point: Vec2; normal: Vec2 } | undefined;
    for (const wall of wallsOf(input.room.floorPolygon)) {
      const facingBack = wall.inwardNormal[0] * t.front[0] + wall.inwardNormal[1] * t.front[1];
      if (facingBack >= -1e-9) continue;
      const distance =
        ((t.centre[0] - wall.start[0]) * wall.inwardNormal[0] +
          (t.centre[1] - wall.start[1]) * wall.inwardNormal[1]) /
        -facingBack;
      if (distance <= 0) continue;
      const hit = at(t.centre, t.front, distance, t.right, 0);
      const along = (hit[0] - wall.start[0]) * wall.dir[0] + (hit[1] - wall.start[1]) * wall.dir[1];
      if (along < -1e-6 || along > wall.length + 1e-6) continue;
      if (!best || distance < best.distance - 1e-9)
        best = { distance, point: hit, normal: wall.inwardNormal };
    }
    const bandMax = VIEWING_BAND.maxM + VIEWING_BAND.toleranceM;
    if (!best || best.distance - t.hd - own.depth > bandMax) {
      const point = at(t.centre, t.front, t.hd + PAIR_OFFSETS.viewGap + own.depth / 2, t.right, 0);
      return { points: [point], segments: [[point, point]] };
    }
    const point = at(best.point, best.normal, own.depth / 2, best.normal, 0);
    return { points: [point], segments: [[point, point]] };
  }
  // Ring: the long sides first (front before back), positions alternating sides at the seat pitch, then the ends, then the
  // half-pitch positions in between.
  const sidesAt = (off: number): Array<{ origin: Vec2; along: Vec2; half: number }> => [
    { origin: at(t.centre, t.front, t.hd + off, t.right, 0), along: t.right, half: t.hw },
    { origin: at(t.centre, t.front, -(t.hd + off), t.right, 0), along: t.right, half: t.hw },
    { origin: at(t.centre, t.right, t.hw + off, t.front, 0), along: t.front, half: t.hd },
    { origin: at(t.centre, t.right, -(t.hw + off), t.front, 0), along: t.front, half: t.hd },
  ];
  const sides = sidesAt(pair.offsetM);
  // D3 (owner decision 2026-12-01): a tucked slot whose chair width is not `legInsetM` inside the side's ends stands pulled out.
  const pulledSides = pair.tuck ? sidesAt(pair.tuck.pulledOffsetM) : undefined;
  const tucksAt = (side: (typeof sides)[number], x: number) => side.half - (Math.abs(x) + own.width / 2) >= DS.dining.tuck.legInsetM - 1e-9;
  /** `row`: the decision of a whole row (a neat row is tucked or pulled out together); else per slot. */
  const deepSides = pair.tuck?.deepOffsetM !== undefined ? sidesAt(pair.tuck.deepOffsetM) : undefined;
  let variant: 'default' | 'deep' | 'pulled' = 'default';
  const slot = (side: (typeof sides)[number], x: number, row?: boolean): Vec2 => {
    const k = sides.indexOf(side);
    const o = pulledSides && (variant === 'pulled' || !(row ?? tucksAt(side, x))) ? pulledSides[k]!
      : variant === 'deep' && deepSides ? deepSides[k]! : side;
    return at(o.origin, o.along, x, o.along, 0);
  };
  const [long, short] =
    t.hw >= t.hd - 1e-9 ? [sides.slice(0, 2), sides.slice(2)] : [sides.slice(2), sides.slice(0, 2)];
  const pitch = PAIR_OFFSETS.seatPitch;
  const along = (points: Vec2[], sides: typeof long, start: number) => {
    const half = Math.max(...sides.map((s) => s.half));
    for (let k = start; k * pitch <= half + 1e-9; k += 1)
      for (const sign of k === 0 ? [1] : [1, -1])
        for (const side of sides)
          if (k * pitch <= side.half + 1e-9)
            points.push(slot(side, sign * k * pitch));
  };
  const generate = (points: Vec2[]) => {
    if (pair.diningSeats) {
      const { count, pitchM } = pair.diningSeats;
      const half = long[0]!.half;
      const capacity = 1 + Math.floor((2 * half + 1e-9) / pitchM);
      const counts = [Math.min(capacity, Math.ceil(count / 2)), Math.min(capacity, Math.floor(count / 2))];
      // With an odd split, start on the side that has a centre slot.
      if (counts[0]! % 2 === 0 && counts[1]! % 2 === 1) counts.reverse();
      const rowSlots = (start: number) => {
        const row: number[] = [];
        for (let k = start; k * pitchM <= half + 1e-9; k++) {
          for (const sign of k === 0 ? [1] : [1, -1]) {
            row.push(sign * k * pitchM);
          }
        }
        return row;
      };
      const slots = long.map((side, i) => {
        const take = counts[i]!;
        const start = take > 0 && take % 2 === 0 ? 0.5 : 0;
        const row = rowSlots(start);
        // D3: the preferred row tucks only when every chair of it may (a neat row); spare and alternate slots decide per slot.
        const rowTucks = row.slice(0, take).every((x) => tucksAt(side, x));
        return { preferred: row.slice(0, take).map((x) => slot(side, x, rowTucks)), spare: row.slice(take).map((x) => slot(side, x)),
          alternate: rowSlots(0.5 - start).map((x) => slot(side, x)) };
      });
      for (const tier of ['preferred', 'spare', 'alternate'] as const) {
        const first = slots[0]![tier];
        const second = slots[1]![tier];
        for (let i = 0; i < Math.max(first.length, second.length); i++) {
          if (first[i]) points.push(first[i]!);
          if (second[i]) points.push(second[i]!);
        }
      }
      for (const side of short) points.push(slot(side, 0));
    } else {
      // A ring takes the ends first, leaving the sofa side open. Other seats use the long sides first.
      if (pair.rule === 'ring') for (const side of short) points.push(slot(side, 0));
      along(points, long, 0);
      if (pair.rule !== 'ring') for (const side of short) points.push(slot(side, 0));
      for (let k = 0.5; k * pitch <= Math.max(...long.map((s) => s.half)) + 1e-9; k += 1)
        for (const sign of [1, -1])
          for (const side of long)
            if (k * pitch <= side.half + 1e-9)
              points.push(slot(side, sign * k * pitch));
    }
  };
  const points: Vec2[] = [];
  generate(points);
  // D3: each tucked slot is followed by the same slot tucked to the geometric limit (`deepOffsetM`): when a tight room leaves the
  // default spot blocked, the chair tucks deeper there before the arrangement moves to another slot (a neat row is kept).
  if (pair.tuck?.deepOffsetM !== undefined && pair.tuck.deepOffsetM < pair.offsetM - 1e-9) {
    const deep: Vec2[] = [];
    variant = 'deep';
    generate(deep);
    variant = 'default';
    const merged: Vec2[] = [], seen = new Set<string>();
    const add = (p: Vec2 | undefined) => {
      const key = p && `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
      if (p && !seen.has(key!)) { seen.add(key!); merged.push(p); }
    };
    for (let i = 0; i < Math.max(points.length, deep.length); i++) { add(points[i]); add(deep[i]); }
    points.splice(0, points.length, ...merged);
  }
  // Phase 3 owner decision 4 (2026-12-02): armrests, legs and apron are unknown (the leg inset is provisional), so the conservative
  // pulled-out pose stays a candidate: after every tucked (default and deep) slot, the same slots pulled out follow, so a chair whose
  // tucked candidates all fail validation can still take the pulled-out pose instead of leaving its slot. Appended last: the tucked
  // order (and every result where a tucked slot validates) is unchanged.
  if (pulledSides) {
    const pulled: Vec2[] = [];
    variant = 'pulled';
    generate(pulled);
    variant = 'default';
    const seen = new Set(points.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`));
    for (const p of pulled) {
      const key = `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
      if (!seen.has(key)) { seen.add(key); points.push(p); }
    }
  }
  // The first four segments are the default pose (front, back, right, left: `preferredFacingAngle` reads them); with a tuck the four
  // pulled-out and the four deepest-tuck segments follow, so the residual (`pairDistance`) accepts the whole permitted band. A tucked
  // segment (default and deep, with a tuck) spans only the slots that may tuck (`tucksAt`: |x| <= half - width / 2 - legInsetM), so a
  // pulled-out end slot is not on target at a tucked offset; a side with no such slot keeps its pulled-out segment in that place.
  const segment = (s: (typeof sides)[number], half: number): [Vec2, Vec2] => [at(s.origin, s.along, -half, s.along, 0), at(s.origin, s.along, half, s.along, 0)];
  const tucked = (list: typeof sides) => list.map((s, k): [Vec2, Vec2] => {
    if (!pulledSides) return segment(s, s.half);
    const half = s.half - own.width / 2 - DS.dining.tuck.legInsetM + 1e-9;
    return half >= 0 ? segment(s, half) : segment(pulledSides[k]!, pulledSides[k]!.half);
  });
  const segments = [...tucked(sides), ...(pulledSides ?? []).map((s) => segment(s, s.half)), ...(deepSides ? tucked(deepSides) : [])];
  return { points, segments };
}

/**
 * AI-19 C (rev 2 item 3): an exact facing angle within this of a quarter turn of a room wall turns square to the room instead
 * (below `VIEWING_ANGLE_RAD`, so a snapped seat still faces its TV).
 */
export const AXIS_SNAP_RAD = degToRad(DS.alignment.axisSnapDeg);

/** AI-19 C: `angle` snapped to the nearest quarter turn of any wall direction when that is within `AXIS_SNAP_RAD`, else `angle`. */
export function axisSnapped(input: Pick<LayoutInput, 'room'>, angle: number): number {
  let best = angle,
    bestError = AXIS_SNAP_RAD + 1e-9;
  for (const wall of wallsOf(input.room.floorPolygon)) {
    const reference = Math.atan2(wall.dir[0], wall.dir[1]);
    const delta = Math.atan2(Math.sin(angle - reference), Math.cos(angle - reference));
    const snapped = reference + Math.round(delta / (Math.PI / 2)) * (Math.PI / 2);
    const error = Math.abs(Math.atan2(Math.sin(angle - snapped), Math.cos(angle - snapped)));
    if (error < bestError - 1e-9) {
      best = snapped;
      bestError = error;
    }
  }
  return best;
}

/**
 * AI-19 A (rev 2 items 3-4): the angle a FLOOR item at `point` should turn to so that it faces its `facing` target the way an
 * interior architect places it. A seat around a table (`seat`) or an armchair around a coffee table (`ring`) whose pair target is
 * its `facing` target looks along the inward normal of the nearest edge of that target (square to the table: a long-side chair
 * looks across, an end chair along the axis), ties broken long side first, front before back. Otherwise the exact angle to the
 * target's centre, snapped square to the room within `AXIS_SNAP_RAD` (AI-19 C). Undefined while the target is not placed. Used for the relation angle tried first, the `facing` tie-break key,
 * the facing post-pass and the dining-seat / armchair cohesion predicates; the AI-18 F1/F3 violations, `viewingOf` and
 * `VIEWING_ANGLE_RAD` stay on the exact angle.
 */
export function preferredFacingAngle(
  input: LayoutInput,
  scene: SceneDocument,
  relation: { facing?: string; pair?: EffectivePair },
  own: ProductDims,
  point: Vec2,
  geometry?: ReturnType<typeof pairGeometry>,
): number | undefined {
  const target = relation.facing === undefined ? undefined : scene.items.find((i) => i.id === relation.facing);
  if (!target) return undefined;
  const exact = Math.atan2(target.position.x - point[0], target.position.z - point[1]);
  const pair = relation.pair;
  if (pair?.rule === 'flank') {
    // AI-19 G: a flanking seat stands parallel to its main seat while the TV lies within the viewing angle of that, else it turns
    // towards the TV (snapped square to the room when that is close).
    const main = frameOf(input, scene, pair.target);
    if (!main) return axisSnapped(input, exact);
    const parallel = Math.atan2(main.front[0], main.front[1]);
    const off = Math.abs(Math.atan2(Math.sin(exact - parallel), Math.cos(exact - parallel)));
    return off <= VIEWING_ANGLE_RAD + 1e-9 ? parallel : axisSnapped(input, exact);
  }
  if (!pair || pair.target !== target.id || (pair.rule !== 'seat' && pair.rule !== 'ring')) return axisSnapped(input, exact);
  const t = frameOf(input, scene, pair.target);
  geometry ??= pairGeometry(input, scene, pair, own);
  if (!t || !geometry || ![4, 8, 12].includes(geometry.segments.length)) return exact;
  // `pairGeometry` segments: front, back, right, left (then, for a tuck, the same four pulled out and tucked to the limit); each side's inward normal points back at the target.
  const normals: Vec2[] = [
    [-t.front[0], -t.front[1]],
    [t.front[0], t.front[1]],
    [-t.right[0], -t.right[1]],
    [t.right[0], t.right[1]],
  ];
  const order = t.hw >= t.hd - 1e-9 ? [0, 1, 2, 3] : [2, 3, 0, 1];
  let best = order[0]!,
    bestDistance = Infinity;
  for (const k of order) {
    const [a, b] = geometry.segments[k]!;
    const d = distancePointToSegment(point, a, b);
    if (d < bestDistance - 1e-6) {
      best = k;
      bestDistance = d;
    }
  }
  const n = normals[best]!;
  return Math.atan2(n[0], n[1]);
}

/**
 * AI-14 F9b: where along `wall` a TV unit aimed at a placed seat should stand: the point the seat's forward ray hits on that wall,
 * else the seat centre projected perpendicularly onto the wall, clamped to the wall. Undefined while the seat is not placed.
 * AI-16 B: also undefined (no aim: the TV takes its ordinary wall samples) when the wall does not face back at the seat (its inward
 * normal within 60° of the seat's front reversed, dot <= -0.5), so a TV is never pulled beside the seat, or when a TV of depth
 * `tvDepth` on it would stand beyond the viewing band (edge gap above 3.5 m + tolerance).
 */
export function aimAlong(
  input: LayoutInput,
  scene: SceneDocument,
  seatId: string,
  wall: { start: Vec2; dir: Vec2; inwardNormal: Vec2; length: number },
  tvDepth = 0,
): number | undefined {
  const t = frameOf(input, scene, seatId);
  if (!t) return undefined;
  const alongOf = (p: Vec2) => (p[0] - wall.start[0]) * wall.dir[0] + (p[1] - wall.start[1]) * wall.dir[1];
  const facingBack = wall.inwardNormal[0] * t.front[0] + wall.inwardNormal[1] * t.front[1];
  if (facingBack > -0.5) return undefined;
  const distance =
    ((t.centre[0] - wall.start[0]) * wall.inwardNormal[0] + (t.centre[1] - wall.start[1]) * wall.inwardNormal[1]) / -facingBack;
  if (distance <= 0 || distance - t.hd - tvDepth > VIEWING_BAND.maxM + VIEWING_BAND.toleranceM) return undefined;
  const along = alongOf(at(t.centre, t.front, distance, t.right, 0));
  if (along >= -1e-6 && along <= wall.length + 1e-6) return along;
  return Math.max(0, Math.min(wall.length, alongOf(t.centre)));
}

/**
 * AI-14 follow-up 1: the point of `wall` a seat at `point` turns to while its TV is not placed: the perpendicular projection,
 * kept 0.5 m inside the wall's ends (or its middle on a short wall), so a seat in a corner still looks along the wall's span.
 */
export function wallFacePoint(point: Vec2, wall: { start: Vec2; dir: Vec2; length: number }): Vec2 {
  const margin = Math.min(0.5, wall.length / 2);
  const along = (point[0] - wall.start[0]) * wall.dir[0] + (point[1] - wall.start[1]) * wall.dir[1];
  const t = Math.max(margin, Math.min(wall.length - margin, along));
  return [wall.start[0] + wall.dir[0] * t, wall.start[1] + wall.dir[1] * t];
}

/** Distance from a point to the kind-pair geometry (metres). */
export function pairDistance(point: Vec2, geometry: { segments: Array<[Vec2, Vec2]> }): number {
  return Math.min(...geometry.segments.map(([a, b]) => distancePointToSegment(point, a, b)));
}
