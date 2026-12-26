import { itemDims, placedItemRotationY } from '@keyif/scene-engine';
import { type PlacedItem } from '@keyif/scene-schema';
import { Ray, Vector3 } from 'three';
import { dimsOf, useEditorStore } from '../editor.store';
import { runFade } from '../runs';
import { itemFadeAlpha, PICKABLE_FROM, shellFade } from './shellFade';

/**
 * z8tj1hg56j: a small wall or ceiling item (a recessed LED spot is 9 x 9 x 6 cm) is very hard to hit with a pointer, and a
 * miss turns the camera. Such an item gets an invisible, larger pick area around its box. The area is only a helper: it
 * gives the ray up (`padYields`) whenever something else is a better answer.
 */

/** Metres. The smallest side of the pick area; an item is "small" when every side of its box is under this. */
export const MIN_PICK_SIZE = 0.3;
/** Metres beyond the pick area within which another item counts as near it. */
const NEAR = 0.3;
const EPS = 1e-6;

export interface Size {
  width: number;
  depth: number;
  height: number;
}

/** The pick area of an item, or null when it needs none. FLOOR and SURFACE items are left out: what they stand on always wins. */
export function pickPadSize(anchor: PlacedItem['anchor'], size: Size): Size | null {
  if (anchor !== 'CEILING' && anchor !== 'WALL') return null;
  if (Math.max(size.width, size.depth, size.height) >= MIN_PICK_SIZE) return null;
  return {
    width: Math.max(size.width, MIN_PICK_SIZE),
    height: Math.max(size.height, MIN_PICK_SIZE),
    depth: Math.max(size.depth, MIN_PICK_SIZE),
  };
}

const local = new Ray();

/** Where `ray` enters and leaves a box of `size` turned by `rotationY` around its vertical axis, centred at `centre`; null on a miss. */
function span(ray: Ray, centre: Vector3, rotationY: number, size: Size): { entry: number; exit: number } | null {
  const c = Math.cos(rotationY), s = Math.sin(rotationY);
  const { origin: o, direction: d } = ray;
  const x = o.x - centre.x, z = o.z - centre.z;
  local.origin.set(x * c - z * s, o.y - centre.y, x * s + z * c);
  local.direction.set(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
  let entry = 0;
  let exit = Infinity;
  for (const [axis, side] of [['x', size.width], ['y', size.height], ['z', size.depth]] as const) {
    const from = local.origin[axis];
    const step = local.direction[axis];
    const half = side / 2;
    if (Math.abs(step) < EPS) {
      if (Math.abs(from) > half) return null;
      continue;
    }
    const a = (-half - from) / step, b = (half - from) / step;
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (entry > exit) return null;
  }
  return { entry, exit };
}

/**
 * Whether the pick area of `itemId` lets `ray` pass. Read at pointer time from the store, no subscription. In order:
 * - while a wall, a spot or a surface is being picked, always (the area must not be in the way of that pick);
 * - a ray on the item's own box stays, unless another item's box is in front of it;
 * - otherwise it goes to another item whose box it meets near the area or in front of it, or farther away when that item is
 *   small itself (a large sofa far below has plenty of other area);
 * - where two pick areas overlap, the item whose centre is closest to the ray wins (then the lower id).
 * Items that take no clicks (faded with their wall) are ignored.
 */
export function padYields(itemId: string, ray: Ray): boolean {
  const { scene, room, products, templates, selectedId, wallPick, placementPick, surfacePick } = useEditorStore.getState();
  if (wallPick || placementPick || surfacePick) return true;
  if (!scene || !room) return false;
  const dims = dimsOf(products);
  const fade = runFade(room, scene, templates);

  const boxOf = (item: PlacedItem) => {
    const size = itemDims(item, dims);
    if (!size) return null;
    const centre = new Vector3(item.position.x, item.position.y + size.height / 2, item.position.z);
    return { size, centre, rotationY: placedItemRotationY(item, room.floorPolygon) };
  };
  const pickable = (item: PlacedItem) => {
    const base = itemFadeAlpha(item, shellFade, fade.walls.get(item.id));
    const root = fade.roots.get(item.id);
    const held = selectedId === item.id || (root !== undefined && selectedId === root);
    return (held ? Math.max(0.5, base) : base) >= PICKABLE_FROM;
  };

  const self = scene.items.find((item) => item.id === itemId);
  const own = self && boxOf(self);
  if (!self || !own) return false;
  const pad = pickPadSize(self.anchor, own.size);
  const area = pad && span(ray, own.centre, own.rotationY, pad);
  if (!area) return false;
  const onOwnBox = span(ray, own.centre, own.rotationY, own.size);
  const distance = ray.distanceSqToPoint(own.centre);

  for (const other of scene.items) {
    if (other.id === itemId || !pickable(other)) continue;
    const box = boxOf(other);
    if (!box) continue;
    const hit = span(ray, box.centre, box.rotationY, box.size);
    if (onOwnBox) {
      if (hit && hit.entry < onOwnBox.entry - EPS) return true;
      continue;
    }
    if (hit && (hit.entry <= area.exit + NEAR || Math.max(box.size.width, box.size.depth) <= 2 * MIN_PICK_SIZE)) return true;
    const otherPad = pickPadSize(other.anchor, box.size);
    const otherArea = otherPad && span(ray, box.centre, box.rotationY, otherPad);
    if (!otherArea || otherArea.entry > area.exit + NEAR) continue;
    const gap = ray.distanceSqToPoint(box.centre) - distance;
    if (gap < -EPS || (gap <= EPS && other.id < itemId)) return true;
  }
  return false;
}
