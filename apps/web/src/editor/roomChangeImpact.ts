/**
 * Task 61 (B4, Part C input): what a proposed room edit would do to the current design, before it is saved. Runs
 * the same pipeline `setRoom` applies (`relevelForRoom`) and diffs the result plus the new validation issues.
 * Pure; the room form calls it debounced for a parseable, in-range draft (N1).
 */
import {
  geometricSize,
  dropOf,
  isCurtain,
  isHangingItem,
  type PlacementIssue,
  type PreviousAnchors,
  type PreviousSurfaceBindings,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { relevelForRoom, validateEditorScene } from './editor.store';

export interface RoomChangeImpact {
  /** The design as it would be after the edit (what `setRoom` will commit). */
  scene: SceneDocument;
  /** Items that become too tall for the room (`TOO_TALL_FOR_ROOM`, new with this edit). */
  tooTall: string[];
  /** Room-wall doors/windows whose head would be above the new ceiling height and was not above the old one. */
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
   * Review C1: the items in those new BLOCKs (e.g. a 2.10 m wardrobe on a raised area under a 2.20 m ceiling, or a
   * wall item lowered into a door's frame zone). The room saves, but design autosave fails until they move, so the
   * form shows them and asks "Yine de kaydet".
   */
  blocked: string[];
}

const key = (issue: Pick<PlacementIssue, 'code' | 'itemIds'>) => `${issue.code}|${[...issue.itemIds].sort().join(',')}`;
const MOVED = 1e-4;

export function roomChangeImpact(
  oldRoom: RoomDocument,
  newRoom: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  baselines: { previousAnchors?: PreviousAnchors; previousSurfaceBindings?: PreviousSurfaceBindings } = {},
): RoomChangeImpact {
  const next = relevelForRoom(oldRoom, newRoom, scene, products);
  const validate = (room: RoomDocument, s: SceneDocument) =>
    validateEditorScene(
      room,
      s,
      products,
      baselines.previousAnchors ?? new Map(),
      baselines.previousSurfaceBindings ?? new Map(),
      { skipWalkway: true },
    );
  const known = new Set(validate(oldRoom, scene).issues.map(key));
  const newIssues = validate(newRoom, next).issues.filter((issue) => !known.has(key(issue)));
  const before = new Map(scene.items.map((item) => [item.id, item]));

  const shortened: string[] = [];
  const loweredWallItems: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    const product = products[item.productId];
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
  const head = (o: RoomDocument['openings'][number]) => o.sillHeight + o.height;
  const openings = newRoom.openings
    .filter((o) => head(o) > newRoom.ceilingHeight + 1e-6)
    .filter((o) => {
      const was = oldRoom.openings.find((p) => p.id === o.id);
      return !was || head(was) <= oldRoom.ceilingHeight + 1e-6;
    })
    .map((o) => o.id);

  return {
    scene: next,
    tooTall: newIssues.filter((i) => i.code === 'TOO_TALL_FOR_ROOM').flatMap((i) => i.itemIds),
    openings,
    shortened,
    loweredWallItems,
    railsLowered,
    newIssues,
    newBlocks: newIssues.filter((i) => i.severity === 'BLOCK').length,
    blocked: [...new Set(newIssues.filter((i) => i.severity === 'BLOCK').flatMap((i) => i.itemIds))],
  };
}
