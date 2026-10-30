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
import { lightBudget, resolveFixtureLights } from '../lighting';
import { signedArea, validatePolygon, wallsOf } from '../polygon';
import { structureCorners, validateStructures } from '../structures';
import {
  footprintOf,
  isCapturedFloorObstacle,
  productKind,
  validateScene,
  type ValidationResult,
} from '../validation';
import { createWalkwayGrid, walkwayClearance } from '../walkway';
import { layoutCandidates, type LayoutCandidate } from './candidates';
import { effectiveRelations, namedWallOf } from './effective';
import {
  dependenciesOf,
  LayoutRelationsSchema,
  layoutRelationErrors,
  type LayoutRelationError,
} from './relations';
import { backToSomeWall, candidateScore, compareScores, facingAngle, lexical } from './scoring';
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
  })
  .strict();
const unsafeCodes = new Set([
  'DOOR_SWING',
  'DOOR_CLEARANCE',
  'ITEM_OVERLAP',
  'CAPTURED_OVERLAP',
  'WALKWAY_CLEARANCE',
  'WALL_TOO_SHORT',
  'CURTAIN_NOT_ON_WINDOW',
]);
/** Admissible candidates examined before the best one is taken (a perfect score stops sooner). */
const ADMISSIBLE_ALTERNATIVES = 8;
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
const isPerfect = (score: readonly number[]) => score.slice(0, 8).every((v) => Math.abs(v) < 1e-9);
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
    0.6,
  );
}

/** Pure bounded greedy proposal. Nothing is persisted, and original history is never inferred from a trial. */
export function solveLayout(input: LayoutInput): LayoutResult {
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
      search: { cost, total },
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
    walkwayWidth: 0.6,
  };
  // Walkway raster: the obstacle-independent part is built once; each obstacle's blocked cells are
  // cached per object (placed items keep their identity across trials), so a trial only pays for the
  // few obstacles that are new plus one flood fill.
  const walkwayGrid = createWalkwayGrid(polygon, input.room.openings, options.walkwayWidth);
  const cellCache = new WeakMap<object, Int32Array>();
  const cachedCells = (owner: object, corners: () => Vec2[]): Int32Array => {
    let cells = cellCache.get(owner);
    if (!cells) {
      cells = walkwayGrid.obstacleCells(corners());
      cellCache.set(owner, cells);
    }
    return cells;
  };
  const isFloorObstacle = (item: PlacedItem) => {
    const d = input.products.get(item.productId);
    return d !== undefined && item.anchor === 'FLOOR' && productKind(d, item.anchor) !== 'rug';
  };
  /** Same obstacle rule as `layoutUnreachableOpenings` and the validator, with cached cells. */
  const unreachableOf = (trial: SceneDocument): string[] => {
    if (walkwayGrid.trivial) return [];
    const mask = walkwayGrid.freeMask();
    const clear = (cells: Int32Array) => {
      for (let k = 0; k < cells.length; k++) mask[cells[k]!] = 0;
    };
    for (const item of trial.items)
      if (isFloorObstacle(item))
        clear(
          cachedCells(item, () =>
            footprintCorners(footprintOf(item, input.products.get(item.productId)!, polygon)),
          ),
        );
    for (const c of effectiveCapturedObjects(input.room, trial))
      if (isCapturedFloorObstacle(c))
        clear(
          cachedCells(c, () =>
            footprintCorners({
              cx: c.position.x,
              cz: c.position.z,
              width: c.width,
              depth: c.depth,
              rotationY: c.rotationY,
            }),
          ),
        );
    for (const s of input.room.structures ?? []) clear(cachedCells(s, () => structureCorners(s)));
    return walkwayGrid.unreachable(mask);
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
        const ad = input.products.get(first.productId),
          bd = input.products.get(second.productId);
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
          result.issues.push({
            code: 'ITEM_OVERLAP',
            severity: 'WARNING',
            itemIds: [first.id, second.id],
            message: 'Two item volumes overlap.',
            details: { kind: 'layout-volume' },
          });
      }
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
  const relationMap = effectiveRelations(input, relations);
  const oldItems = new Map(original.items.map((i) => [i.id, i]));
  const dependencies = new Map(
    relations.items.map((r) => [r.item, dependenciesOf(r).filter((id) => requests.has(id))]),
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
    (checks.get(id) ?? 0) < LAYOUT_LIMITS.perItem &&
    total < LAYOUT_LIMITS.total &&
    cost < LAYOUT_LIMITS.cost;
  const canSample = (id: string) =>
    (checks.get(id) ?? 0) < LAYOUT_LIMITS.perItem - (relationMap.get(id)?.facing ? 1 : 0) &&
    total < LAYOUT_LIMITS.total &&
    cost < LAYOUT_LIMITS.cost;
  const count = (id: string, trial: SceneDocument, walkway: boolean) => {
    checks.set(id, (checks.get(id) ?? 0) + 1);
    total++;
    cost += Math.max(1, trial.items.length) ** 2 + (walkway ? rasterUnits : 0);
  };
  const priority = (a: LayoutRequest, b: LayoutRequest) => {
    const ad = input.products.get(a.productId),
      bd = input.products.get(b.productId);
    const aa = ad ? ad.width * ad.depth : 0,
      ba = bd ? bd.width * bd.depth : 0;
    return (
      ba - aa || ba * (bd?.height ?? 0) - aa * (ad?.height ?? 0) || lexical(a.itemId, b.itemId)
    );
  };
  const membersOf = (root: string) =>
    input.requests.filter((r) => groupRoot.get(r.itemId) === root);
  const pending = new Set(input.requests.map((r) => groupRoot.get(r.itemId)!));
  // AI-07 E9b.4a: order-only `facing` edges. A root waits while an `after` target outside its group is still to be solved; a
  // failed target releases it, and a round without progress ignores the order edges (never a dependency, never a failure).
  let ignoreOrder = false;
  while (pending.size) {
    let progressed = false,
      waited = false;
    const readyRoots = [...pending].map((id) => requests.get(id)!).sort(priority);
    for (const root of readyRoots) {
      const members = membersOf(root.itemId),
        ids = new Set(members.map((r) => r.itemId));
      const external = members
        .flatMap((r) => dependencies.get(r.itemId) ?? [])
        .filter((id) => !ids.has(id));
      if (external.some((id) => !failures.has(id) && !placed.has(id))) continue;
      const after = members
        .map((r) => relationMap.get(r.itemId)?.after)
        .filter((id): id is string => id !== undefined && !ids.has(id));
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
      const retained = { ...scene, items: scene.items.filter((i) => !ids.has(i.id)) };
      const codes = new Set<string>();
      let searchLimited = false;
      /** Cheap exact pre-filter; returns the validator issue code it stands in for. */
      const quickReject = (candidate: LayoutCandidate, blockers: FloorBlockers) =>
        quickRejectFloor(candidate.item, blockers);
      const select = (
        request: LayoutRequest,
        base: SceneDocument,
        batchLimit: number = LAYOUT_LIMITS.perItem,
      ): SceneDocument | undefined => {
        const relation = relationMap.get(request.itemId)!;
        const run = layoutCandidates(input, base, request, relation, relations);
        const blockers = floorBlockersOf(base);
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
          validated++;
          const trial = {
            ...base,
            items: [...base.items, candidate.item],
            ...(candidate.rail
              ? { curtainRails: [...(base.curtainRails ?? []), candidate.rail] }
              : {}),
          };
          count(request.itemId, trial, addsFloorObstacle(candidate.item));
          const result = evaluate(trial, addsFloorObstacle(candidate.item));
          result.validation.issues.forEach((i) => codes.add(i.code));
          if (result.unreachable.length) codes.add('WALKWAY_CLEARANCE');
          if (admissible(result)) {
            const score = candidateScore(
              input,
              trial,
              candidate.item,
              relation,
              relations,
              result.validation,
              position,
            );
            if (!best || compareScores(score, best.score) < 0) best = { scene: trial, score };
            // Candidates arrive best-first, and the sample index is the last tie-break, so a
            // perfect score cannot be beaten later. Otherwise stop after a bounded number of
            // admissible alternatives instead of validating the whole 512-candidate budget.
            if (isPerfect(score) || ++good >= ADMISSIBLE_ALTERNATIVES) break;
          }
        }
        return best?.scene;
      };
      // Root alternatives are bounded by the same per-item and total counters as guest trials.
      let accepted: SceneDocument | undefined;
      if (ordered.length === 1) accepted = select(ordered[0]!, retained);
      else {
        const head = ordered[0]!;
        const headRelation = relationMap.get(head.itemId)!;
        const run = layoutCandidates(input, retained, head, headRelation, relations);
        const blockers = floorBlockersOf(retained);
        let best: { scene: SceneDocument; score: number[] } | undefined;
        let ordinal = 0,
          good = 0;
        for (;;) {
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
          let trial: SceneDocument | undefined = {
            ...retained,
            items: [...retained.items, candidate.item],
            ...(candidate.rail
              ? { curtainRails: [...(retained.curtainRails ?? []), candidate.rail] }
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
          if (trial) {
            const result = evaluate(trial, addsFloorObstacle(candidate.item));
            const score = candidateScore(
              input,
              trial,
              candidate.item,
              headRelation,
              relations,
              result.validation,
              position,
            );
            if (admissible(result)) {
              if (!best || compareScores(score, best.score) < 0) best = { scene: trial, score };
              if (isPerfect(score) || ++good >= ADMISSIBLE_ALTERNATIVES) break;
            }
          }
        }
        accepted = best?.scene;
      }
      if (accepted && admissible(evaluate(accepted, true))) {
        // Preserve the original ordering of replacements; append only genuinely new requests.
        const replacements = new Map(
          accepted.items.filter((i) => ids.has(i.id)).map((i) => [i.id, i]),
        );
        scene = {
          ...accepted,
          items: [
            ...scene.items.map((i) => replacements.get(i.id) ?? i),
            ...accepted.items.filter(
              (i) => ids.has(i.id) && !scene.items.some((s) => s.id === i.id),
            ),
          ],
        };
        members.forEach((r) => placed.set(r.itemId, replacements.get(r.itemId)!));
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
  const besideTargets = new Set(
    relations.items.flatMap((r) => (r.beside ? [r.beside.itemId] : [])),
  );
  for (const request of [...input.requests].sort((a, b) => lexical(a.itemId, b.itemId))) {
    const item = placed.get(request.itemId),
      relation = relationMap.get(request.itemId)!;
    const target = scene.items.find((i) => i.id === relation.facing);
    if (!item || !target || item.anchor === 'WALL' || !canCheck(item.id)) continue;
    if (scene.items.some((g) => g.parentItemId === item.id)) continue;
    if (namedWallOf(relation) !== undefined || besideTargets.has(item.id)) continue;
    const itemDims = input.products.get(item.productId);
    if (relation.wallDefault && itemDims && backToSomeWall(item, itemDims, polygon)) continue;
    count(item.id, scene, true);
    const rotated = { ...item, rotationY: facingAngle(item, target) };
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
