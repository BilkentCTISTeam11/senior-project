import {
  SceneDocumentSchema,
  catalogCategoryForCaptureKey,
  effectiveAnchor,
  type AnchorType,
  type CapturedEdit,
  type CapturedObject,
  type CurtainRail,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import {
  CURTAIN_CATEGORIES,
  CURTAIN_RAIL_OVERHANG,
  capturedPermissions,
  capturedYawToGlbFront,
  curtainOnRail,
  railAt,
  railForWindow,
  railHeight,
  railOverWindow,
  ceilingElevationAt,
  clampFootprintToPolygon,
  countedPlacements,
  effectiveCapturedObjects,
  floorElevationAt,
  geometricSize,
  isHeightAdjustable,
  itemWallSegment,
  productDimsOf,
  validateScene,
  wallMountRefusal,
  wallsOf,
  type PlacementIssue,
  type ProductDims,
  type ProductDimsSource,
  type TemplateCatalog,
} from '@keyif/scene-engine';

/**
 * M9-1e part 2: the pure "trial build". Source scene + `m9_match trial plan` output + the plan's products in, a new scene
 * out: every chosen B object (and every member of its C group, which carries the same product) is replaced the way the
 * editor's `replaceCaptured` does it. Nothing here reads a file, a database or the network.
 *
 * Ports kept in step with the editor by hand (the API cannot import apps/web):
 *   - `buildPlacedItem`          apps/web/src/editor/buildPlacedItem.ts
 *   - `capturedReplaceRefusal`   apps/web/src/editor/editor.store.ts
 *   - `withCapturedEdit`         apps/web/src/editor/capturedEdits.ts
 * The spec pins the behaviour that matters (anchor, wall snap, clamp, merge of existing edits).
 */

// ---------------------------------------------------------------- plan.json (the parts the build reads)

export interface PlanCandidate {
  product_id: string;
  name: string;
  size_m?: number[];
  anchor?: string;
  score?: number;
  components?: {
    swapped?: boolean;
    scale?: number;
    height_off?: boolean;
    size_raw?: number;
  } & Record<string, unknown>;
}

export interface PlanGroup {
  id: string;
  category: string;
  members: string[];
  member_ids: string[];
  b_decision: string;
  candidates: PlanCandidate[];
}

export interface PlanObject {
  object: string;
  object_id: string;
  category: string;
  path: string;
  path_reason?: string;
  b_decision: string;
  label?: string;
  basis?: string;
  group: string;
  group_size: number;
  top3?: PlanCandidate[];
  a_candidate?: unknown;
  /** Curtain run (one window's panels merged by the planner): the product is placed at this wall point instead of the box. */
  place?: { x: number; z: number; width: number; members?: string[] };
  /** This box is another panel of the run whose first box is `merged_into`: it is hidden once that box is replaced. */
  merged_into?: string;
}

export interface TrialPlan {
  version: number;
  room_id: string;
  /** Owner ground truth by 8-character object id (`_notes` ignored); only the kitchen wiring reads it. */
  owner_labels?: Record<string, unknown>;
  objects: PlanObject[];
  groups: PlanGroup[];
}

/** A catalogue product as `GET /products/batch` returns it (the fields the build needs). */
export type TrialProduct = ProductDimsSource & {
  name: string;
  isBundle?: boolean;
  mountable?: boolean;
  asset?: {
    version?: number;
    glbUrl?: string | null;
    boundsWidth?: number | null;
    boundsDepth?: number | null;
    boundsHeight?: number | null;
    heightMap?: unknown;
  } | null;
};

// ---------------------------------------------------------------- result types

export type TrialStatus = 'replaced' | 'merged' | 'skipped';

export interface TrialRow {
  objectId: string;
  shortId: string;
  category: string;
  group: string;
  groupSize: number;
  path: string;
  status: TrialStatus;
  /** Why it was skipped (empty when replaced). */
  reason: string;
  productId: string | null;
  productName: string | null;
  itemId: string | null;
  /** The plan's score for the chosen product (the lower-scoring of two colliding replacements is the one dropped). */
  score: number | null;
  /** Set when the kitchen adapter handled this box (--kitchen): its status and reasons. */
  kitchen?: string;
  /** Always 1: a placed item has no scale field. */
  scale: 1;
  /** Signed percent error of the product's own size against the scanned box (w, d, h), scale 1, as the editor shows it. */
  sizeErrorPct: [number, number, number] | null;
  /** Planner matched this pair with width/depth swapped; the build places at the captured yaw as the editor does. */
  planSwapped: boolean;
  /** Planner flagged the box height as unreliable (RoomPlan heights). */
  planHeightOff: boolean;
  /** Curtains: the rail it hangs from (an existing one, a new one over a window, or a new ceiling korniş). */
  rail?: 'existing' | 'window' | 'ceiling';
  anchor: AnchorType | null;
}

export interface TrialOptions {
  /** Short or full object ids to leave untouched. */
  exclude?: ReadonlySet<string>;
  /** Object id -> reason: replacements the validation refused (see `blockedObjects`); skipped with that reason. */
  drop?: ReadonlyMap<string, string>;
  /** Id factory (tests); defaults to crypto.randomUUID. */
  newId?: () => string;
}

export interface TrialBuild {
  scene: SceneDocument;
  rows: TrialRow[];
  added: number;
  skipped: number;
}

// ---------------------------------------------------------------- port: capturedReplaceRefusal

const allowedAnchorsOf = (
  product: Pick<TrialProduct, 'anchorType' | 'allowedAnchors'>,
): AnchorType[] => product.allowedAnchors ?? [product.anchorType];

/** Why this scanned object cannot be replaced by this product (a stable code), or null when it can. */
export function replaceRefusal(
  room: RoomDocument,
  scene: SceneDocument,
  id: string,
  product: TrialProduct,
): string | null {
  const object = effectiveCapturedObjects(room, scene).find((o) => o.id === id && o.visible);
  if (!object || !capturedPermissions(object).replace)
    return 'not replaceable (hidden, already replaced, or role/anchor not allowed)';
  if (!product.asset?.glbUrl) return 'product has no 3D model';
  if (product.isBundle) return 'product is a bundle';
  const anchor = effectiveAnchor(object);
  if (!allowedAnchorsOf(product).includes(anchor)) return `product does not allow anchor ${anchor}`;
  if (anchor === 'WALL') {
    const refusal = wallMountRefusal(
      product,
      product.categorySlug,
      geometricSize(product),
      ceilingElevationAt(room, object.position.x, object.position.z),
      {
        walls: wallsOf(room.floorPolygon),
      },
    );
    if (!refusal.ok) return `wall mount refused: ${refusal.reason}`;
  }
  return null;
}

// ---------------------------------------------------------------- port: buildPlacedItem

export interface PlacementPose {
  position: { x: number; z: number; y?: number };
  rotationY: number;
}

/** Pure placement defaults shared by add and captured replacement; caller supplies identity. */
export function buildPlacedItem(
  room: RoomDocument,
  scene: SceneDocument,
  product: TrialProduct,
  pose: PlacementPose,
): Omit<PlacedItem, 'id'> {
  const size = geometricSize(product);
  const anchor = product.anchorType;
  let cx = pose.position.x;
  let cz = pose.position.z;
  let rotationY = pose.rotationY;
  let wallIndex: number | undefined;
  if (anchor === 'WALL') {
    const walls = wallsOf(room.floorPolygon);
    const candidates = walls.map((wall) => {
      const along = Math.max(
        0,
        Math.min(
          wall.length,
          (cx - wall.start[0]) * wall.dir[0] + (cz - wall.start[1]) * wall.dir[1],
        ),
      );
      const x = wall.start[0] + wall.dir[0] * along;
      const z = wall.start[1] + wall.dir[1] * along;
      const angle = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
      const angularDistance = Math.abs(
        Math.atan2(Math.sin(rotationY - angle), Math.cos(rotationY - angle)),
      );
      return { wall, along, distance: Math.hypot(cx - x, cz - z), angularDistance };
    });
    const chosen = candidates.reduce((best, next) => {
      if (next.distance < best.distance - 1e-9) return next;
      if (
        Math.abs(next.distance - best.distance) <= 1e-9 &&
        next.angularDistance < best.angularDistance
      )
        return next;
      return best;
    });
    const { wall } = chosen;
    const along = Math.max(
      Math.min(size.width / 2, wall.length / 2),
      Math.min(wall.length - size.width / 2, chosen.along),
    );
    wallIndex = wall.index;
    cx = wall.start[0] + wall.dir[0] * along + (wall.inwardNormal[0] * size.depth) / 2;
    cz = wall.start[1] + wall.dir[1] * along + (wall.inwardNormal[1] * size.depth) / 2;
    rotationY = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
  } else {
    const clamped = clampFootprintToPolygon(
      { cx, cz, width: size.width, depth: size.depth, rotationY },
      room.floorPolygon,
    );
    cx = clamped.cx;
    cz = clamped.cz;
  }
  const maxY = Math.max(0, ceilingElevationAt(room, cx, cz) - size.height);
  const y =
    anchor === 'CEILING'
      ? maxY
      : anchor === 'WALL'
        ? isHeightAdjustable({ ...product, anchor, fixtureType: product.fixtureType ?? '' })
          ? Math.max(0, Math.min(pose.position.y ?? 1.4, maxY))
          : maxY
        : floorElevationAt(room, cx, cz);
  return {
    productId: product.id,
    variantId: null,
    assetVersion: product.asset?.version ?? 1,
    position: { x: cx, y, z: cz },
    rotationY,
    anchor,
    origin: 'MANUAL',
    ...(wallIndex !== undefined ? { wallIndex } : {}),
  };
}

// ---------------------------------------------------------------- port: withCapturedEdit (replace case)

/** Merge `replacedByItemId` into the existing edit of `id` (a move or hide stays), exactly like the editor's helper. */
export function withReplacement(scene: SceneDocument, id: string, itemId: string): SceneDocument {
  const previous = scene.capturedEdits?.find((edit) => edit.capturedId === id);
  const edit: CapturedEdit = { ...previous, capturedId: id, replacedByItemId: itemId };
  const edits = (scene.capturedEdits ?? []).filter((candidate) => candidate.capturedId !== id);
  edits.push(edit);
  return { ...scene, capturedEdits: edits };
}

// ---------------------------------------------------------------- curtains (57-D: a curtain hangs only from a rail)

/** A window on the curtain's wall within this distance of the curtain's span takes the rail. */
const CURTAIN_WINDOW_REACH = 0.5;

/**
 * Hangs a wall-snapped curtain item the way the editor does (`hangCurtains`): on the rail at its spot, else on a new rail over
 * the nearest window of its wall (`railForWindow`; the curtain keeps its spot, clamped onto the rail), else on a new ceiling korniş over the curtain
 * itself (the scan saw a curtain where RoomPlan saw no window). Returns the scene with any new rail and the hung item.
 */
export function hangTrialCurtain(
  room: RoomDocument,
  scene: SceneDocument,
  item: PlacedItem,
  product: TrialProduct,
  newId: () => string,
): { scene: SceneDocument; item: PlacedItem; rail: 'existing' | 'window' | 'ceiling' } {
  // A trial curtain is a free WALL item (never a run member): the resolver returns its wallIndex segment, indexed exactly as
  // buildPlacedItem chose it.
  const wall = itemWallSegment(item, room, null, wallsOf(room.floorPolygon));
  if (!wall) return { scene, item, rail: 'existing' };
  const size = geometricSize(product);
  let along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
  const rails = scene.curtainRails ?? [];
  let rail = railAt(rails, item.wallIndex, along);
  let kind: 'existing' | 'window' | 'ceiling' = 'existing';
  if (!rail) {
    const window = room.openings
      .filter((o) => o.type === 'WINDOW' && o.wallIndex === item.wallIndex)
      .map((o) => ({
        o,
        gap: Math.max(0, o.offset - (along + size.width / 2), along - size.width / 2 - (o.offset + o.width)),
      }))
      .filter((c) => c.gap <= CURTAIN_WINDOW_REACH)
      .sort((a, b) => a.gap - b.gap)[0]?.o;
    if (window) {
      const over = railOverWindow(rails, window);
      rail = over ?? railForWindow(window, wall, room, newId(), 'WALL', rails);
      // like the editor: the curtain keeps its own spot and is only kept on the rail (curtainOnRail clamps it), so two
      // unmerged panels of one wide window stay apart instead of both centring on the window
      kind = over ? 'existing' : 'window';
    } else {
      let start = Math.max(0, along - size.width / 2 - CURTAIN_RAIL_OVERHANG);
      let end = Math.min(wall.length, along + size.width / 2 + CURTAIN_RAIL_OVERHANG);
      // trimmed against the wall's other rails, as railForWindow does: rails never overlap
      for (const r of rails) {
        if (r.wallIndex !== item.wallIndex) continue;
        if (r.offset + r.length <= along + 1e-6) start = Math.max(start, r.offset + r.length);
        else if (r.offset >= along - 1e-6) end = Math.min(end, r.offset);
      }
      const draft: CurtainRail = {
        id: newId(),
        wallIndex: item.wallIndex!,
        offset: start,
        length: Math.max(0.3, end - start),
        height: ceilingElevationAt(room, item.position.x, item.position.z),
        mount: 'CEILING',
      };
      rail = { ...draft, height: railHeight(draft, room) };
      kind = 'ceiling';
    }
  }
  const hung = curtainOnRail(rail, wall, along, size.height, railHeight(rail, room), size.width);
  const known = rails.some((r) => r.id === rail.id);
  return {
    scene: known ? scene : { ...scene, curtainRails: [...rails, rail] },
    item: { ...item, position: { x: hung.x, y: hung.y, z: hung.z } },
    rail: kind,
  };
}

// ---------------------------------------------------------------- curtain boxes over doors

/** A DOOR narrower than this is an interior door; a wider one (a balcony double door) keeps its curtain. */
export const CURTAIN_DOOR_MAX_WIDTH = 1.2;
/** A curtain box is dropped when at least this share of its width lies over such a door. */
export const CURTAIN_DOOR_OVERLAP = 0.5;
export const CURTAIN_OVER_DOOR_REASON = 'curtain box over a door (detector false positive)';

/** A capture category that lands in a scene-engine curtain catalogue category (`CURTAIN_CATEGORIES`, today `textiles.curtain` -> perde). */
export const isCurtainCapture = (category: string): boolean =>
  CURTAIN_CATEGORIES.has(catalogCategoryForCaptureKey(category) ?? '');

/**
 * The interior door (narrower than `CURTAIN_DOOR_MAX_WIDTH`) that at least half of a wall-snapped curtain box's width lies over,
 * or null. `span` is the box's width along the wall (the plan run's width, else the box's longer horizontal side); the snapped
 * item gives the centre along its wall. A curtain never hangs over a door, so such a box is a detector false positive.
 */
export function doorUnderCurtainBox(
  room: RoomDocument,
  item: Pick<PlacedItem, 'id' | 'position' | 'wallIndex' | 'runId'>,
  span: number,
): RoomDocument['openings'][number] | null {
  if (item.wallIndex === undefined || !(span > 0)) return null;
  // a trial curtain is a free WALL item (never a run member): the resolver gives its wallIndex segment
  const wall = itemWallSegment(item, room, null, wallsOf(room.floorPolygon));
  if (!wall) return null;
  const along =
    (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
  const from = along - span / 2;
  const to = along + span / 2;
  for (const o of room.openings) {
    if (o.type !== 'DOOR' || o.wallIndex !== item.wallIndex || o.width >= CURTAIN_DOOR_MAX_WIDTH) continue;
    const overlap = Math.min(to, o.offset + o.width) - Math.max(from, o.offset);
    if (overlap >= CURTAIN_DOOR_OVERLAP * span - 1e-9) return o;
  }
  return null;
}

// ---------------------------------------------------------------- the build

const defaultNewId = (): string => globalThis.crypto.randomUUID();

const pct = (product: number, object: number): number =>
  object > 0 ? Math.round(((product - object) / object) * 1000) / 10 : 0;

/**
 * The product a plan object takes: its C group's rank-1 candidate (all members of a group carry the same product), or
 * null with the reason. Only `path: "B"` objects whose group decision is `benzer` qualify; A-candidates and keep-box stay.
 */
export function chosenCandidate(
  obj: PlanObject,
  groups: ReadonlyMap<string, PlanGroup>,
): { candidate: PlanCandidate } | { reason: string } {
  if (obj.path === 'A-candidate')
    return { reason: 'A-candidate: left to the kitchen adapter (--kitchen), box kept' };
  if (obj.path !== 'B') return { reason: `keep-box: ${obj.path_reason || obj.path}` };
  if (obj.b_decision !== 'benzer')
    return { reason: `keep-box: ${obj.path_reason || obj.b_decision}` };
  const group = groups.get(obj.group);
  if (!group) return { reason: `plan has no group ${obj.group}` };
  if (group.b_decision !== 'benzer')
    return { reason: `group ${group.id} decision is ${group.b_decision}` };
  const candidate = group.candidates[0];
  if (!candidate) return { reason: `group ${group.id} has no candidate` };
  return { candidate };
}

/**
 * Pure: source scene + plan + products -> new scene. The source scene is never mutated. Existing `capturedEdits` are merged
 * (a move on a replaced object stays; edits on other objects are untouched). Items are appended after the existing ones.
 */
export function buildTrialScene(input: {
  room: RoomDocument;
  scene: SceneDocument;
  plan: TrialPlan;
  products: ReadonlyMap<string, TrialProduct>;
  options?: TrialOptions;
}): TrialBuild {
  const { room, plan, products } = input;
  const newId = input.options?.newId ?? defaultNewId;
  const exclude = input.options?.exclude ?? new Set<string>();
  const groups = new Map(plan.groups.map((g) => [g.id, g]));
  const rawIds = new Set(room.capturedObjects.map((o) => o.id));
  let scene = input.scene;
  const rows: TrialRow[] = [];
  const mergedRows: { obj: PlanObject; row: TrialRow }[] = [];

  for (const obj of plan.objects) {
    const row: TrialRow = {
      objectId: obj.object_id,
      shortId: obj.object,
      category: obj.category,
      group: obj.group,
      groupSize: obj.group_size,
      path: obj.path,
      status: 'skipped',
      reason: '',
      productId: null,
      productName: null,
      score: null,
      itemId: null,
      scale: 1,
      sizeErrorPct: null,
      planSwapped: false,
      planHeightOff: false,
      anchor: null,
    };
    rows.push(row);
    const skip = (reason: string) => {
      row.reason = reason;
    };

    if (exclude.has(obj.object) || exclude.has(obj.object_id)) {
      skip('excluded by --exclude');
      continue;
    }
    const dropped = input.options?.drop?.get(obj.object_id);
    if (dropped) {
      skip(`dropped: ${dropped}`);
      continue;
    }
    const chosen = chosenCandidate(obj, groups);
    if ('reason' in chosen) {
      skip(chosen.reason);
      continue;
    }
    if (obj.merged_into) {
      mergedRows.push({ obj, row });
      continue;
    }
    const { candidate } = chosen;
    row.productId = candidate.product_id;
    row.productName = candidate.name;
    row.score = typeof candidate.score === 'number' ? candidate.score : null;
    row.planSwapped = candidate.components?.swapped === true;
    row.planHeightOff = candidate.components?.height_off === true;
    if (!rawIds.has(obj.object_id)) {
      skip('object is not in the room document');
      continue;
    }
    const product = products.get(candidate.product_id);
    if (!product) {
      skip('product not returned by the catalogue (unavailable or hidden)');
      continue;
    }
    const refusal = replaceRefusal(room, scene, obj.object_id, product);
    if (refusal) {
      skip(refusal);
      continue;
    }
    // Exactly `replaceCaptured`: the effective (possibly moved) object is the pose, the anchor is the scanned one.
    const object = effectiveCapturedObjects(room, scene).find(
      (o) => o.id === obj.object_id,
    )! as CapturedObject;
    const anchor = effectiveAnchor(object);
    let item: PlacedItem = {
      id: newId(),
      ...buildPlacedItem(
        room,
        scene,
        { ...product, anchorType: anchor },
        {
          position: obj.place
            ? { x: obj.place.x, z: obj.place.z, y: object.position.y }
            : object.position,
          rotationY: capturedYawToGlbFront(object.rotationY),
        },
      ),
    };
    if (isCurtainCapture(obj.category) && item.anchor === 'WALL') {
      const span = obj.place?.width ?? Math.max(object.width, object.depth);
      const door = doorUnderCurtainBox(room, item, span);
      if (door) {
        skip(
          `${CURTAIN_OVER_DOOR_REASON}: door ${door.id.slice(0, 8)} ${Math.round(door.width * 100)}x${Math.round(door.height * 100)} cm on wall ${door.wallIndex}` +
            ` (rule: door < ${Math.round(CURTAIN_DOOR_MAX_WIDTH * 100)} cm, >= ${Math.round(CURTAIN_DOOR_OVERLAP * 100)}% of the box over it)`,
        );
        continue;
      }
    }
    if (
      CURTAIN_CATEGORIES.has(product.categorySlug ?? '') &&
      item.anchor === 'WALL' &&
      item.wallIndex !== undefined
    ) {
      const hung = hangTrialCurtain(room, scene, item, product, newId);
      scene = hung.scene;
      item = hung.item;
      row.rail = hung.rail;
    }
    scene = withReplacement({ ...scene, items: [...scene.items, item] }, obj.object_id, item.id);
    const size = geometricSize(product);
    row.status = 'replaced';
    row.itemId = item.id;
    row.anchor = anchor;
    row.sizeErrorPct = [
      pct(size.width, object.width),
      pct(size.depth, object.depth),
      pct(size.height, object.height),
    ];
  }
  // The other panels of a curtain run: hidden when (and only when) the run's first box was replaced.
  for (const { obj, row } of mergedRows) {
    const primary = rows.find((r) => r.objectId === obj.merged_into);
    if (!primary || primary.status !== 'replaced' || !primary.itemId) {
      row.reason = `merged into ${String(obj.merged_into).slice(0, 8)}, which was not replaced`;
      continue;
    }
    if (!rawIds.has(obj.object_id)) {
      row.reason = 'object is not in the room document';
      continue;
    }
    const previous = scene.capturedEdits?.find((edit) => edit.capturedId === obj.object_id);
    if (previous?.replacedByItemId) {
      row.reason = 'already replaced';
      continue;
    }
    const edits = (scene.capturedEdits ?? []).filter((edit) => edit.capturedId !== obj.object_id);
    scene = { ...scene, capturedEdits: [...edits, { ...previous, capturedId: obj.object_id, hidden: true }] };
    row.status = 'merged';
    row.itemId = primary.itemId;
    row.reason = `hidden: same curtain as ${primary.shortId}`;
  }
  const added = rows.filter((r) => r.status === 'replaced').length;
  return { scene, rows, added, skipped: rows.filter((r) => r.status === 'skipped').length };
}

// ---------------------------------------------------------------- validation

export interface TrialValidation {
  schemaOk: boolean;
  schemaError?: string;
  blocks: PlacementIssue[];
  warnings: PlacementIssue[];
  placements: number;
}

/**
 * `SceneDocumentSchema` + the engine's `validateScene` with the same product dims the server derives. This is the local
 * approximation (no stored-scene baselines or catalogue options); the API's `check` is the authoritative answer.
 */
export function validateTrialScene(
  room: RoomDocument,
  scene: SceneDocument,
  products: ReadonlyMap<string, TrialProduct>,
  extra: { dims?: ReadonlyMap<string, ProductDims>; templates?: TemplateCatalog } = {},
): TrialValidation {
  const parsed = SceneDocumentSchema.safeParse(scene);
  const dims = new Map<string, ProductDims>();
  for (const item of scene.items) {
    const product = products.get(item.productId);
    if (product && !dims.has(product.id)) dims.set(product.id, productDimsOf(product));
  }
  for (const [id, d] of extra.dims ?? []) if (!dims.has(id)) dims.set(id, d);
  const result = validateScene(
    room,
    scene,
    dims,
    extra.templates ? { templates: extra.templates } : {},
  );
  return {
    schemaOk: parsed.success,
    ...(parsed.success
      ? {}
      : {
          schemaError: parsed.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; '),
        }),
    blocks: result.issues.filter((i) => i.severity === 'BLOCK'),
    warnings: result.issues.filter((i) => i.severity === 'WARNING'),
    placements: countedPlacements(scene, room),
  };
}

/**
 * The replacements behind BLOCK issues: object id -> reason. A BLOCK names placed item ids; each item that this build added is
 * traced back to its object. The caller feeds the result into `options.drop` and rebuilds, until no BLOCK is left, so the scene
 * the API is asked to save is one it accepts (a save with a BLOCK is a 400).
 */
export function blockedObjects(
  rows: readonly TrialRow[],
  issues: readonly (Pick<PlacementIssue, 'severity' | 'itemIds'> & { code: string })[],
): Map<string, string> {
  const byItem = new Map(rows.flatMap((r) => (r.itemId ? [[r.itemId, r] as const] : [])));
  const order = new Map(rows.map((r, n) => [r.objectId, n] as const));
  const out = new Map<string, string>();
  for (const issue of issues) {
    if (issue.severity !== 'BLOCK') continue;
    const ours = issue.itemIds.flatMap((id) => {
      const row = byItem.get(id);
      return row ? [row] : [];
    });
    if (!ours.length || ours.some((r) => out.has(r.objectId))) continue;
    // Two of our replacements collide: only the lower-scoring one goes (ties: the later one), the other may be fine alone.
    const victim = ours.reduce((worst, next) => {
      const w = worst.score ?? -Infinity;
      const n = next.score ?? -Infinity;
      if (n < w) return next;
      if (n === w && order.get(next.objectId)! > order.get(worst.objectId)!) return next;
      return worst;
    });
    out.set(victim.objectId, `BLOCK ${issue.code}`);
  }
  return out;
}
