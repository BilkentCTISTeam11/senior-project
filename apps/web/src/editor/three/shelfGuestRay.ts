import { itemDims } from '@keyif/scene-engine';
import { Box3, type Ray } from 'three';
import { dimsOf, useEditorStore } from '../editor.store';

const box = new Box3();

/**
 * CV3-09s-6: whether `ray` meets a shelf guest of `hostId` (its rotated footprint, base to top). A storage module's in-run pick box (its whole
 * envelope, `useInRunPickBox`) yields such a ray, so a vase on a shelf takes the pointer (select, drag) like any surface guest. Read at
 * pointer time from the store, no subscription.
 */
export function shelfGuestUnderRay(hostId: string, ray: Ray): boolean {
  const { scene, products } = useEditorStore.getState();
  if (!scene) return false;
  let dims: ReturnType<typeof dimsOf> | null = null;
  for (const guest of scene.items) {
    if (guest.parentItemId !== hostId || !guest.shelf) continue;
    dims ??= dimsOf(products);
    const size = itemDims(guest, dims);
    if (!size) continue;
    const c = Math.abs(Math.cos(guest.rotationY)), s = Math.abs(Math.sin(guest.rotationY));
    const hx = (size.width * c + size.depth * s) / 2, hz = (size.width * s + size.depth * c) / 2;
    box.min.set(guest.position.x - hx, guest.position.y, guest.position.z - hz);
    box.max.set(guest.position.x + hx, guest.position.y + size.height, guest.position.z + hz);
    if (ray.intersectsBox(box)) return true;
  }
  return false;
}
