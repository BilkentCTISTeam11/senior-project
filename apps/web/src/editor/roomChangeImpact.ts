/**
 * Task 61 (B4, Part C input): what a proposed room edit would do to the current design, before it is saved. Runs
 * the same pipeline `setRoom` applies (`relevelForRoom`) and diffs the result plus the new validation issues.
 * Pure; the room form calls it debounced for a parseable, in-range draft (N1).
 */
import {
  effectiveProduct,
  geometricSize,
  itemDims,
  dropOf,
  isAboveCeiling,
  isCurtain,
  isHangingItem,
  capturedOverflows,
  openingsAboveCeiling,
  effectiveCeilingRecess,
  newRecessDropOffenders,
  recessDropFailures,
  verticalFit,
  type PlacementIssue,
  type PreviousAnchors,
  type PreviousSurfaceBindings,
  type TemplateCatalog,
  type WallSpanRemap,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { dimsOf, emptyFurnitureBaseline, relevelForRoom, validateEditorScene } from './editor.store';
import { type EditorFurnitureBaseline } from './runs';

export interface RoomChangeImpact {
  /** The design as it would be after the edit (what `setRoom` will commit). */
  scene: SceneDocument;
  /**
   * Task 61-H: items that the edit puts above the ceiling, or further above it ("new or worse"), after the design has
   * adapted (`relevelForRoom`), by the validator's own predicate (`verticalFit`). Includes too-tall products.
   */
  aboveCeiling: string[];
  /** Owner Q2: visible captured objects of this design newly (or further) above the ceiling. */
  capturedAbove: string[];
  /**
   * CV2-04g (S2b): recessed ceiling spots the edit leaves without their drop (the drop got shallower, moved away or was
   * removed), by the shared `newRecessDropOffenders` predicate the server's room-save gate uses. Blocks the save; nothing is clamped.
   */
  recessSpots: string[];
  /** LV-8d-3: the part of `recessSpots` whose plane became a thin slab (a cloud or a cove lip takes no recessed spot): its own copy. */
  recessSlabSpots?: string[];
  /** Room-wall doors/windows newly (or further) above the new ceiling height (`openingsAboveCeiling`). */
  openings: string[];
  /** Chandeliers/pendants whose drop gets shorter (D4) or that go flush. */
  shortened: string[];
  /** Wall items (not curtains) moved down under the new ceiling. */
  loweredWallItems: string[];
  /** Curtain rails whose rod goes down. */
  railsLowered: string[];
  /** Every validation issue of the new state that the current state does not have (code + items). */
  newIssues: PlacementIssue[];
  /** How many of `newIssues` are BLOCKs (the design would not save until they are fixed). */
  newBlocks: number;
  /**
   * Task 61-H (owner Q3): the items of the other new BLOCKs (an item left outside a shrunk room, a wall item lowered
   * into a door's frame zone), with the first such issue's code as the reason. `aboveCeiling` items are not repeated.
   * Every entry blocks the room save, like `aboveCeiling`, `capturedAbove` and `openings`.
   */
  blocked: { id: string; code: PlacementIssue['code'] }[];
}

const key = (issue: Pick<PlacementIssue, 'code' | 'itemIds'>) => `${issue.code}|${[...issue.itemIds].sort().join(',')}`;
const MOVED = 1e-4;

export function roomChangeImpact(
  oldRoom: RoomDocument,
  newRoom: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  baselines: {
    previousAnchors?: PreviousAnchors;
    previousSurfaceBindings?: PreviousSurfaceBindings;
    /** Merge with CV3: the open design's custom-furniture baseline and template catalogue (kitchen runs). */
    customFurnitureBaseline?: EditorFurnitureBaseline;
    templates?: TemplateCatalog;
    /** Review fix: a rectangle resize carries the rails that follow no window with the wall spans, exactly as the save does. */
    wallSpanRemap?: WallSpanRemap;
  } = {},
): RoomChangeImpact {
  const customBaseline = baselines.customFurnitureBaseline ?? emptyFurnitureBaseline();
  const next = relevelForRoom(oldRoom, newRoom, scene, products, {
    templates: baselines.templates ?? customBaseline.templates ?? new Map(),
    runPoses: customBaseline.runPoses,
  }, undefined, baselines.wallSpanRemap);
  const validate = (room: RoomDocument, s: SceneDocument) =>
    validateEditorScene(
      room,
      s,
      products,
      baselines.previousAnchors ?? new Map(),
      baselines.previousSurfaceBindings ?? new Map(),
      customBaseline,
      { skipWalkway: true },
    );
  const known = new Set(validate(oldRoom, scene).issues.map(key));
  const newIssues = validate(newRoom, next).issues.filter((issue) => !known.has(key(issue)));
  const before = new Map(scene.items.map((item) => [item.id, item]));

  const shortened: string[] = [];
  const loweredWallItems: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    const product = effectiveProduct(item, products[item.productId]);
    if (!old || !product) continue;
    if (isHangingItem(item, product)) {
      const size = geometricSize(product);
      if (dropOf(newRoom, item, size) < dropOf(oldRoom, old, size) - MOVED) shortened.push(item.id);
    } else if (
      item.anchor === 'WALL' &&
      !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug }) &&
      item.position.y < old.position.y - MOVED
    ) {
      loweredWallItems.push(item.id);
    }
  }
  const oldRails = new Map((scene.curtainRails ?? []).map((rail) => [rail.id, rail]));
  const railsLowered = (next.curtainRails ?? [])
    .filter((rail) => {
      const old = oldRails.get(rail.id);
      return old !== undefined && rail.height < old.height - MOVED;
    })
    .map((rail) => rail.id);
  // 61-H: the same predicate as the validator and the server, "new or worse" against the current state.
  // Merge with CV3: configured items (kitchen modules) at their configured size.
  const aboveCeiling: string[] = [];
  const dims = dimsOf(products);
  for (const item of next.items) {
    const d = itemDims(item, dims);
    if (!d) continue;
    const fit = verticalFit(newRoom, next, item, d, effectiveCeilingRecess(next, item, d, newRoom));
    if (!isAboveCeiling(fit)) continue;
    const old = before.get(item.id);
    const was = old ? verticalFit(oldRoom, scene, old, d, effectiveCeilingRecess(scene, old, d, oldRoom)) : null;
    if (fit.overflow > Math.max(0, was && !was.belowFloor ? was.overflow : 0) + 1e-6) aboveCeiling.push(item.id);
  }
  const capturedBefore = capturedOverflows(oldRoom, scene);
  const capturedAbove = [...capturedOverflows(newRoom, next)]
    .filter(([id, overflow]) => overflow > Math.max(0, capturedBefore.get(id) ?? 0) + 1e-6)
    .map(([id]) => id);
  const recessSpots = newRecessDropOffenders(oldRoom, newRoom, next, dims);
  const slabFailures = recessSpots.length > 0 ? recessDropFailures(newRoom, next, dims) : null;
  const recessSlabSpots = recessSpots.filter((id) => slabFailures?.get(id)?.reason === 'recess-slab');
  const above = new Set([...aboveCeiling, ...recessSpots]);
  const blocked = new Map<string, PlacementIssue['code']>();
  for (const issue of newIssues) {
    if (issue.severity !== 'BLOCK') continue;
    for (const id of issue.itemIds) if (!above.has(id) && !blocked.has(id)) blocked.set(id, issue.code);
  }

  return {
    scene: next,
    aboveCeiling,
    capturedAbove,
    recessSpots,
    ...(recessSlabSpots.length > 0 ? { recessSlabSpots } : {}),
    openings: openingsAboveCeiling(oldRoom, newRoom).map((o) => o.id),
    shortened,
    loweredWallItems,
    railsLowered,
    newIssues,
    newBlocks: newIssues.filter((i) => i.severity === 'BLOCK').length,
    blocked: [...blocked].map(([id, code]) => ({ id, code })),
  };
}
