/**
 * MOD-3b: the pure part of editing a placed modular group (composition). Kept out of `editor.store.ts` so each rule is
 * testable once; the store wires them into its mutators (`compositionOf` is the one guard, MOD-3 §3.2).
 *
 * Nothing here reads the store. The engine owns the geometry (`moveComposition`, `rotateComposition`, `clampComposition`,
 * `applyCompositionLayout`); this file owns only which group an item belongs to, whether the editor may edit it, and the
 * item/record bookkeeping around a group operation.
 */
import {
  applyCompositionLayout,
  clampComposition,
  clampFootprintToPolygon,
  compositionBounds,
  structureCorners,
  effectiveFinish,
  modularMappingKey,
  structuralCompositionIssues,
  type ModularCatalog,
  type ModularCatalogEntry,
} from '@keyif/scene-engine';
import type {
  Composition,
  ModularSystemRevPayload,
  PlacedItem,
  RoomDocument,
  SceneDocument,
} from '@keyif/scene-schema';

/** Degrees one Döndür press turns the group (the non-drag alternative of the viewport turn, WCAG 2.5.7). */
export const GROUP_TURN_DEGREES = 15;
/** Metres one arrow key moves the group (`editorShortcuts.ts`). */
export const GROUP_NUDGE = 0.05;

/** The notice for every path a group member refuses (MOD-3 §3.2): "Grubu yapılandır". */
export const CONFIGURE_GROUP = 'editor.modular.configureGroup';

type SceneLike = Pick<SceneDocument, 'items' | 'compositions'>;

/** The group record an item is a member of (listed in its `modules` and named by its `compositionId`), or null. */
export function compositionOfItem(scene: SceneLike | null | undefined, itemId: string): Composition | null {
  const item = scene?.items.find((i) => i.id === itemId);
  if (!scene || item?.compositionId === undefined) return null;
  const comp = scene.compositions?.find((c) => c.id === item.compositionId);
  return comp?.modules.some((m) => m.itemId === itemId) ? comp : null;
}

/**
 * MOD-FIX-01 B: the items `compositionOfItem` would place in this group (listed in its `modules` and naming it by
 * `compositionId`), for the group outline. Empty when no group is selected or the record is missing.
 */
export function groupMemberIds(scene: SceneLike | null | undefined, compositionId: string | null): ReadonlySet<string> {
  const comp = compositionId === null ? undefined : scene?.compositions?.find((c) => c.id === compositionId);
  if (!scene || !comp) return EMPTY_MEMBERS;
  const listed = new Set(comp.modules.map((m) => m.itemId));
  return new Set(scene.items.filter((i) => i.compositionId === comp.id && listed.has(i.id)).map((i) => i.id));
}
const EMPTY_MEMBERS: ReadonlySet<string> = new Set();

/** An item that claims a group (even one whose record is missing or does not list it): it is never moved on its own. */
export const claimsGroup = (item: Pick<PlacedItem, 'compositionId'> | undefined): boolean => item?.compositionId !== undefined;

/** The loaded revision payload a group is pinned to, or null (a pairs miss, an omitted system or an unparsed payload). */
export function revisionOf(catalog: ModularCatalog | null, comp: Pick<Composition, 'systemId' | 'systemRev'>): ModularSystemRevPayload | null {
  return catalog?.get(comp.systemId)?.revisions.get(comp.systemRev) ?? null;
}

/** What the editor may do with one group. `layout` = move, turn, re-clamp; `configure` = finishes and Yeniden yapılandır. */
export interface GroupAccess {
  comp: Composition;
  entry: ModularCatalogEntry | null;
  rev: ModularSystemRevPayload | null;
  /** `structuralCompositionIssues` names this group (its record and members do not agree). */
  structural: boolean;
  /** The pinned revision payload is unavailable: the group cannot be laid out. */
  unavailable: boolean;
  /** Only "Dağıt" and "Kanepeyi sil" are offered (red outline): structural, or the revision is unavailable. */
  readOnly: boolean;
  canLayout: boolean;
  canConfigure: boolean;
}

export function groupAccess(
  scene: SceneLike,
  catalog: ModularCatalog | null,
  comp: Composition,
  options: { enabled: boolean },
): GroupAccess {
  const entry = catalog?.get(comp.systemId) ?? null;
  const rev = entry?.revisions.get(comp.systemRev) ?? null;
  const structural = structuralCompositionIssues(scene).some((issue) => issue.details?.compositionId === comp.id);
  const unavailable = rev === null;
  const readOnly = structural || unavailable;
  return {
    comp,
    entry,
    rev,
    structural,
    unavailable,
    readOnly,
    canLayout: !readOnly,
    // A non-ACTIVE system keeps its group as it is (finish picks and Yeniden yapılandır are disabled, MOD-3 §3.1).
    canConfigure: !readOnly && options.enabled && entry?.status === 'ACTIVE',
  };
}

/** `scene` with the record of `comp` replaced. */
export const withComposition = (scene: SceneDocument, comp: Composition): SceneDocument => ({
  ...scene,
  compositions: (scene.compositions ?? []).map((c) => (c.id === comp.id ? comp : c)),
});

const sameTransform = (a: Composition, b: Composition): boolean =>
  Math.abs(a.position.x - b.position.x) < 1e-9 && Math.abs(a.position.z - b.position.z) < 1e-9 && Math.abs(a.rotationY - b.rotationY) < 1e-9;

export type RelayoutResult =
  | { ok: true; scene: SceneDocument; comp: Composition; changed: boolean }
  | { ok: false; reason: 'layout' | 'outside' };

/**
 * One group operation's geometry: clamp the new group transform into the room, then let `applyCompositionLayout` (the only
 * writer of member transforms) write the members, their `y` and the guests that stand on them. `changed` is false when the
 * result is the group as it already was (a drop that changes nothing must not make an undo step). `avoidStructures` (task 64,
 * move, nudge, drop and new group only): `'slide'` keeps the group on the side of a column or interior wall it came from
 * (`before` is where it is now), `'nearest'` (a new group) puts it at the nearest free position. `snap` (default `true`,
 * MOD-FIX-01 C) is the clamp's wall snap: rotate and remove-module pass `false` so a group near a wall is only kept inside the
 * room and never pulled to it.
 */
export function relayoutGroup(
  scene: SceneDocument,
  room: RoomDocument,
  rev: ModularSystemRevPayload,
  before: Composition,
  proposed: Composition,
  options: { avoidStructures?: 'slide' | 'nearest'; snap?: boolean } = {},
): RelayoutResult {
  // Task 64: only group move, nudge, drop and a new group stop at columns and interior walls. Rotate, resize and edit keep the
  // plain room clamp (validation reports a collision they cause), as does `reclampGroups` below.
  const avoid = options.avoidStructures
    ? {
        obstacles: (room.structures ?? []).map((s) => structureCorners(s)),
        ...(options.avoidStructures === 'slide' ? { from: before } : {}),
      }
    : undefined;
  const clamp = clampComposition(proposed, rev, room, avoid, { snap: options.snap ?? true });
  if (!clamp.ok) return clamp;
  const record = withComposition(scene, clamp.comp);
  const laid = applyCompositionLayout(record, clamp.comp.id, rev, room);
  return { ok: true, scene: laid, comp: clamp.comp, changed: !sameTransform(before, clamp.comp) || laid !== record };
}

/**
 * `setRoom` (MOD-3 §3.2): a group whose bounding rectangle no longer fits the new room is re-clamped once as a whole and
 * its members' `y` re-derived. A group that still fits is left exactly where it is (no snapping on an unrelated room
 * edit); one that cannot be clamped keeps its transform and the validator reports it.
 */
export function reclampGroups(scene: SceneDocument, room: RoomDocument, catalog: ModularCatalog | null): SceneDocument {
  let next = scene;
  for (const comp of scene.compositions ?? []) {
    const rev = revisionOf(catalog, comp);
    const bounds = rev ? compositionBounds(comp, rev) : null;
    if (!rev || !bounds) continue;
    const { minX, maxX, minZ, maxZ } = bounds.rect;
    const rect = { cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, width: maxX - minX, depth: maxZ - minZ, rotationY: 0 };
    const inside = clampFootprintToPolygon(rect, room.floorPolygon);
    if (Math.abs(inside.cx - rect.cx) < 1e-6 && Math.abs(inside.cz - rect.cz) < 1e-6) continue;
    const moved = relayoutGroup(next, room, rev, comp, comp);
    if (moved.ok) next = moved.scene;
  }
  return next;
}

/** The finishes a module can take, with the product each maps to (the variant picker of a member is filtered to these). */
export interface ModuleFinishTarget {
  finishKey: string;
  productId: string;
  variantId: string | null;
}

export function moduleFinishTargets(entry: ModularCatalogEntry, rev: ModularSystemRevPayload, moduleKey: string): ModuleFinishTarget[] {
  return rev.finishes.flatMap((finish) => {
    const target = entry.mapping.get(modularMappingKey(moduleKey, finish.key));
    return target ? [{ finishKey: finish.key, productId: target.productId, variantId: target.variantId }] : [];
  });
}

/** The finish of `moduleKey` that a picked product (and variant) corresponds to, or null. A variant pick needs the same product. */
export function finishForPick(
  entry: ModularCatalogEntry,
  rev: ModularSystemRevPayload,
  moduleKey: string,
  pick: { productId: string; variantId: string | null },
): string | null {
  const targets = moduleFinishTargets(entry, rev, moduleKey).filter((t) => t.productId === pick.productId);
  return (
    targets.find((t) => t.variantId === pick.variantId)?.finishKey ??
    // A product pick (no variant given) takes the product's plain target, else its first mapped one.
    (pick.variantId === null ? (targets.find((t) => t.variantId === null) ?? targets[0])?.finishKey : undefined) ??
    null
  );
}

/**
 * The member items of a group, with the product, variant and asset version each module's effective finish maps to.
 * `existing` items keep their id and everything else (pose, guests); a missing product in `assetVersionOf` yields null.
 */
export function syncMemberProducts(
  scene: SceneDocument,
  comp: Composition,
  entry: ModularCatalogEntry,
  assetVersionOf: (productId: string) => number | null,
): SceneDocument | { error: 'unmapped' | 'products' } {
  const byId = new Map(scene.items.map((i) => [i.id, i]));
  const next = new Map<string, PlacedItem>();
  for (const module of comp.modules) {
    const target = entry.mapping.get(modularMappingKey(module.moduleKey, effectiveFinish(comp, module)));
    if (!target) return { error: 'unmapped' };
    const version = assetVersionOf(target.productId);
    if (version === null) return { error: 'products' };
    const item = byId.get(module.itemId);
    const base: PlacedItem = item ?? {
      id: module.itemId,
      productId: target.productId,
      variantId: target.variantId,
      assetVersion: version,
      position: { x: 0, y: 0, z: 0 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    };
    next.set(module.itemId, {
      ...base,
      productId: target.productId,
      variantId: target.variantId,
      assetVersion: version,
      compositionId: comp.id,
    });
  }
  const known = new Set(scene.items.map((i) => i.id));
  return {
    ...scene,
    items: [...scene.items.map((i) => next.get(i.id) ?? i), ...[...next.values()].filter((i) => !known.has(i.id))],
  };
}

/** A scene produced by `syncMemberProducts`, or its error. */
export const isSyncError = (result: SceneDocument | { error: 'unmapped' | 'products' }): result is { error: 'unmapped' | 'products' } =>
  'error' in result;
