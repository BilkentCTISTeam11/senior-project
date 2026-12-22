import {
  AnchorTypeSchema,
  RoomDocumentSchema,
  SceneDocumentSchema,
  type PlacedItem,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { z } from 'zod';
import { previousAnchorsOf } from '../anchors';
import { previousSurfaceBindingsOf } from '../surfaceBindings';
import { effectiveCapturedObjects } from '../capturedEdits';
import {
  aabbOf,
  convexPolygonsOverlap,
  footprintCorners,
  footprintInsidePolygon,
} from '../geometry';
import { withCurtainRail } from '../curtainLayers';
import { effectiveRoom } from '../effectiveRoom';
import { lightBudget, resolveFixtureLights } from '../lighting';
import { signedArea, validatePolygon, wallsOf } from '../polygon';
import { structureCorners, validateStructures } from '../structures';
import {
  footprintOf,
  isCapturedFloorObstacle,
  productKind,
  validateScene,
  type ProductDims,
  type ValidationResult,
} from '../validation';
import { createWalkwayGrid, walkwayClearance } from '../walkway';
import { layoutCandidates, type LayoutCandidate } from './candidates';
import { DESIGN_STANDARDS } from './designStandards';
import { hasImportance, importanceOf } from './importance';
import { effectiveRelations, GROUP_OPTIONS, namedWallOf, preferredFacingAngle, type EffectiveRelation, type GroupOptions } from './effective';
import {
  dependenciesOf,
  LayoutRelationsSchema,
  layoutRelationErrors,
  type LayoutRelationError,
} from './relations';
import {
  angleError,
  backToSomeWall,
  candidateScore,
  EXPLICIT_VIOLATION_WEIGHT,
  compareScores,
  facingAngle,
  lexical,
  pointRelationDistance,
  transactionScore,
  WALL_ANGLE_RAD,
} from './scoring';
import {
  COMFORT_OPTIONS,
  USE_ZONE_LIMITS,
  USE_ZONE_OPTIONS,
  useZoneBlockedArea,
  useZoneExemptions,
  useZoneOverlap,
  useZoneShape,
  type ComfortOptions,
  type UseZoneOptions,
  type UseZoneShape,
} from './useZones';
import {
  LAYOUT_LIMITS,
  type LayoutInput,
  type LayoutRequest,
  type LayoutResult,
  type UnplacedReason,
} from './types';

const RequestSchema = z
  .object({
    itemId: z.string().min(1).max(128),
    productId: z.string().min(1),
    variantId: z.string().min(1).nullable(),
    assetVersion: z.number().int().positive(),
    anchor: AnchorTypeSchema,
    // AI-07 E10 (spec 3.1): optional importance; read only through `importanceOf`.
    priority: z.number().int().min(0).max(5).optional(),
    essential: z.boolean().optional(),
  })
  .strict();
// CV2-16g1b-3: CURTAIN_NOT_ON_WINDOW now also passes over an outer-wall door that can carry a rail; the AI only places curtains on windows
// (`code-placed`, `candidates`), so the soft-code stays and means the same for it.
const unsafeCodes = new Set([
  'DOOR_SWING',
  'DOOR_CLEARANCE',
  'ITEM_OVERLAP',
  'CAPTURED_OVERLAP',
  'WALKWAY_CLEARANCE',
  'WALL_TOO_SHORT',
  'CURTAIN_NOT_ON_WINDOW',
]);
/** The solver treats these editor warnings as unsafe placements. All layout selectors share its policy. */
export function isUnsafeLayoutIssue(issue: ValidationResult['issues'][number]): boolean {
  return issue.severity === 'BLOCK' || unsafeCodes.has(issue.code);
}

/** Supplement editor validation with the same cross-anchor volume checks used in solveLayout. */
export function appendLayoutVolumeIssues(
  trial: SceneDocument, products: ReadonlyMap<string, ProductDims>, polygon: Vec2[], issues: ValidationResult['issues'],
): void {
  // The shared validator compares floor pairs and same-host guests. Other anchor pairs still
  // occupy physical volumes (in particular a pendant projected over a tall wardrobe).
  for (let a = 0; a < trial.items.length; a++)
    for (let b = a + 1; b < trial.items.length; b++) {
      const first = trial.items[a]!,
        second = trial.items[b]!;
      if (first.anchor === 'FLOOR' && second.anchor === 'FLOOR') continue;
      if (
        first.anchor === 'SURFACE' &&
        second.anchor === 'SURFACE' &&
        first.parentItemId === second.parentItemId
      )
        continue;
      const ad = products.get(first.productId),
        bd = products.get(second.productId);
      if (
        !ad ||
        !bd ||
        productKind(ad, first.anchor) === 'rug' ||
        productKind(bd, second.anchor) === 'rug'
      )
        continue;
      if (
        Math.min(first.position.y + ad.height, second.position.y + bd.height) -
          Math.max(first.position.y, second.position.y) <=
        1e-6
      )
        continue;
      // A supported recessed guest legitimately occupies part of its own host volume.
      if (
        (first.parentItemId === second.id && (ad.resolvedRecessDepth ?? 0) > 0) ||
        (second.parentItemId === first.id && (bd.resolvedRecessDepth ?? 0) > 0)
      )
        continue;
      if (
        convexPolygonsOverlap(
          footprintCorners(footprintOf(first, ad, polygon)),
          footprintCorners(footprintOf(second, bd, polygon)),
        )
      )
        issues.push({
          code: 'ITEM_OVERLAP',
          severity: 'WARNING',
          itemIds: [first.id, second.id],
          message: 'Two item volumes overlap.',
          details: { kind: 'layout-volume' },
        });
    }
}
/** Admissible candidates examined before the best one is taken (a perfect score stops sooner). */
const ADMISSIBLE_ALTERNATIVES = 8;
/** E9c: how many more admissible candidates a zone-bound group member may look at while all of them miss its zone. */
const ZONE_SEARCH_FACTOR = 4;
/** Issue codes meaning "the geometry has no room here" rather than a rule violation. */
const SPACE_CODES = new Set([
  'ITEM_OVERLAP',
  'CAPTURED_OVERLAP',
  'ROOM_BOUNDARY',
  'STEP_STRADDLE',
  'DOOR_SWING',
  'DOOR_CLEARANCE',
  'OPENING_FRAME_COLLISION',
]);
/**
 * Spec 3.3 `[hard, violation, intrusion, windowFront, comfort, residual, facing, clearance, sample]`: every key but the sample
 * index at zero leaves nothing to improve.
 */
const isPerfect = (score: readonly number[]) => score.slice(0, -1).every((v) => Math.abs(v) < 1e-9);
const issueKey = (i: ValidationResult['issues'][number]) =>
  JSON.stringify([i.code, [...i.itemIds].sort(lexical), i.details?.kind]);

/**
 * The validator's floor-obstacle policy as footprints: non-rug FLOOR items, captured floor obstacles and structures. Shared by
 * `layoutUnreachableOpenings` and the layout-quality walkway metric (AI-07 E9a), so both measure the same floor.
 */
export function layoutFloorObstacles(
  input: Pick<LayoutInput, 'room' | 'products'>,
  scene: SceneDocument,
): Vec2[][] {
  return [
    ...scene.items.flatMap((i) => {
      const d = input.products.get(i.productId);
      return d && i.anchor === 'FLOOR' && productKind(d, i.anchor) !== 'rug'
        ? [footprintCorners(footprintOf(i, d, input.room.floorPolygon))]
        : [];
    }),
    ...effectiveCapturedObjects(input.room, scene)
      .filter(isCapturedFloorObstacle)
      .map((c) =>
        footprintCorners({
          cx: c.position.x,
          cz: c.position.z,
          width: c.width,
          depth: c.depth,
          rotationY: c.rotationY,
        }),
      ),
    ...(input.room.structures ?? []).map((s) => structureCorners(s)),
  ];
}

/** Explicit reachability uses exactly the validator's floor-obstacle policy. */
export function layoutUnreachableOpenings(
  input: Pick<LayoutInput, 'room' | 'products'>,
  scene: SceneDocument,
): string[] {
  return walkwayClearance(
    input.room.floorPolygon,
    input.room.openings,
    layoutFloorObstacles(input, scene),
    DESIGN_STANDARDS.circulation.walkwayM.hard,
  );
}

/** E9c.4: soft members per transaction, and its share of the remaining search budget (R7). */
const GROUP_TRANSACTION_MEMBERS = 8;
const GROUP_BUDGET_SHARE = 0.25;

/** E9c.3: how far a group anchor's footprint grows (anchor-local metres) to keep room for its members. */
interface Envelope {
  front: number;
  back: number;
  left: number;
  right: number;
}

/**
 * The group envelope of each anchor (spec E9c.3): in front of a sofa or desk its coffee table or seat (gap plus depth), beside a
 * bed its nightstands (gap plus width) on their sides, along a dining table's long sides its seats (one side for one seat). Only
 * FLOOR members that are requests and have a position relative to the anchor count; an anchor without one has no envelope.
 */
function groupEnvelopes(
  input: LayoutInput,
  relationMap: ReadonlyMap<string, EffectiveRelation>,
  requests: ReadonlyMap<string, LayoutRequest>,
): Map<string, Envelope> {
  const out = new Map<string, Envelope>();
  const seats = new Map<string, number[]>();
  for (const [id, e] of [...relationMap].sort(([a], [b]) => lexical(a, b))) {
    const anchorId = e.group?.anchor;
    const request = requests.get(id);
    const anchor = anchorId === undefined ? undefined : requests.get(anchorId);
    if (!anchorId || anchorId === id || !request || !anchor || request.anchor !== 'FLOOR') continue;
    const d = input.products.get(request.productId);
    if (!d || productKind(d, 'FLOOR') === 'rug') continue;
    const env = out.get(anchorId) ?? { front: 0, back: 0, left: 0, right: 0 };
    if (e.pair?.target === anchorId && e.pair.rule === 'front')
      env.front = Math.max(env.front, e.pair.offsetM + d.depth / 2);
    else if (e.pair?.target === anchorId && e.pair.rule === 'seat')
      seats.set(anchorId, [...(seats.get(anchorId) ?? []), e.pair.offsetM + d.depth / 2]);
    else if (e.beside?.itemId === anchorId)
      env[e.beside.side] = Math.max(env[e.beside.side], e.beside.gapM + d.width);
    else if (e.pair?.target === anchorId && e.pair.rule === 'flank') {
      // AI-19 review 9: room beside both ends for a flanking seat.
      env.left = Math.max(env.left, e.pair.offsetM + d.width);
      env.right = Math.max(env.right, e.pair.offsetM + d.width);
    }
    else continue;
    out.set(anchorId, env);
  }
  for (const [anchorId, reach] of seats) {
    const env = out.get(anchorId) ?? { front: 0, back: 0, left: 0, right: 0 };
    const d = input.products.get(requests.get(anchorId)!.productId);
    const extent = Math.max(...reach);
    // The seat slots' first long side is the table's front (`pairGeometry`); a second seat opens the other long side.
    const long: Array<keyof Envelope> =
      !d || d.width >= d.depth ? ['front', 'back'] : ['right', 'left'];
    for (const side of long.slice(0, reach.length > 1 ? 2 : 1))
      env[side] = Math.max(env[side], extent);
    out.set(anchorId, env);
  }
  return out;
}

/**
 * AI-14 F9b: the order-only edge of an aimed TV unit to its seat (`EffectiveRelation.aim`), dropped while the seat is deferred
 * (E10b displacement), so a deferred seat never pushes the TV to the end of the solve.
 */
export function aimEdge(e: Pick<EffectiveRelation, 'aim'>, defer: ReadonlySet<string>): string[] {
  return e.aim !== undefined && !defer.has(e.aim) ? [e.aim] : [];
}

/** Pure bounded greedy proposal. Nothing is persisted, and original history is never inferred from a trial. */
export function solveLayout(input: LayoutInput): LayoutResult {
  return solveLayoutWith(input, USE_ZONE_OPTIONS, COMFORT_OPTIONS);
}

/** Unplaced reasons the search decides (the second E9d solve can change them); pre-failures are the same in both solves. */
const SEARCH_REASONS: ReadonlySet<string> = new Set([
  'NO_FIT',
  'WALKWAY_BLOCKED',
  'BLOCKED',
  'SEARCH_LIMIT',
  'DEPENDENCY_UNPLACED',
  'NO_WALL',
]);

/**
 * Unplaced reasons the no-loss retry promotes: the search found no admissible pose for the item. `SEARCH_LIMIT` (the budget) and
 * `DEPENDENCY_UNPLACED` (the item follows its failed target, which is promoted itself) are not promoted.
 */
const PROMOTED_REASONS: ReadonlySet<string> = new Set([
  'NO_FIT',
  'WALKWAY_BLOCKED',
  'BLOCKED',
  'NO_WALL',
]);

/**
 * `solveLayout` with explicit E9d switches (tests and the replay; not part of the package API). The use-zone `intrusion` and the
 * comfort keys are preferences that never cost an item: when the solve with them leaves an item unplaced for a search reason
 * and they ranked at least one candidate, the same input is solved once more without them (a hard comfort gate stays), and the
 * preference solve is kept only when it places more items, or as many and every item the plain solve places, and leaves no item
 * of a model point relation more than 0.3 m further from its point than the plain solve does.
 *
 * AI-07 E9 no-loss retry (judge finding c31|1): when the kept solve still leaves an item unplaced because the search found no
 * admissible pose for it (`PROMOTED_REASONS`), the same input is solved once more with those items moved to the front of the
 * solve order. A promoted item that depends on a placed one (an armchair `beside` a sofa) cannot go first; its target is solved
 * in an E9c transaction with it, where a promoted member left out weighs as one broken model field, so the target may fall back
 * to a side-on pose on its named wall (E9b.1 allows that fallback) to keep it. When that retry is not kept, a relaxed one runs
 * in the usual order: the roots that share a named wall with a promoted item (`wallBlockers`; c31|1: the 2.29 m wardrobe on the
 * wall of the desk and the bookcase) take their side-on poses on that wall first and leave its length to the others.
 *
 * A retry is kept only when (no-loss review) it places more items; places every root the first result places (`keepsRoots`: a
 * bed or a sofa is never traded for a dining table and its chairs); gives up any other item only for at least two more items
 * each; turns at most one more item side-on to its named wall than it places extra items; and leaves no item of a model point
 * relation unplaced or more than `pinnedDriftM` further from its point than the
 * first result (review R1), so explicit model relations still win. Without the optional importance fields (AI-07 E10a1) these
 * structural rules stand in for a slot priority or must-have flag; a tie keeps the first result.
 *
 * All solves share one `LAYOUT_LIMITS` budget (review R2): the preference solve may use all of it while the E9d keys have
 * ranked nothing (it is then exactly the plain solve, and no second solve runs), but at most half once they have; the plain
 * solve gets what is left, and each retry what the solves before it left (`skipped` when nothing is left). The returned
 * `search` sums every solve and says which one was kept (`preferenceResolve`, `noLossRetry`).
 *
 * AI-07 E10b (spec 4.4): with importance the retries keep by `keepWithImportance`, the reseat fallback runs for an essential
 * left without room, and a displacement retry follows (`solveRetries`). The retries live in `solveRetries` so that a post-pass
 * can wrap each of its return paths here (spec 4.4.4, E10d). Test seams: `limits`, the shared search budget (`LAYOUT_LIMITS`
 * except in tests that exhaust it on purpose); `trace`, called with the displacement solve before its keep decision (an observer
 * only: it never changes the result).
 */
export function solveLayoutWith(
  input: LayoutInput,
  zones: UseZoneOptions,
  comfort: ComfortOptions,
  limits: { cost: number; total: number } = LAYOUT_LIMITS,
  trace?: (displacement: DisplacementTrace) => void,
): LayoutResult {
  // LV-8 ADR-1 §3.4: the AI layout input is the room as designed (designed rises, linings and new walls are obstacles and levels).
  // The same input object when the scene has no layer.
  const designed = effectiveRoom(input.room, input.scene);
  const layoutInput = designed === input.room ? input : { ...input, room: designed };
  // AI-29: the ghost fix is opt-in (`dropMovedGhosts`); without it a moved item stays an obstacle at its old position (HEAD behaviour).
  const drop = layoutInput.dropMovedGhosts === true;
  const first = solveRetries(layoutInput, zones, comfort, { cost: limits.cost, total: limits.total }, trace, !drop);
  if (!drop || !movedItemUnplaced(input, first)) return first;
  // Rearrange fallback: the solve above does not treat a moved item that is still to be placed as an obstacle at its old
  // position. One of them is left unplaced (and so stays at its old position, where the other placements may overlap it), so
  // solve the old way, every moved item an obstacle at its old position until it is placed, with what the budget has left.
  const left = { cost: limits.cost - first.search.cost, total: limits.total - first.search.total };
  if (left.cost <= 0 || left.total <= 0) return first;
  const kept = solveRetries(layoutInput, zones, comfort, left, undefined, true);
  return { ...kept, search: { ...kept.search, ...sumSearch(first.search, kept.search) } };
}

/**
 * Whether `result` leaves a request unplaced for a search reason that is also an item of the input scene (a moved item in a
 * rearrange): the trigger of the old-way fallback in `solveLayoutWith`. Pre-failures (`FIXED_ITEM`, `INVALID_RELATION`, ...)
 * are the same in both solves and trigger nothing.
 */
function movedItemUnplaced(input: LayoutInput, result: LayoutResult): boolean {
  if (!result.unplaced.length) return false;
  const existing = new Set(input.scene.items.map((i) => i.id));
  return result.unplaced.some((u) => SEARCH_REASONS.has(u.reason) && existing.has(u.itemId));
}

/** What a test sees of the displacement solve (`solveLayoutWith` `trace`): its inputs, the winner it competes with, its result. */
export interface DisplacementTrace {
  winner: LayoutResult;
  displaced: LayoutResult;
  promote: ReadonlySet<string>;
  defer: ReadonlySet<string>;
  relax: ReadonlySet<string>;
  groupOptions: GroupOptions;
}

/**
 * The variant of one solve (AI-07 E10b, review finding 3): its E9d keys, the relaxed variant's wall blockers and the group
 * options (the reseat fallback's `reseatBesideChains: false`). The displacement retry solves with the winner's variant, so a kept
 * fallback never brings back the wide seated group that crowded out the wardrobe (c34).
 */
interface SolveVariant {
  keys: SoftKeys;
  relax: ReadonlySet<string>;
  groupOptions: GroupOptions;
}

/**
 * The body of `solveLayoutWith`: the preference solve, the no-loss retry and its relaxed variant, the reseat fallback and (AI-07
 * E10b, only with importance) the displacement retry.
 *
 * Displacement (spec 4.4.3, Q12): when the winner after the reseat fallback still leaves an essential request unplaced for want
 * of room (`RELAX_REASONS`), the input is solved once more with the winner's variant, those essentials promoted and every
 * non-essential FLOOR request the winner places deferred to the end of the solve order (`deferredFor`); a deferred item is still
 * placed when room remains. Kept by `keepWithImportance` against the winner, with what the shared budget has left; not solved
 * when it would only repeat the no-loss retry (`duplicate`, review finding 2).
 */
function solveRetries(
  input: LayoutInput,
  zones: UseZoneOptions,
  comfort: ComfortOptions,
  full: { cost: number; total: number },
  trace?: (displacement: DisplacementTrace) => void,
  keepGhosts = true,
): LayoutResult {
  const { result, keys } = preferenceSolve(input, zones, comfort, full, keepGhosts);
  const promote = new Set(
    result.unplaced.filter((u) => PROMOTED_REASONS.has(u.reason)).map((u) => u.itemId),
  );
  const left = {
    cost: full.cost - result.search.cost,
    total: full.total - result.search.total,
  };
  // E10b (finding 1): displacement is reachable only here, an essential unplaced for `RELAX_REASONS` (a subset of the promoted
  // reasons) makes the result PARTIAL with a promoted item.
  if (result.status !== 'PARTIAL' || !promote.size) return result;
  // Review 5: a retry the budget leaves no room for is reported, not silently absent.
  if (left.cost <= 0 || left.total <= 0)
    return {
      ...result,
      search: {
        ...result.search,
        noLossRetry: { kept: 'skipped', promoted: promote.size },
        // E10b (spec 4.4.4): so is the displacement retry the input would have needed.
        ...(roomlessEssentials(input, result).size ? { displaceRetry: 'skipped' as const } : {}),
      },
    };
  // E10b (spec 4.4.1): `keepWithImportance` is exactly `keepNoLossRetry` without importance.
  const better = (candidate: LayoutResult) => keepWithImportance(input, result, candidate);
  const retry = solveCore(input, keys, left, promote).result;
  let spent = sumSearch(result.search, retry.search);
  let winner = result;
  const firstVariant: SolveVariant = { keys, relax: new Set(), groupOptions: GROUP_OPTIONS };
  let variant = firstVariant;
  let kept: 'retry' | 'relaxed' | 'first' = 'first';
  let relaxedRun: 'rejected' | 'skipped' | undefined;
  if (better(retry)) {
    winner = retry;
    kept = 'retry';
  } else {
    // Relaxed variant: the roots that share a named wall with a promoted item that failed for want of room on it (`NO_FIT`,
    // `WALKWAY_BLOCKED`) and were placed with their back to it may stand side-on on that wall, in the usual order, with what
    // the budget still has (no-loss verification suggestion 1: it runs only when such a wall exists).
    const relax = wallBlockers(input, result, promote);
    const rest = { cost: full.cost - spent.cost, total: full.total - spent.total };
    if (relax.size && rest.cost > 0 && rest.total > 0) {
      const relaxed = solveCore(input, keys, rest, new Set(), relax).result;
      spent = sumSearch(spent, relaxed.search);
      if (better(relaxed)) {
        winner = relaxed;
        variant = { keys, relax, groupOptions: GROUP_OPTIONS };
        kept = 'relaxed';
      } else relaxedRun = 'rejected';
    } else if (relax.size) relaxedRun = 'skipped';
  }
  // E9e review finding 3 (c34): with `reseatBesideChains` on, a seated dining group is wider than the model's chair row and can
  // take the length a standalone FLOOR item (a wardrobe) needed. When seats were actually re-seated and the winner leaves such an
  // item unplaced for want of room, the input is solved once more with re-seating off, with what the shared budget has left, and
  // kept by `keepReseatFallback` (the no-loss keep rule, or as many items with one more root and no root lost). E10b (spec
  // 4.4.2): with importance it also runs for an essential left without room, except chairs restricted to dining slots; the standalone trigger
  // stays (c34|3 on `e9e-hs`: without it a non-essential TV unit the fallback places is lost), and the keep rule never lets
  // the fallback give up an essential for it.
  let reseatFallback: 'kept' | 'rejected' | 'skipped' | undefined;
  if (
    reseatedSeats(input) > 0 &&
    (hasRoomlessStandalone(input, winner) || hasRoomlessEssentialOutsideDiningSlots(input, winner))
  ) {
    const rest = { cost: full.cost - spent.cost, total: full.total - spent.total };
    if (rest.cost > 0 && rest.total > 0) {
      const groupOptions = { ...GROUP_OPTIONS, reseatBesideChains: false };
      const plain = solveCore(input, keys, rest, new Set(), new Set(), groupOptions).result;
      spent = sumSearch(spent, plain.search);
      if (keepReseatFallback(input, winner, plain)) {
        winner = plain;
        variant = { keys, relax: new Set(), groupOptions };
        reseatFallback = 'kept';
      } else reseatFallback = 'rejected';
    } else reseatFallback = 'skipped';
  }
  let displaceRetry: NonNullable<LayoutResult['search']['displaceRetry']> | undefined;
  const essentials = roomlessEssentials(input, winner);
  if (essentials.size) {
    const rest = { cost: full.cost - spent.cost, total: full.total - spent.total };
    const defer = deferredFor(input, winner, essentials, variant.groupOptions);
    // E10b review finding 2: nothing to defer, the first variant and exactly the retry's promote set is the no-loss retry
    // solved again (with less budget). Its verdict is already known: the winner is the retry, or the first result that the
    // same keep rule preferred to it. Not solved again, so the shared budget stays for a later pass (E10d).
    if (!defer.size && variant === firstVariant && sameSet(essentials, promote))
      displaceRetry = 'duplicate';
    else if (rest.cost > 0 && rest.total > 0) {
      const displaced = solveCore(
        input,
        variant.keys,
        rest,
        essentials,
        variant.relax,
        variant.groupOptions,
        defer,
      ).result;
      spent = sumSearch(spent, displaced.search);
      trace?.({ winner, displaced, promote: essentials, defer, relax: variant.relax, groupOptions: variant.groupOptions });
      if (keepWithImportance(input, winner, displaced)) {
        winner = displaced;
        displaceRetry = 'kept';
      } else displaceRetry = 'rejected';
    } else displaceRetry = 'skipped';
  }
  return {
    ...winner,
    search: {
      ...winner.search,
      ...spent,
      ...(result.search.preferenceResolve
        ? { preferenceResolve: result.search.preferenceResolve }
        : {}),
      // Suggestion 2: a relaxed retry that applied but found no budget left is reported (`relaxed: 'skipped'`).
      noLossRetry: { kept, promoted: promote.size, ...(relaxedRun ? { relaxed: relaxedRun } : {}) },
      ...(reseatFallback ? { reseatFallback } : {}),
      ...(displaceRetry ? { displaceRetry } : {}),
    },
  };
}

/** Whether two id sets hold the same ids. */
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

/**
 * AI-07 E10b: the essential requests `result` leaves unplaced for want of room (`RELAX_REASONS`), sorted. Empty without
 * importance, so no E10b rule runs on an input without the fields. An essential unplaced for `SEARCH_LIMIT` (budget) or
 * `DEPENDENCY_UNPLACED` (its target failed, and the target is the one to help) triggers nothing, not even `skipped`
 * (spec: "for want of room").
 */
function roomlessEssentials(input: LayoutInput, result: LayoutResult): Set<string> {
  if (!hasImportance(input)) return new Set();
  const importance = importanceOf(input);
  return new Set(
    result.unplaced
      .filter((u) => RELAX_REASONS.has(u.reason) && importance.get(u.itemId)?.essential === true)
      .map((u) => u.itemId)
      .sort(lexical),
  );
}

/**
 * AI-07 E10b (spec 4.4.3, review finding 4): the displacement retry's `defer` set, every non-essential FLOOR request `result`
 * places, except the targets and group anchors a promoted request depends on, directly or through another item (a dining table
 * whose chair is promoted, the nightstand under a promoted lamp): those are solved first, with the promoted request in their
 * transaction (`promotedDependents`), and must not take it to the end of the order. The chains follow the **model** relations'
 * dependencies (with `reseatBesideChains` a model `beside` chain between chairs may protect a chair the solver no longer ties to
 * another): conservative, it only protects more. Sorted, deterministic. Exported for tests only (not in the package index).
 */
export function deferredFor(
  input: LayoutInput,
  result: LayoutResult,
  promote: ReadonlySet<string>,
  groupOptions: GroupOptions,
): Set<string> {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return new Set();
  const importance = importanceOf(input);
  const requests = new Map(input.requests.map((r) => [r.itemId, r]));
  const effective = effectiveRelations(input, parsed.data, groupOptions);
  const model = new Map(parsed.data.items.map((r) => [r.item, r]));
  const protectedIds = new Set<string>();
  const stack = [...promote].sort(lexical);
  while (stack.length) {
    const id = stack.pop()!;
    const r = model.get(id);
    const anchor = effective.get(id)?.group?.anchor;
    for (const up of [...(r ? dependenciesOf(r) : []), ...(anchor && anchor !== id ? [anchor] : [])])
      if (requests.has(up) && !protectedIds.has(up)) {
        protectedIds.add(up);
        stack.push(up);
      }
  }
  return new Set(
    result.placed
      .filter(
        (i) =>
          requests.get(i.id)?.anchor === 'FLOOR' &&
          importance.get(i.id)?.essential === false &&
          !protectedIds.has(i.id),
      )
      .map((i) => i.id)
      .sort(lexical),
  );
}

/**
 * Keep rule of the reseat fallback: `keepNoLossRetry`, or, at an equal item count, a fallback that places every root `first`
 * places plus at least one more (the wardrobe the seated group crowded out, traded for a member such as a chair), with no
 * pinned drift and at most one more item side-on to its named wall. A root is never traded. AI-07 E10b (spec 4.4.2): with
 * importance the first clause is `keepWithImportance`, and the equal-count clause applies only when the essential trade rule
 * holds (`essentialTradeOk`, E10b2).
 * Exported for tests only.
 */
export function keepReseatFallback(input: LayoutInput, first: LayoutResult, candidate: LayoutResult): boolean {
  // AI-19 A: the seats `first` re-seated ignored their model `beside` point there on purpose, so their drift in `first` is no
  // reference: the fallback, which restores the `beside` chain, is not vetoed by their pinned drift (c34|3: square chairs drift
  // less than diagonal ones, which turned the wardrobe-saving fallback down).
  // Review 2: they still may not be dropped (only their relative drift is exempt).
  const reseated = reseatedSeatIds(input);
  const reseatedOnly = (id: string) => reseated.has(id);
  if (keepWithImportance(input, first, candidate, reseatedOnly)) return true;
  if (hasImportance(input) && !essentialTradeOk(input, first, candidate)) return false;
  if (candidate.placed.length < first.placed.length || !keepsRoots(input, candidate, first)) return false;
  const roots = rootsOf(input);
  const count = (r: LayoutResult) => r.placed.filter((i) => roots.has(i.id)).length;
  return (
    count(candidate) > count(first) &&
    namedSideOn(input, candidate) - namedSideOn(input, first) <= 1 &&
    !pinnedDrift(input, candidate, first, true, () => true, reseatedOnly)
  );
}

/** Seats that `reseatBesideChains` re-seats in this input: a model `beside` chain that the effective relations turned into a seat slot. */
export function reseatedSeats(input: LayoutInput): number {
  return reseatedSeatIds(input).size;
}

/** The seats themselves (`reseatedSeats`). */
function reseatedSeatIds(input: LayoutInput): Set<string> {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success || !GROUP_OPTIONS.reseatBesideChains) return new Set();
  const effective = effectiveRelations(input, parsed.data);
  return new Set(parsed.data.items.filter((r) => r.beside && effective.get(r.item)?.pair?.rule === 'seat').map((r) => r.item));
}

/** Running without re-seating cannot trade a missing dining slot for a free-standing chair. */
function hasRoomlessEssentialOutsideDiningSlots(input: LayoutInput, result: LayoutResult): boolean {
  const roomless = roomlessEssentials(input, result);
  if (!roomless.size) return false;
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return true;
  const effective = effectiveRelations(input, parsed.data);
  return [...roomless].some((id) => !effective.get(id)?.pair?.diningSeats);
}

/** Whether `result` leaves a FLOOR request outside every functional group unplaced `NO_FIT` / `WALKWAY_BLOCKED`. */
function hasRoomlessStandalone(input: LayoutInput, result: LayoutResult): boolean {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return false;
  const effective = effectiveRelations(input, parsed.data);
  const floor = new Set(input.requests.filter((r) => r.anchor === 'FLOOR').map((r) => r.itemId));
  return result.unplaced.some(
    (u) => RELAX_REASONS.has(u.reason) && floor.has(u.itemId) && !effective.get(u.itemId)?.group,
  );
}

/**
 * The keep rule of the no-loss retry (see `solveLayoutWith`): `candidate` replaces `first` only when it places more items, gives
 * up a non-root item only for at least two more items each, turns at most one more item side-on to its named wall than it places
 * extra items, places every root `first` places and leaves no model point-relation item unplaced or further than `pinnedDriftM`
 * from its point. Pure. Exported for tests only (not in the package index).
 */
export function keepNoLossRetry(
  input: LayoutInput,
  first: LayoutResult,
  candidate: LayoutResult,
  /** AI-19 A: items whose drift against `first` is not compared, only their being dropped (the reseat fallback's re-seated seats). */
  dropOnly: (itemId: string) => boolean = () => false,
): boolean {
  const firstIds = new Set(first.placed.map((i) => i.id));
  const ids = new Set(candidate.placed.map((i) => i.id));
  const dropped = [...firstIds].filter((id) => !ids.has(id)).length;
  const gain = candidate.placed.length - first.placed.length;
  return (
    gain > 0 &&
    // A non-root item (a curtain, a guest) is given up only for at least two more items each (c31|1: three for one).
    gain >= 2 * dropped &&
    // Review finding 3: at most one more item side-on to its named wall than the retry places extra items.
    namedSideOn(input, candidate) - namedSideOn(input, first) <= gain + 1 &&
    keepsRoots(input, candidate, first) &&
    !pinnedDrift(input, candidate, first, true, () => true, dropOnly)
  );
}

/**
 * AI-07 E10 keep rule with importance (spec 3.2, review finding 2; E10b2, spec 4.4b): `candidate` replaces `first` only when its
 * essential trade is allowed (`essentialTradeOk`: an essential root is never given up, another essential only for at least two
 * more essentials each) and then
 * - places more essentials: no essential model point-relation item drifts more than `pinnedDriftM` (a
 *   non-essential one may be dropped or drift, owner decision 3 and Q2; the veto is unchanged by E10b2, so an essential given
 *   up whose point relation has a measurable distance still vetoes), and at most one more item stands side-on to its named wall
 *   than `candidate` adds (`added`: items it places that `first` does not, Q3); non-essential roots may be traded for the
 *   essential;
 * - otherwise: exactly `keepNoLossRetry` (2-for-1, roots kept, every point-relation item vetoes), so non-essential items are
 *   traded only by the E9 rule.
 * Without importance it is `keepNoLossRetry`. Pure. The keep rule of every E10b retry (spec 4.4) and of the API's repair and
 * neutral rounds (finding 5).
 */
export function keepWithImportance(
  input: LayoutInput,
  first: LayoutResult,
  candidate: LayoutResult,
  /** AI-19 A: items whose drift against `first` is not compared, only their being dropped (the reseat fallback's re-seated seats). */
  dropOnly: (itemId: string) => boolean = () => false,
): boolean {
  if (!hasImportance(input)) return keepNoLossRetry(input, first, candidate, dropOnly);
  if (!essentialTradeOk(input, first, candidate)) return false;
  const importance = importanceOf(input);
  const essential = (id: string) => importance.get(id)?.essential === true;
  const essentialPlaced = (r: LayoutResult) => r.placed.filter((i) => essential(i.id)).length;
  if (essentialPlaced(candidate) <= essentialPlaced(first)) return keepNoLossRetry(input, first, candidate, dropOnly);
  const firstIds = new Set(first.placed.map((i) => i.id));
  const added = candidate.placed.filter((i) => !firstIds.has(i.id)).length;
  return (
    namedSideOn(input, candidate) - namedSideOn(input, first) <= added + 1 &&
    !pinnedDrift(input, candidate, first, true, essential, dropOnly)
  );
}

/** AI-07 E10b2 (spec 4.4b): essentials one non-root essential may be traded for, at least (E9's 2-for-1, one tier up). */
const ESSENTIALS_PER_TRADED_ESSENTIAL = 2;

/**
 * AI-07 E10b2 (spec 4.4b, re-review 2 R2-1): whether `candidate` may give up the essentials `first` places and it does not. An
 * essential root (`rootsOf`: a standalone FLOOR item or a group anchor) is never given up; any other essential (a WALL, CEILING
 * or SURFACE item, or a FLOOR group member or dependent) only when `candidate` places at least
 * `ESSENTIALS_PER_TRADED_ESSENTIAL` more essentials for each one it gives up (c31|1 with a named curtain: desk, bookcase and lamp
 * for the curtain). With nothing given up it holds. Needs importance. Exported (package index) so the replay counts the same
 * trades as `essentialTrades` instead of losses.
 */
export function essentialTradeOk(input: LayoutInput, first: LayoutResult, candidate: LayoutResult): boolean {
  const importance = importanceOf(input);
  const essential = (id: string) => importance.get(id)?.essential === true;
  const ids = new Set(candidate.placed.map((i) => i.id));
  const lost = first.placed.filter((i) => essential(i.id) && !ids.has(i.id));
  if (!lost.length) return true;
  const roots = rootsOf(input);
  if (lost.some((i) => roots.has(i.id))) return false;
  const essentialPlaced = (r: LayoutResult) => r.placed.filter((i) => essential(i.id)).length;
  return essentialPlaced(candidate) - essentialPlaced(first) >= ESSENTIALS_PER_TRADED_ESSENTIAL * lost.length;
}

/**
 * FLOOR items placed side-on to the wall their model names (`against` / `centeredOn` a wall): the population of the
 * `orientationErrorsNamed` metric, with the same 10 degree tolerance.
 */
function namedSideOn(input: LayoutInput, result: LayoutResult): number {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return 0;
  const walls = wallsOf(input.room.floorPolygon);
  const model = new Map(parsed.data.items.map((r) => [r.item, r]));
  return result.placed.filter((item) => {
    const r = model.get(item.id);
    const wall = r && namedWallOf(r);
    if (item.anchor !== 'FLOOR' || wall === undefined || !walls[wall]) return false;
    const normal = Math.atan2(walls[wall]!.inwardNormal[0], walls[wall]!.inwardNormal[1]);
    return angleError(item.rotationY, normal) > WALL_ANGLE_RAD;
  }).length;
}

/** Unplaced reasons of a promoted item that a relaxed wall pose can help: no room found on the wall (verification suggestion 1). */
const RELAX_REASONS: ReadonlySet<string> = new Set(['NO_FIT', 'WALKWAY_BLOCKED']);

/**
 * The relaxed variant's blockers: placed FLOOR roots of `result` whose model names a wall that the model of a promoted item
 * unplaced for want of room (`RELAX_REASONS`) names too (a wardrobe, a desk and a bookcase all `against` the west wall). Sorted,
 * deterministic.
 */
function wallBlockers(
  input: LayoutInput,
  result: LayoutResult,
  promote: ReadonlySet<string>,
): Set<string> {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return new Set();
  const model = new Map(parsed.data.items.map((r) => [r.item, r]));
  const roomless = new Set(
    result.unplaced.filter((u) => RELAX_REASONS.has(u.reason)).map((u) => u.itemId),
  );
  const walls = new Set(
    [...promote].filter((id) => roomless.has(id)).flatMap((id) => {
      const r = model.get(id);
      const wall = r && namedWallOf(r);
      return wall === undefined ? [] : [wall];
    }),
  );
  const roots = rootsOf(input);
  return new Set(
    result.placed
      .filter((i) => {
        const r = model.get(i.id);
        const wall = r && namedWallOf(r);
        return i.anchor === 'FLOOR' && roots.has(i.id) && wall !== undefined && walls.has(wall);
      })
      .map((i) => i.id)
      .sort(lexical),
  );
}

/** `cost`, `total` and the transaction fields of two solves, summed (the transaction fields only when a transaction ran). */
function sumSearch(
  a: LayoutResult['search'],
  b: LayoutResult['search'],
): Pick<LayoutResult['search'], 'cost' | 'total' | 'transactions' | 'transactionCost'> {
  const transactions = (a.transactions ?? 0) + (b.transactions ?? 0);
  return {
    cost: a.cost + b.cost,
    total: a.total + b.total,
    ...(transactions
      ? { transactions, transactionCost: (a.transactionCost ?? 0) + (b.transactionCost ?? 0) }
      : {}),
  };
}

/**
 * No-loss review finding 1: whether `candidate` places every root `reference` places. A root is a FLOOR request that depends on
 * no other request (no `onSurface`, `above`, `beside`, `under` or `centeredOn` an item) and is not a member of another request's
 * functional group (E9c): a standalone piece of furniture or a group anchor, such as the bed, the sofa, the desk or the wardrobe.
 * Without slot priorities in the layout input, a retry may add items but never trade one of these away for several smaller ones
 * (a bed for a dining table and its chairs). WALL, CEILING and SURFACE items (a curtain, a pendant, a lamp) are not roots: c31|1
 * can only place its desk, bookcase and lamp again without the curtain, exactly as E8 did.
 */
function keepsRoots(input: LayoutInput, candidate: LayoutResult, reference: LayoutResult): boolean {
  const roots = rootsOf(input);
  const placed = new Set(candidate.placed.map((i) => i.id));
  return reference.placed.every((i) => !roots.has(i.id) || placed.has(i.id));
}

/** The requests that are roots (see `keepsRoots`). */
function rootsOf(input: LayoutInput): Set<string> {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success)
    return new Set(input.requests.filter((r) => r.anchor === 'FLOOR').map((r) => r.itemId));
  const requested = new Set(input.requests.map((r) => r.itemId));
  const effective = effectiveRelations(input, parsed.data);
  return new Set(
    input.requests
      .filter((r) => r.anchor === 'FLOOR')
      .map((r) => r.itemId)
      .filter((id) => {
        const e = effective.get(id);
        if (!e) return true;
        if (dependenciesOf(e).some((d) => requested.has(d))) return false;
        return !e.group || e.group.anchor === id;
      }),
  );
}

/**
 * Whether `candidate` leaves an item of a model point relation more than `pinnedDriftM` further from its point than `reference`
 * does (review R1). With `dropped` (the no-loss retry, review finding 2), an item of a model point relation that `reference`
 * places and `candidate` does not counts too: leaving it out is the furthest drift. `only` limits the check to some items (AI-07
 * E10: the essentials, in `keepWithImportance`). Exported for tests only (not in the package index).
 */
export function pinnedDrift(
  input: LayoutInput,
  candidate: LayoutResult,
  reference: LayoutResult,
  dropped = false,
  only: (itemId: string) => boolean = () => true,
  /** AI-19 A (review 2): items whose drift is not compared with `reference` (only their being dropped counts). */
  dropOnly: (itemId: string) => boolean = () => false,
): boolean {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  return (
    parsed.success &&
    parsed.data.items.some((r) => {
      if (!only(r.item)) return false;
      const a = candidate.placed.find((i) => i.id === r.item),
        b = reference.placed.find((i) => i.id === r.item);
      if (dropped && b && !a)
        return pointRelationDistance(input, reference.scene, b, r, parsed.data) !== undefined;
      if (!a || !b || dropOnly(r.item)) return false;
      const da = pointRelationDistance(input, candidate.scene, a, r, parsed.data),
        db = pointRelationDistance(input, reference.scene, b, r, parsed.data);
      return da !== undefined && db !== undefined && da > db + USE_ZONE_LIMITS.pinnedDriftM;
    })
  );
}

/** The E9d preference solve and, when the E9d keys ranked something and an item is unplaced, the plain solve (see above). */
function preferenceSolve(
  input: LayoutInput,
  zones: UseZoneOptions,
  comfort: ComfortOptions,
  full: { cost: number; total: number },
  keepGhosts = true,
): { result: LayoutResult; keys: SoftKeys } {
  const preferenceKeys: SoftKeys = {
    intrusion: true,
    comfort: true,
    zones,
    comfortOptions: comfort,
    keepGhosts,
  };
  const plainKeys: SoftKeys = {
    intrusion: false,
    comfort: false,
    zones,
    comfortOptions: comfort,
    keepGhosts,
  };
  const preferred = solveCore(input, preferenceKeys, {
    ...full,
    ranked: { cost: full.cost / 2, total: full.total / 2 },
  });
  const first = preferred.result;
  if (!preferred.softRanked || !first.unplaced.some((u) => SEARCH_REASONS.has(u.reason)))
    return { result: first, keys: preferenceKeys };
  const plain = solveCore(input, plainKeys, {
    cost: Math.max(0, full.cost - first.search.cost),
    total: Math.max(0, full.total - first.search.total),
  }).result;
  const ids = new Set(first.placed.map((i) => i.id));
  // Review R1: nor may it move an item pinned by a model point relation more than `pinnedDriftM` further from its point.
  const keep =
    !pinnedDrift(input, first, plain) &&
    (first.placed.length > plain.placed.length ||
      (first.placed.length === plain.placed.length && plain.placed.every((i) => ids.has(i.id))));
  const winner = keep ? first : plain;
  return {
    result: {
      ...winner,
      search: {
        ...sumSearch(first.search, plain.search),
        preferenceResolve: {
          kept: keep ? 'preference' : 'plain',
          preferenceUnplaced: first.unplaced.length,
        },
      },
    },
    keys: keep ? preferenceKeys : plainKeys,
  };
}

/** Which E9d keys one solve uses, and the switches behind them. */
interface SoftKeys {
  intrusion: boolean;
  /** The soft comfort key; `comfortOptions.hard` gates in every solve. */
  comfort: boolean;
  zones: UseZoneOptions;
  comfortOptions: ComfortOptions;
  /**
   * Rearrange: a moved item (a request that is also a scene item) still to be placed stays an obstacle at its old position for
   * the other placements (the old way, `solveLayoutWith` fallback). Off, it is no obstacle until placed or failed.
   */
  keepGhosts?: boolean;
}

/** The search budget of one solve; `ranked`: the lower cap that applies once an E9d key has ranked a candidate. */
interface SolveBudget {
  cost: number;
  total: number;
  ranked?: { cost: number; total: number };
}

/**
 * One greedy solve; `softRanked`: an E9d key was non-zero for some scored candidate (else a solve without them is identical).
 * `promote`: request ids whose roots go first in the solve order (the no-loss retry), else the usual footprint order among them.
 * `defer` (AI-07 E10b displacement): request ids whose roots go last within each readiness round (the comparator of spec 4.4.3);
 * a root that is not deferred but still waits on a dependency is solved in a later round, after them. A deferred member still
 * counts in its protected anchor's group envelope (`groupEnvelopes` does not read `defer`), so deferring it frees less room.
 */
function solveCore(
  input: LayoutInput,
  keys: SoftKeys,
  budget: SolveBudget,
  promote: ReadonlySet<string> = new Set(),
  relax: ReadonlySet<string> = new Set(),
  groupOptions: GroupOptions = GROUP_OPTIONS,
  defer: ReadonlySet<string> = new Set(),
): { result: LayoutResult; softRanked: boolean } {
  const state = { softRanked: false };
  const result = solveWith(input, keys, state, budget, promote, relax, groupOptions, defer);
  return { result, softRanked: state.softRanked };
}

function solveWith(
  input: LayoutInput,
  useZones: SoftKeys,
  state: { softRanked: boolean },
  budget: SolveBudget,
  promote: ReadonlySet<string>,
  relax: ReadonlySet<string>,
  groupOptions: GroupOptions,
  defer: ReadonlySet<string>,
): LayoutResult {
  const comfortOptions = useZones.comfortOptions;
  const ranked = () => {
    state.softRanked = true;
  };
  /** The budget in force (R2): the lower `ranked` cap once an E9d key has ranked a candidate. */
  const limit = () => (state.softRanked && budget.ranked ? budget.ranked : budget);
  // A non-cloneable scene must reach the schema check below and come back as INVALID_INPUT.
  let original: SceneDocument;
  let cloneable = true;
  try {
    original = structuredClone(input.scene);
  } catch {
    original = input.scene;
    cloneable = false;
  }
  let scene = original;
  const placed = new Map<string, PlacedItem>();
  const failures = new Map<string, LayoutResult['unplaced'][number]>();
  let validation: ValidationResult = { ok: false, issues: [], clearances: [] };
  let unreachable: string[] = [];
  let relationFailures: LayoutRelationError[] = [];
  // Search budget used (see `count` below); declared before `finish`, which reports it on every return path.
  let total = 0;
  let cost = 0;
  let transactions = 0,
    transactionCost = 0;
  const fail = (id: string, reason: UnplacedReason, codes: string[] = []) => {
    failures.set(id, { itemId: id, reason, issueCodes: [...new Set(codes)].sort(lexical) });
  };
  const finish = (status: LayoutResult['status']): LayoutResult => {
    const lights =
      status === 'INVALID_INPUT'
        ? []
        : resolveFixtureLights({
            room: input.room,
            scene,
            fixtures: input.fixtures,
            budget: lightBudget(input.deviceTier ?? 'touch'),
            capturedLights: false,
          });
    const lit = lights.map((l) => l.itemId);
    return {
      status,
      scene,
      placed: input.requests.flatMap((r) => (placed.get(r.itemId) ? [placed.get(r.itemId)!] : [])),
      unplaced: input.requests.flatMap((r) =>
        failures.get(r.itemId) ? [failures.get(r.itemId)!] : [],
      ),
      validation,
      unreachableOpeningIds: unreachable,
      relationErrors: relationFailures,
      litFixtureItemIds: lit,
      unlitFixtureItemIds: scene.items
        .filter((i) => {
          const fixture = input.fixtures.get(i.productId);
          return fixture && fixture.fixtureType !== 'NONE' && !lit.includes(i.id);
        })
        .map((i) => i.id),
      search: { cost, total, ...(transactions ? { transactions, transactionCost } : {}) },
    };
  };
  const invalid = (codes: string[], reason: UnplacedReason = 'INVALID_RELATION') => {
    for (const r of Array.isArray(input.requests) ? input.requests : [])
      if (typeof r?.itemId === 'string') fail(r.itemId, reason, codes);
    return finish('INVALID_INPUT');
  };
  if (
    !cloneable ||
    !RoomDocumentSchema.safeParse(input.room).success ||
    !SceneDocumentSchema.safeParse(input.scene).success ||
    !z.array(RequestSchema).max(LAYOUT_LIMITS.requests).safeParse(input.requests).success ||
    new Set(input.requests.map((r) => r.itemId)).size !== input.requests.length ||
    new Set(input.scene.items.map((i) => i.id)).size !== input.scene.items.length
  )
    return invalid(['INVALID_DOCUMENT']);
  const polygon = input.room.floorPolygon;
  // The room contract requires CCW. Rejecting CW preserves every original wall index and offset.
  if (
    polygon.length > LAYOUT_LIMITS.vertices ||
    validatePolygon(polygon).length ||
    signedArea(polygon) <= 0 ||
    validateStructures(input.room).length
  )
    return invalid(['INVALID_ROOM']);
  const xs = polygon.map((p) => p[0]),
    zs = polygon.map((p) => p[1]);
  const width = Math.max(...xs) - Math.min(...xs),
    depth = Math.max(...zs) - Math.min(...zs);
  // Bound the existing 10 cm walkway raster as well as our own candidate counts.
  if (
    Math.ceil(width / 0.1) * Math.ceil(depth / 0.1) > 250_000 ||
    polygon.some((p) => p.some((n) => Math.abs(n) > 1_000_000)) ||
    scene.items.length > 256 ||
    input.room.capturedObjects.length > 256 ||
    input.room.openings.length > 128
  )
    return invalid(['INPUT_LIMIT']);
  const walls = wallsOf(polygon);
  if (
    new Set(input.room.openings.map((o) => o.id)).size !== input.room.openings.length ||
    input.room.openings.some(
      (o) =>
        !walls[o.wallIndex] ||
        o.offset + o.width > walls[o.wallIndex]!.length + 1e-6 ||
        o.sillHeight + o.height > input.room.ceilingHeight + 1e-6,
    )
  )
    return invalid(['INVALID_OPENING']);
  for (const [key, d] of input.products) {
    if (
      d.productId !== key ||
      ![d.width, d.depth, d.height].every((v) => Number.isFinite(v) && v > 0) ||
      !AnchorTypeSchema.safeParse(d.anchorType).success ||
      (d.allowedAnchors &&
        (!d.allowedAnchors.length ||
          d.allowedAnchors.some((a) => !AnchorTypeSchema.safeParse(a).success)))
    )
      return invalid(['INVALID_DIMENSIONS']);
  }
  for (const [key, d] of input.fixtures)
    if (
      key !== d.productId ||
      ![d.width, d.depth, d.height].every((v) => Number.isFinite(v) && v > 0)
    )
      return invalid(['INVALID_FIXTURE']);
  // zod 4 parses array elements before checking `.max()`, so cap the size of untrusted JSON first.
  const rawItems = (input.relations as { items?: unknown } | null)?.items;
  if (Array.isArray(rawItems) && rawItems.length > LAYOUT_LIMITS.requests)
    return invalid(['INVALID_RELATION']);
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return invalid(['INVALID_RELATION']);
  const relations = parsed.data;
  const relationErrors = layoutRelationErrors(input, relations);
  if (relationErrors.length) {
    const reasonOf = (codes: string[]): UnplacedReason =>
      codes.includes('NO_WINDOW')
        ? 'NO_WINDOW'
        : codes.includes('NO_SUPPORT')
          ? 'NO_SUPPORT'
          : 'INVALID_RELATION';
    const unattributed = relationErrors.filter((e) => e.requestIndex === null);
    for (const [index, request] of input.requests.entries()) {
      const own = relationErrors.filter((e) => e.requestIndex === index).map((e) => e.code);
      if (own.length) fail(request.itemId, reasonOf(own), own);
      // Document-level problems (count, zones) cannot be pinned on one request and fail all of them.
      else if (unattributed.length)
        fail(
          request.itemId,
          reasonOf(unattributed.map((e) => e.code)),
          unattributed.map((e) => e.code),
        );
      // A healthy relation next to a broken one: not evaluated, but nothing wrong with it.
      else fail(request.itemId, 'INVALID_RELATION', ['RELATION_NOT_EVALUATED']);
    }
    relationFailures = relationErrors;
    return finish('INVALID_INPUT');
  }
  const options = {
    previousAnchors: previousAnchorsOf(original),
    previousSurfaceBindings: previousSurfaceBindingsOf(original),
    walkwayWidth: DESIGN_STANDARDS.circulation.walkwayM.hard,
  };
  // Walkway raster: the obstacle-independent part is built once; each obstacle's blocked cells are
  // cached per object (placed items keep their identity across trials), so a trial only pays for the
  // few obstacles that are new plus one flood fill.
  const walkwayGrid = createWalkwayGrid(polygon, input.room.openings, options.walkwayWidth);
  // AI-07 E9d.3: the comfort tier (0.8 m) on a second raster with its own per-object cell cache; soft unless `comfortOptions.hard`.
  const comfortGrid = createWalkwayGrid(polygon, input.room.openings, comfortOptions.widthM);
  type Raster = { grid: typeof walkwayGrid; cells: WeakMap<object, Int32Array> };
  const hardRaster: Raster = { grid: walkwayGrid, cells: new WeakMap() };
  const comfortRaster: Raster = { grid: comfortGrid, cells: new WeakMap() };
  const cachedCells = (
    owner: object,
    corners: () => Vec2[],
    raster: Raster = hardRaster,
  ): Int32Array => {
    let cells = raster.cells.get(owner);
    if (!cells) {
      cells = raster.grid.obstacleCells(corners());
      raster.cells.set(owner, cells);
    }
    return cells;
  };
  const isFloorObstacle = (item: PlacedItem) => {
    const d = input.products.get(item.productId);
    return d !== undefined && item.anchor === 'FLOOR' && productKind(d, item.anchor) !== 'rug';
  };
  /** Same obstacle rule as `layoutUnreachableOpenings` and the validator, with cached cells. */
  const unreachableOf = (trial: SceneDocument, raster: Raster = hardRaster): string[] => {
    if (raster.grid.trivial) return [];
    const mask = raster.grid.freeMask();
    const clear = (cells: Int32Array) => {
      for (let k = 0; k < cells.length; k++) mask[cells[k]!] = 0;
    };
    for (const item of trial.items)
      if (isFloorObstacle(item))
        clear(
          cachedCells(
            item,
            () => footprintCorners(footprintOf(item, input.products.get(item.productId)!, polygon)),
            raster,
          ),
        );
    for (const c of effectiveCapturedObjects(input.room, trial))
      if (isCapturedFloorObstacle(c))
        clear(
          cachedCells(
            c,
            () =>
              footprintCorners({
                cx: c.position.x,
                cz: c.position.z,
                width: c.width,
                depth: c.depth,
                rotationY: c.rotationY,
              }),
            raster,
          ),
        );
    for (const s of input.room.structures ?? [])
      clear(cachedCells(s, () => structureCorners(s), raster));
    return raster.grid.unreachable(mask);
  };
  /** Only a non-rug floor item can change which openings are reachable. */
  const addsFloorObstacle = isFloorObstacle;
  /**
   * `walkway: 'validator'` runs the shared validator's own walkway search plus the exported
   * `layoutUnreachableOpenings` (baseline and final result). A boolean skips the validator's raster and
   * uses the cached one, or skips it entirely (`false`) when the trial adds no floor obstacle to a
   * scene that is already known to be reachable (retained items only ever remove obstacles).
   */
  const evaluate = (trial: SceneDocument, walkway: 'validator' | boolean = true) => {
    const result = validateScene(input.room, trial, input.products, {
      ...options,
      skipWalkway: walkway !== 'validator',
    });
    appendLayoutVolumeIssues(trial, input.products, polygon, result.issues);
    const unreachable =
      walkway === 'validator'
        ? layoutUnreachableOpenings(input, trial)
        : walkway
          ? unreachableOf(trial)
          : [];
    return { validation: result, unreachable, trial };
  };
  const baseline = evaluate(original, 'validator');
  validation = baseline.validation;
  unreachable = baseline.unreachable;
  if (!validation.ok || unreachable.length) {
    input.requests.forEach((r) =>
      fail(
        r.itemId,
        'BASELINE_BLOCKED',
        validation.issues.map((i) => i.code),
      ),
    );
    return finish('BASELINE_BLOCKED');
  }
  const baselineWarnings = new Set(
    validation.issues.filter((i) => unsafeCodes.has(i.code)).map(issueKey),
  );
  // A baseline warning stays tolerated only while every item it names is still the untouched
  // original object. Anything requested and moved (or newly placed) must be warning-free: it may
  // not land on a fixed item just because the same pair was already overlapping before the move.
  const originalItems = new Set(original.items);
  const untouched = (trial: SceneDocument, ids: readonly string[]) =>
    ids.every((id) => {
      const item = trial.items.find((entry) => entry.id === id);
      return item !== undefined && originalItems.has(item);
    });
  const admissible = (result: ReturnType<typeof evaluate>) =>
    result.validation.ok &&
    !result.unreachable.length &&
    !result.validation.issues.some(
      (i) =>
        unsafeCodes.has(i.code) &&
        !(baselineWarnings.has(issueKey(i)) && untouched(result.trial, i.itemIds)),
    );
  // Pre-filter for FLOOR candidates: an exact subset of what the validator rejects (room boundary,
  // solid overlap, captured-obstacle overlap), so a rejected candidate never needs a full validation.
  const shapes = new WeakMap<object, { corners: Vec2[]; box: ReturnType<typeof aabbOf> }>();
  const shapeOf = (owner: object, corners: () => Vec2[]) => {
    let shape = shapes.get(owner);
    if (!shape) {
      const c = corners();
      shape = { corners: c, box: aabbOf(c) };
      shapes.set(owner, shape);
    }
    return shape;
  };
  type Blocker = { corners: Vec2[]; box: ReturnType<typeof aabbOf>; kind?: string; centre?: Vec2 };
  type FloorBlockers = { items: Blocker[]; captured: Blocker[] };
  const floorBlockersOf = (base: SceneDocument): FloorBlockers => ({
    items: base.items.flatMap((item) => {
      const d = input.products.get(item.productId);
      if (!d || item.anchor !== 'FLOOR') return [];
      const kind = productKind(d, item.anchor);
      if (kind === 'rug') return [];
      const fp = footprintOf(item, d, polygon);
      return [
        {
          ...shapeOf(item, () => footprintCorners(fp)),
          kind,
          centre: [fp.cx, fp.cz] as Vec2,
        },
      ];
    }),
    captured: effectiveCapturedObjects(input.room, base)
      .filter(isCapturedFloorObstacle)
      .map((c) =>
        shapeOf(c, () =>
          footprintCorners({
            cx: c.position.x,
            cz: c.position.z,
            width: c.width,
            depth: c.depth,
            rotationY: c.rotationY,
          }),
        ),
      ),
  });
  const quickRejectFloor = (item: PlacedItem, blockers: FloorBlockers): string | undefined => {
    const d = input.products.get(item.productId);
    if (!d || item.anchor !== 'FLOOR') return undefined;
    const corners = footprintCorners(footprintOf(item, d, polygon));
    if (!footprintInsidePolygon(corners, polygon)) return 'ROOM_BOUNDARY';
    const kind = productKind(d, item.anchor);
    if (kind === 'rug') return undefined;
    const box = aabbOf(corners);
    const apart = (other: ReturnType<typeof aabbOf>) =>
      box.maxX < other.minX + 1e-4 ||
      other.maxX < box.minX + 1e-4 ||
      box.maxZ < other.minZ + 1e-4 ||
      other.maxZ < box.minZ + 1e-4;
    for (const other of blockers.captured)
      if (!apart(other.box) && convexPolygonsOverlap(corners, other.corners))
        return 'CAPTURED_OVERLAP';
    for (const other of blockers.items) {
      if (apart(other.box) || !convexPolygonsOverlap(corners, other.corners)) continue;
      // Chairs tucked under tables are a validator decision (seat-centre rule), not a blanket reject.
      if (
        (kind === 'table' && other.kind === 'chair') ||
        (kind === 'chair' && other.kind === 'table')
      )
        continue;
      return 'ITEM_OVERLAP';
    }
    return undefined;
  };
  const requests = new Map(input.requests.map((r) => [r.itemId, r]));
  // Spec 3.4: model relations plus code defaults, built before the dependency map; the input is never mutated.
  const relationMap = effectiveRelations(input, relations, groupOptions);
  // No-loss retry (relaxed variant): the blockers' side-on poses on their named wall come first and cost no `violation`.
  for (const id of [...relax].sort(lexical)) {
    const e = relationMap.get(id);
    if (e && namedWallOf(e) !== undefined) e.relaxWallPose = true;
  }
  const oldItems = new Map(original.items.map((i) => [i.id, i]));
  const dependencies = new Map(
    relations.items.map((r) => {
      const effective = relationMap.get(r.item);
      // A dining slot no longer depends on the chair the model placed it beside.
      const dependencyRelation = effective?.pair?.diningSeats ? effective : r;
      return [r.item, dependenciesOf(dependencyRelation).filter((id) => requests.has(id))];
    }),
  );
  for (const request of input.requests) {
    const d = input.products.get(request.productId),
      old = oldItems.get(request.itemId);
    if (!d) fail(request.itemId, 'UNKNOWN_PRODUCT');
    else if (
      !(d.allowedAnchors ?? [d.anchorType]).includes(request.anchor) &&
      !(old?.productId === request.productId && old.anchor === request.anchor)
    )
      fail(request.itemId, 'ANCHOR_NOT_ALLOWED');
    else if (old?.origin === 'MANUAL' && !input.allowMoveManual) fail(request.itemId, 'FIXED_ITEM');
  }
  // A saved surface group is indivisible. Build transaction membership without moving any fixed guest.
  const groupRoot = new Map(input.requests.map((r) => [r.itemId, r.itemId]));
  for (const host of input.requests) {
    const guests = original.items.filter(
      (i) => i.anchor === 'SURFACE' && i.parentItemId === host.itemId,
    );
    if (
      guests.some((g) => !requests.has(g.id) || (g.origin === 'MANUAL' && !input.allowMoveManual))
    )
      fail(host.itemId, 'FIXED_ITEM');
    for (const guest of guests) if (requests.has(guest.id)) groupRoot.set(guest.id, host.itemId);
  }
  // Detect actual cycle members; descendants receive DEPENDENCY_UNPLACED separately.
  for (const request of input.requests) {
    const reaches = (id: string, visited: Set<string>): boolean => {
      if (id === request.itemId) return true;
      if (visited.has(id)) return false;
      visited.add(id);
      return (dependencies.get(id) ?? []).some((dep) => reaches(dep, visited));
    };
    if ((dependencies.get(request.itemId) ?? []).some((id) => reaches(id, new Set())))
      fail(request.itemId, 'DEPENDENCY_CYCLE');
  }
  const checks = new Map<string, number>();
  // Wall-clock proxy (`cost`): a validation costs about (items squared) pair checks plus, for a trial
  // that adds a floor obstacle, a flood fill over the walkway raster (about 1 unit per 100 cells).
  const rasterUnits = Math.ceil((Math.ceil(width / 0.1) * Math.ceil(depth / 0.1)) / 100);
  const canCheck = (id: string) =>
    (checks.get(id) ?? 0) < LAYOUT_LIMITS.perItem && total < limit().total && cost < limit().cost;
  const canSample = (id: string) =>
    (checks.get(id) ?? 0) < LAYOUT_LIMITS.perItem - (relationMap.get(id)?.facing ? 1 : 0) &&
    total < limit().total &&
    cost < limit().cost;
  const count = (id: string, trial: SceneDocument, walkway: boolean) => {
    checks.set(id, (checks.get(id) ?? 0) + 1);
    total++;
    cost += Math.max(1, trial.items.length) ** 2 + (walkway ? rasterUnits : 0);
  };
  /**
   * AI-07 E9d.2 `intrusion`: m² (rounded to 0.01) of a FLOOR item's footprint in other floor items' use zones plus their footprints
   * in its own, over pairs that are neither in one functional group nor joined by a model relation (`useZoneExemptions`, over the
   * requests and the fixed scene items, as the group defaults see them), plus the part of its own single front strip behind a
   * wall or in a structure (`useZoneBlockedArea`: otherwise a desk would turn to face the wall to keep its zone clear).
   */
  const exempt = useZoneExemptions(
    [
      ...input.requests.map((r) => ({ id: r.itemId, productId: r.productId, anchor: r.anchor })),
      ...original.items
        .filter((i) => !requests.has(i.id))
        .map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
    ],
    input.products,
    relations.items,
  );
  const structureCornerList = (input.room.structures ?? []).map((st) => structureCorners(st));
  const zoneShapes = new WeakMap<object, UseZoneShape | null>();
  const zoneShapeOf = (item: PlacedItem): UseZoneShape | undefined => {
    let shape = zoneShapes.get(item);
    if (shape === undefined) {
      const d = input.products.get(item.productId);
      shape = (d && useZoneShape(item, d, polygon)) ?? null;
      zoneShapes.set(item, shape);
    }
    return shape ?? undefined;
  };
  /**
   * `USE_ZONE_OPTIONS.pinPointRelations`: a model relation that fixes the item's point (`beside`, `centeredOn` an item or a wall,
   * `under`, `above`, `onSurface`, `onWindow`) outranks the use zones. A wall (`against`) or a zone leaves room to slide, and a
   * code default (a group position, a default wall) yields like any preference.
   */
  const modelRelations = new Map(relations.items.map((r) => [r.item, r]));
  const pinned = (id: string): boolean => {
    const r = modelRelations.get(id);
    return (
      !!r &&
      (r.beside !== undefined ||
        r.under !== undefined ||
        r.above !== undefined ||
        r.onSurface !== undefined ||
        r.onWindow !== undefined ||
        (r.centeredOn !== undefined && r.centeredOn.type !== 'zone'))
    );
  };
  const intrusionOf = (trial: SceneDocument, item: PlacedItem): number => {
    const own = zoneShapeOf(item);
    if (!own || !useZones.intrusion) return 0;
    let area = useZoneBlockedArea(own, polygon, structureCornerList);
    for (const other of trial.items) {
      if (other.id === item.id || exempt(item.id, other.id)) continue;
      const shape = zoneShapeOf(other);
      if (shape && (shape.zones.length || own.zones.length)) area += useZoneOverlap(own, shape);
    }
    const rounded = Math.round(area * 100) / 100;
    if (rounded > 0) ranked();
    return rounded;
  };
  const pinnedNow = (id: string) => useZones.zones.pinPointRelations && pinned(id);
  /**
   * Comfort of a candidate (or a pose, by its head item). A pinned item is never moved off its point by the soft comfort key
   * (review R1): its comfort is 0; the hard gate (`comfortOptions.hard`) still applies to it.
   */
  const comfortFor = (
    base: SceneDocument,
    trial: SceneDocument,
    item: PlacedItem,
    addsObstacle: boolean,
  ): number =>
    pinnedNow(item.id) && !comfortOptions.hard ? 0 : comfortOf(base, trial, addsObstacle);
  /** The E9d keys of one candidate: a pinned item's intrusion goes into its residual (1 m² weighs as 1 m off its point). */
  const softKeys = (trial: SceneDocument, item: PlacedItem, comfort = 0) => {
    const intrusion = intrusionOf(trial, item);
    return pinnedNow(item.id) ? { pinnedIntrusion: intrusion, comfort } : { intrusion, comfort };
  };
  /**
   * AI-07 E9d.3 `comfort`: 1 when a candidate that adds a floor obstacle breaks the 0.8 m walkway that `base` (the scene without
   * it) still had, else 0. Adding an obstacle never widens a walkway, so a base without the comfort tier gives every candidate
   * the same value (0). Each raster pass is charged to the search budget like the 0.6 m one (R7).
   */
  const comfortBase = new WeakMap<SceneDocument, boolean>();
  const comfortOf = (base: SceneDocument, trial: SceneDocument, addsObstacle: boolean): number => {
    if (!addsObstacle || comfortGrid.trivial || (!useZones.comfort && !comfortOptions.hard))
      return 0;
    let roomy = comfortBase.get(base);
    if (roomy === undefined) {
      cost += rasterUnits;
      roomy = unreachableOf(base, comfortRaster).length === 0;
      comfortBase.set(base, roomy);
    }
    if (!roomy) return 0;
    cost += rasterUnits;
    if (!unreachableOf(trial, comfortRaster).length) return 0;
    ranked();
    return 1;
  };
  const basePriority = (a: LayoutRequest, b: LayoutRequest) => {
    const ad = input.products.get(a.productId),
      bd = input.products.get(b.productId);
    const aa = ad ? ad.width * ad.depth : 0,
      ba = bd ? bd.width * bd.depth : 0;
    return (
      ba - aa || ba * (bd?.height ?? 0) - aa * (ad?.height ?? 0) || lexical(a.itemId, b.itemId)
    );
  };
  /**
   * AI-07 E9c.3: a member the group positions (`groupDefault`) sorts right after its anchor (by role order, then id); everything
   * else, members the model positioned included, keeps the footprint order (they already wait for their target through it).
   * E10b displacement: a deferred member of an anchor that is not deferred leaves the group and goes last on its own.
   */
  const groupOf = (r: LayoutRequest) => {
    const e = relationMap.get(r.itemId);
    const g = e?.group;
    if (!g || !requests.has(g.anchor)) return undefined;
    if (g.anchor !== r.itemId && defer.has(r.itemId) && !defer.has(g.anchor)) return undefined;
    return g.anchor === r.itemId || e.groupDefault ? g : undefined;
  };
  /** Group heads in order: promoted first, deferred last (E10b, spec 4.4.3), then the footprint order. */
  const priority = (a: LayoutRequest, b: LayoutRequest) => {
    const ga = groupOf(a),
      gb = groupOf(b);
    const ha = ga ? requests.get(ga.anchor)! : a,
      hb = gb ? requests.get(gb.anchor)! : b;
    if (ha.itemId !== hb.itemId)
      return (
        Number(promote.has(hb.itemId)) - Number(promote.has(ha.itemId)) ||
        Number(defer.has(ha.itemId)) - Number(defer.has(hb.itemId)) ||
        basePriority(ha, hb)
      );
    return (ga?.order ?? 0) - (gb?.order ?? 0) || lexical(a.itemId, b.itemId);
  };
  const membersOf = (root: string) =>
    input.requests.filter((r) => groupRoot.get(r.itemId) === root);
  /** Order-only edges of a request (E9b `after`, E9c `waits`). */
  const orderEdgesOf = (id: string): string[] => {
    const e = relationMap.get(id);
    return e ? [...(e.after === undefined ? [] : [e.after]), ...(e.waits ?? []), ...aimEdge(e, defer)] : [];
  };
  const envelopes = groupEnvelopes(input, relationMap, requests);
  const structureShapes = (input.room.structures ?? []).map((st) => {
    const corners = structureCorners(st);
    return { corners, box: aabbOf(corners) };
  });
  /** E9c.3: the anchor's footprint grown by its group envelope fits the room and overlaps no solid floor item or structure. */
  const envelopeFits = (item: PlacedItem, env: Envelope, blockers: FloorBlockers): boolean => {
    const d = input.products.get(item.productId);
    if (!d) return true;
    const fp = footprintOf(item, d, polygon);
    const s = Math.sin(fp.rotationY),
      c = Math.cos(fp.rotationY);
    const hw = fp.width / 2,
      hd = fp.depth / 2;
    const corner = (x: number, z: number): Vec2 => [fp.cx + c * x + s * z, fp.cz - s * x + c * z];
    const corners = [
      corner(-hw - env.left, -hd - env.back),
      corner(hw + env.right, -hd - env.back),
      corner(hw + env.right, hd + env.front),
      corner(-hw - env.left, hd + env.front),
    ];
    if (!footprintInsidePolygon(corners, polygon)) return false;
    const box = aabbOf(corners);
    const apart = (other: ReturnType<typeof aabbOf>) =>
      box.maxX < other.minX + 1e-4 ||
      other.maxX < box.minX + 1e-4 ||
      box.maxZ < other.minZ + 1e-4 ||
      other.maxZ < box.minZ + 1e-4;
    return ![...blockers.items, ...blockers.captured, ...structureShapes].some(
      (other) => !apart(other.box) && convexPolygonsOverlap(corners, other.corners),
    );
  };
  const pending = new Set(input.requests.map((r) => groupRoot.get(r.itemId)!));
  // AI-07 E9b.4a: order-only `facing` edges. A root waits while an `after` target outside its group is still to be solved; a
  // failed target releases it, and a round without progress ignores the order edges (never a dependency, never a failure).
  let ignoreOrder = false;
  while (pending.size) {
    let progressed = false,
      waited = false;
    const readyRoots = [...pending].map((id) => requests.get(id)!).sort(priority);
    for (const root of readyRoots) {
      // An E9c transaction may have placed a later root of this round already.
      if (!pending.has(root.itemId)) continue;
      const members = membersOf(root.itemId),
        ids = new Set(members.map((r) => r.itemId));
      const external = members
        .flatMap((r) => dependencies.get(r.itemId) ?? [])
        .filter((id) => !ids.has(id));
      if (external.some((id) => !failures.has(id) && !placed.has(id))) continue;
      const after = members.flatMap((r) => orderEdgesOf(r.itemId)).filter((id) => !ids.has(id));
      if (
        !ignoreOrder &&
        after.some((id) => requests.has(id) && !failures.has(id) && !placed.has(id))
      ) {
        waited = true;
        continue;
      }
      progressed = true;
      pending.delete(root.itemId);
      if (members.some((r) => failures.has(r.itemId)) || external.some((id) => failures.has(id))) {
        members.forEach((r) => {
          if (!failures.has(r.itemId)) fail(r.itemId, 'DEPENDENCY_UNPLACED');
        });
        continue;
      }
      const ordered: LayoutRequest[] = [];
      const remaining = [...members];
      while (remaining.length) {
        const ready = remaining
          .filter((r) =>
            (dependencies.get(r.itemId) ?? []).every(
              (id) => !ids.has(id) || ordered.some((o) => o.itemId === id),
            ),
          )
          .sort(priority);
        if (!ready.length) break;
        for (const r of ready) {
          ordered.push(r);
          remaining.splice(remaining.indexOf(r), 1);
        }
      }
      if (remaining.length) {
        members.forEach((r) => fail(r.itemId, 'DEPENDENCY_CYCLE'));
        continue;
      }
      // A moved item still to be placed (not placed, not failed) is no obstacle at its old position, unless `keepGhosts`.
      const retained = {
        ...scene,
        items: scene.items.filter(
          (i) =>
            !ids.has(i.id) &&
            (useZones.keepGhosts !== false ||
              !requests.has(i.id) ||
              placed.has(i.id) ||
              failures.has(i.id)),
        ),
      };
      let codes = new Set<string>();
      let searchLimited = false;
      /** Score of the pose the last `select`/`poseLoop` returned (E9c: an envelope pose must not break explicit intent). */
      let lastScore: number[] | undefined;
      /** Cheap exact pre-filter; returns the validator issue code it stands in for. */
      const quickReject = (candidate: LayoutCandidate, blockers: FloorBlockers) =>
        quickRejectFloor(candidate.item, blockers);
      const select = (
        request: LayoutRequest,
        base: SceneDocument,
        batchLimit: number = LAYOUT_LIMITS.perItem,
        envelope?: Envelope,
      ): SceneDocument | undefined => {
        const relation = relationMap.get(request.itemId)!;
        const run = layoutCandidates(input, base, request, relation, relations);
        const blockers = floorBlockersOf(base);
        const zoneBound =
          (relation.zone !== undefined || relation.centeredOn?.type === 'zone') &&
          (relation.groupDefault === true || relation.pair !== undefined);
        let best: { scene: SceneDocument; score: number[] } | undefined;
        let validated = 0,
          ordinal = 0,
          good = 0;
        for (;;) {
          const step = run.next();
          if (step.done) {
            // Generator exhausted: nothing left to look at, unless its own bound cut it short.
            if (step.value.truncated) searchLimited = true;
            break;
          }
          const candidate = step.value;
          const position = ordinal++;
          if (!canSample(request.itemId)) {
            searchLimited = true;
            break;
          }
          // A guest's share of the budget per host pose is a deliberate split, not a search limit.
          if (validated >= batchLimit) break;
          const quick = quickReject(candidate, blockers);
          if (quick) {
            codes.add(quick);
            continue;
          }
          // E9c.3: the group envelope only filters the anchor's candidates; it is not a validator code.
          if (envelope && !envelopeFits(candidate.item, envelope, blockers)) continue;
          validated++;
          const trial = {
            ...base,
            items: [...base.items, candidate.item],
            ...(candidate.rail
              ? { curtainRails: withCurtainRail(base.curtainRails, candidate.rail) }
              : {}),
          };
          count(request.itemId, trial, addsFloorObstacle(candidate.item));
          const result = evaluate(trial, addsFloorObstacle(candidate.item));
          result.validation.issues.forEach((i) => codes.add(i.code));
          if (result.unreachable.length) codes.add('WALKWAY_CLEARANCE');
          if (admissible(result)) {
            const comfort = comfortFor(
              base,
              trial,
              candidate.item,
              addsFloorObstacle(candidate.item),
            );
            if (comfort && comfortOptions.hard) {
              codes.add('WALKWAY_CLEARANCE');
              continue;
            }
            const score = candidateScore(
              input,
              trial,
              candidate.item,
              relation,
              relations,
              result.validation,
              position,
              softKeys(trial, candidate.item, comfort),
            );
            if (!best || compareScores(score, best.score) < 0) best = { scene: trial, score };
            // Candidates arrive best-first, and the sample index is the last tie-break, so a
            // perfect score cannot be beaten later. Otherwise stop after a bounded number of
            // admissible alternatives instead of validating the whole 512-candidate budget.
            // E9c (review finding 1): a group-positioned item with a model zone keeps looking (up to 4x) while every scored
            // candidate is outside that zone, so the zone grid is reached and the explicit zone wins.
            // E9d.2: an intruding admissible candidate counts half.
            // Dining slots are ordered by row balance and reachability; use the first admissible one.
            if (relation.pair?.diningSeats || isPerfect(score)) break;
            good += score[2]! > 0 ? 0.5 : 1;
            if (
              good >= ADMISSIBLE_ALTERNATIVES &&
              !(
                zoneBound &&
                best.score[1]! > 0 &&
                good < ZONE_SEARCH_FACTOR * ADMISSIBLE_ALTERNATIVES
              )
            )
              break;
          }
        }
        lastScore = best?.score;
        return best?.scene;
      };
      /**
       * The anchor and its bound surface guests over the head's candidates (the indivisible group, unchanged), plus, in the E9c
       * transaction (R6, R7), soft group members: each pose places the ready members it can (`select`, 8 candidates each);
       * a member that does not fit adds 1 to the residual. The pose vector is spec 3.3 summed over the anchor and the placed
       * members (residual too), the anchor's facing, clearance and sample last. `budget` caps the search cost and validations.
       */
      const poseLoop = (
        envelope: Envelope | undefined,
        soft: readonly LayoutRequest[],
        budget?: { cost: number; total: number },
        noLoss = false,
      ): { scene: SceneDocument; soft: string[] } | undefined => {
        const head = ordered[0]!;
        const headRelation = relationMap.get(head.itemId)!;
        const run = layoutCandidates(input, retained, head, headRelation, relations);
        const blockers = floorBlockersOf(retained);
        let best: { scene: SceneDocument; score: number[]; soft: string[] } | undefined;
        let ordinal = 0,
          good = 0;
        for (;;) {
          if (budget && (cost >= budget.cost || total >= budget.total)) break;
          const step = run.next();
          if (step.done) {
            if (step.value.truncated) searchLimited = true;
            break;
          }
          const candidate = step.value;
          const position = ordinal++;
          if (!canSample(head.itemId)) {
            searchLimited = true;
            break;
          }
          const quick = quickReject(candidate, blockers);
          if (quick) {
            codes.add(quick);
            continue;
          }
          if (envelope && !envelopeFits(candidate.item, envelope, blockers)) continue;
          let trial: SceneDocument | undefined = {
            ...retained,
            items: [...retained.items, candidate.item],
            ...(candidate.rail
              ? { curtainRails: withCurtainRail(retained.curtainRails, candidate.rail) }
              : {}),
          };
          count(head.itemId, trial, addsFloorObstacle(candidate.item));
          const first = evaluate(trial, addsFloorObstacle(candidate.item));
          first.validation.issues.forEach((i) => codes.add(i.code));
          if (first.unreachable.length) codes.add('WALKWAY_CLEARANCE');
          if (!admissible(first)) continue;
          // Share each guest's budget across host alternatives instead of exhausting it on the
          // first host pose. Every invocation ranks at most 8 supported guest candidates,
          // leaving room for 64 host alternatives, including repeated quarter turns.
          for (const guest of ordered.slice(1)) {
            trial = select(guest, trial, 8);
            if (!trial) break;
          }
          if (!trial) continue;
          let posed: SceneDocument = trial;
          const placedSoft: string[] = [];
          let missed = 0,
            missedPromoted = 0;
          if (soft.length) {
            // Member trials never decide the anchor's failure reason.
            const ownCodes = codes,
              ownLimited = searchLimited;
            codes = new Set();
            for (const member of soft) {
              const base = posed;
              const ready = (dependencies.get(member.itemId) ?? []).every((id) =>
                base.items.some((i) => i.id === id),
              );
              const next: SceneDocument | undefined = ready ? select(member, base, 8) : undefined;
              if (next) {
                posed = next;
                placedSoft.push(member.itemId);
              } else {
                missed++;
                if (promote.has(member.itemId)) missedPromoted++;
              }
            }
            codes = ownCodes;
            searchLimited = ownLimited;
          }
          const addsObstacle =
            addsFloorObstacle(candidate.item) ||
            placedSoft.some((id) => addsFloorObstacle(posed.items.find((i) => i.id === id)!));
          const result = evaluate(
            posed,
            addsFloorObstacle(candidate.item) || placedSoft.length > 0,
          );
          if (!admissible(result)) continue;
          // E9d.3: the pose's comfort once, against the scene without the anchor and its members (architect re-read 4a).
          const comfort = comfortFor(retained, posed, candidate.item, addsObstacle);
          if (comfort && comfortOptions.hard) {
            codes.add('WALKWAY_CLEARANCE');
            continue;
          }
          const anchorScore = candidateScore(
            input,
            posed,
            candidate.item,
            headRelation,
            relations,
            result.validation,
            position,
            softKeys(posed, candidate.item, comfort),
          );
          const memberScores = placedSoft.map((id) => {
            const item = posed.items.find((i) => i.id === id)!;
            return candidateScore(
              input,
              posed,
              item,
              relationMap.get(id)!,
              relations,
              result.validation,
              0,
              softKeys(posed, item),
            );
          });
          const score = transactionScore(anchorScore, memberScores, missed);
          // No-loss retry: a promoted member left out weighs as one broken model field (it breaks all of its own), so a pose that
          // turns the anchor side-on to its named wall to keep it ties with one that sheds it, and `missed` decides. Review
          // finding 3: only promoted members; an E9c group-default member left out never outweighs the anchor's own wall pose.
          if (noLoss) score[1] = score[1]! + EXPLICIT_VIOLATION_WEIGHT * missedPromoted;
          if (!best || compareScores(score, best.score) < 0)
            best = { scene: posed, score, soft: placedSoft };
          if (isPerfect(score)) break;
          // E9d.2: a pose with an intruding item counts half.
          good += score[3]! > 0 ? 0.5 : 1;
          // No-loss retry: like a zone-bound member (E9c), keep looking (up to 4x) while every pose sheds a member.
          if (
            good >= ADMISSIBLE_ALTERNATIVES &&
            !(noLoss && best.score[2]! > 0 && good < ZONE_SEARCH_FACTOR * ADMISSIBLE_ALTERNATIVES)
          )
            break;
        }
        lastScore = best?.score;
        return best && { scene: best.scene, soft: best.soft };
      };
      /**
       * E9c transaction members (R6): pending single-request members of this anchor's group, not pre-failed, not an existing
       * scene item, whose model dependencies and order edges point only at placed items, the anchor, its guests or earlier
       * members. At most 8, in group order.
       *
       * No-loss retry: after them, the promoted requests that depend on this anchor (`promotedDependents`; their order edges
       * are ignored, being order only).
       */
      const softMembers = (): LayoutRequest[] => {
        const head = ordered[0]!.itemId;
        const chosen: LayoutRequest[] = [];
        const inside = (id: string) =>
          ids.has(id) || chosen.some((c) => c.itemId === id) || placed.has(id) || !requests.has(id);
        const grouped = input.requests
          .filter((r) => relationMap.get(r.itemId)?.group?.anchor === head && r.itemId !== head)
          // Soft members are the members E9c positions (R6); a member the model positioned keeps its own order.
          .filter((r) => relationMap.get(r.itemId)?.groupDefault)
          // E10b displacement: a deferred member of an anchor that is not deferred is solved alone, last.
          .filter((r) => !defer.has(r.itemId) || defer.has(head))
          .sort(priority);
        const extra = promotedDependents().filter((r) => !grouped.includes(r));
        for (const r of [...grouped, ...extra]) {
          if (chosen.length >= GROUP_TRANSACTION_MEMBERS) break;
          if (
            !pending.has(r.itemId) ||
            groupRoot.get(r.itemId) !== r.itemId ||
            membersOf(r.itemId).length !== 1 ||
            failures.has(r.itemId) ||
            oldItems.has(r.itemId)
          )
            continue;
          const deps = [
            ...(dependencies.get(r.itemId) ?? []),
            ...(extra.includes(r) ? [] : orderEdgesOf(r.itemId)),
          ];
          if (deps.every((id) => inside(id) || failures.has(id))) chosen.push(r);
        }
        return chosen;
      };
      /**
       * No-loss retry: the promoted requests that depend on this root's head (a `beside`, `under`, `onSurface`, ... target).
       * Promotion cannot move them ahead of their target, so the target is solved in a transaction with them instead.
       */
      function promotedDependents(): LayoutRequest[] {
        if (!promote.size) return [];
        const head = ordered[0]!.itemId;
        return input.requests
          .filter(
            (r) =>
              promote.has(r.itemId) &&
              r.itemId !== head &&
              (dependencies.get(r.itemId) ?? []).includes(head),
          )
          .sort(priority);
      }
      // Root alternatives are bounded by the same per-item and total counters as guest trials.
      const head = ordered[0]!;
      const envelope = head.anchor === 'FLOOR' ? envelopes.get(head.itemId) : undefined;
      const attempt = (env: Envelope | undefined): SceneDocument | undefined =>
        ordered.length === 1
          ? select(head, retained, LAYOUT_LIMITS.perItem, env)
          : poseLoop(env, [])?.scene;
      // No-loss retry: a head that promoted requests depend on goes straight to the transaction with them, but only when they
      // are transaction members (review finding 4); otherwise the head keeps the usual envelope path.
      const retrySoft = promote.size ? softMembers() : [];
      const retryTransaction = retrySoft.some((r) => promote.has(r.itemId));
      let accepted = retryTransaction ? undefined : attempt(envelope);
      // The envelope is a preference only: a pose it admits that carries a `violation` (a model relation broken, side-on to a
      // named wall or outside a zone, a missed default wall, or AI-18 a seat turned away from what it faces) is dropped, so the
      // envelope never outranks intent. An unavoidable facing violation therefore always takes the transaction path (accepted).
      if (accepted && envelope && (lastScore?.[1] ?? 0) > 0) accepted = undefined;
      let softPlaced: string[] = [];
      if (!accepted && (envelope || retryTransaction)) {
        // E9c.4: the envelope admits no intact anchor pose (none without a `violation`, a default wall included). Transaction
        // over the anchor's poses with its soft members, within at most 25% of the remaining search budget (R7), checked per
        // pose (overshoot at most one pose; successive transactions each take 25% of what is left); members it does not
        // place are released and solved alone later.
        const soft = retryTransaction ? retrySoft : softMembers();
        if (soft.length) {
          transactions++;
          const costBefore = cost;
          const checksBefore = new Map(soft.map((m) => [m.itemId, checks.get(m.itemId) ?? 0]));
          const tx = poseLoop(
            undefined,
            soft,
            {
              cost: cost + GROUP_BUDGET_SHARE * Math.max(0, limit().cost - cost),
              total: total + GROUP_BUDGET_SHARE * Math.max(0, limit().total - total),
            },
            retryTransaction,
          );
          transactionCost += cost - costBefore;
          accepted = tx?.scene;
          softPlaced = tx?.soft ?? [];
          // A released member keeps its own search allowance (architect re-read 3): its trials stay charged to the global
          // `cost`/`total` and to `transactionCost`. Today at most 8 poses x 8 candidates (64) are charged per member, far below
          // `perItem`; the restore keeps that true if the constants grow.
          for (const member of soft)
            if (!softPlaced.includes(member.itemId))
              checks.set(member.itemId, checksBefore.get(member.itemId)!);
        }
        if (!accepted) accepted = attempt(undefined);
      }
      if (accepted && admissible(evaluate(accepted, true))) {
        const committed = new Set([...ids, ...softPlaced]);
        // Preserve the original ordering of replacements; append only genuinely new requests.
        const replacements = new Map(
          accepted.items.filter((i) => committed.has(i.id)).map((i) => [i.id, i]),
        );
        scene = {
          ...accepted,
          items: [
            ...scene.items.map((i) => replacements.get(i.id) ?? i),
            ...accepted.items.filter(
              (i) => committed.has(i.id) && !scene.items.some((s) => s.id === i.id),
            ),
          ],
        };
        members.forEach((r) => placed.set(r.itemId, replacements.get(r.itemId)!));
        for (const id of softPlaced) {
          placed.set(id, replacements.get(id)!);
          pending.delete(id);
        }
      } else {
        const reason: UnplacedReason = searchLimited
          ? 'SEARCH_LIMIT'
          : codes.has('WALKWAY_CLEARANCE')
            ? 'WALKWAY_BLOCKED'
            : codes.size
              ? [...codes].every((code) => SPACE_CODES.has(code))
                ? 'NO_FIT'
                : 'BLOCKED'
              : members.some((r) => r.anchor === 'SURFACE')
                ? 'NO_SUPPORT'
                : members.some((r) => r.anchor === 'WALL')
                  ? 'NO_WALL'
                  : 'NO_FIT';
        members.forEach((r) => fail(r.itemId, reason, [...codes]));
      }
    }
    if (!progressed && waited && !ignoreOrder) {
      ignoreOrder = true;
      continue;
    }
    ignoreOrder = false;
    if (!progressed) {
      for (const root of pending)
        membersOf(root).forEach((r) => {
          if (!failures.has(r.itemId)) fail(r.itemId, 'DEPENDENCY_UNPLACED');
        });
      break;
    }
  }
  // Soft facing never creates hard cycles, and an unsafe rotation leaves the accepted scene intact.
  // AI-07 E9b.2: never rotate an item off its wall (named or default) or a `beside` target its neighbours were aligned to.
  // E9c (S5): nor an item that effective relations align to (a `beside` or kind-pair target) or a group anchor with members.
  const besideTargets = new Set(
    [...relationMap.values()].flatMap((r) => [
      ...(r.beside ? [r.beside.itemId] : []),
      // AI-19 G: a flanking seat's main seat still turns to its own target.
      ...(r.pair && r.pair.rule !== 'flank' ? [r.pair.target] : []),
      ...(r.group && r.group.anchor !== r.item ? [r.group.anchor] : []),
    ]),
  );
  // AI-19 review 7: a flanking seat turns after its main seat may have turned (flank seats last, each group by id).
  const flankLast = (id: string) => (relationMap.get(id)?.pair?.rule === 'flank' ? 1 : 0);
  for (const request of [...input.requests].sort((a, b) => flankLast(a.itemId) - flankLast(b.itemId) || lexical(a.itemId, b.itemId))) {
    const item = placed.get(request.itemId),
      relation = relationMap.get(request.itemId)!;
    const target = scene.items.find((i) => i.id === relation.facing);
    if (!item || !target || item.anchor === 'WALL' || !canCheck(item.id)) continue;
    if (scene.items.some((g) => g.parentItemId === item.id)) continue;
    if (namedWallOf(relation) !== undefined || besideTargets.has(item.id)) continue;
    const itemDims = input.products.get(item.productId);
    if (relation.wallDefault && itemDims && backToSomeWall(item, itemDims, polygon)) continue;
    count(item.id, scene, true);
    // AI-19 A: the preferred (square) facing angle; the exact angle to the target's centre without a seat/ring pair.
    const preferred = itemDims && preferredFacingAngle(input, scene, relation, itemDims, [item.position.x, item.position.z]);
    const rotated = { ...item, rotationY: preferred ?? facingAngle(item, target) };
    const trial = { ...scene, items: scene.items.map((i) => (i.id === item.id ? rotated : i)) };
    if (admissible(evaluate(trial, true))) {
      scene = trial;
      placed.set(item.id, rotated);
    }
  }
  const final = evaluate(scene, 'validator');
  if (!admissible(final)) {
    scene = original;
    placed.clear();
    input.requests.forEach((r) =>
      fail(
        r.itemId,
        'BLOCKED',
        final.validation.issues.map((i) => i.code),
      ),
    );
    validation = baseline.validation;
    unreachable = baseline.unreachable;
    return finish('PARTIAL');
  }
  validation = final.validation;
  unreachable = final.unreachable;
  return finish(placed.size === input.requests.length ? 'COMPLETE' : 'PARTIAL');
}
