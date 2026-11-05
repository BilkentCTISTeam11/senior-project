/**
 * Task 61-D: the orange handle of a chandelier/pendant edits its **drop** (local ceiling − item top), not its absolute
 * height. The handle drag still produces a target bottom `y` (same plane maths as for wall items); these helpers turn
 * it into the drop the store will keep (`setItemDrop` snaps it the same way).
 */
import { dropRange, localCeilingOver, snapDrop } from '@keyif/scene-engine';
import { type Camera, type OrthographicCamera, type PerspectiveCamera, Vector3 } from 'three';
import { type PlacedItem, type RoomDocument } from '@keyif/scene-schema';

type Size = { width: number; depth: number; height: number };

/** The raw drop a handle drag asks for when it would put the item's bottom at `y`: down = longer drop. */
export function dropForHandleY(room: RoomDocument, item: PlacedItem, size: Size, y: number): number {
  return localCeilingOver(room, item, size) - size.height - y;
}

/** What `setItemDrop` will store for that request: clamped to `dropRange`, 1 cm steps, flush within 3 cm. */
export function snappedDropForHandleY(room: RoomDocument, item: PlacedItem, size: Size, y: number): number {
  return snapDrop(dropForHandleY(room, item, size, y), dropRange(room, item, size).max);
}

/** Whole centimetres, as the readout and the toolbar field show a drop. */
export const dropCm = (drop: number) => Math.round(drop * 100);

/** Gap between the orange handle and its item. */
export const HANDLE_GAP = 0.1;

/**
 * The handle's centre relative to the item's origin (its bottom): above a wall item's top, but below a chandelier
 * (review N5). Above a flush chandelier it would sit inside the ceiling slab, where the ceiling mesh is nearer to an
 * in-room camera and takes the ray first.
 */
export const handleOffsetY = (hanging: boolean, height: number) => (hanging ? -HANDLE_GAP : height + HANDLE_GAP);

/** Task 61-D (S6): smallest radius of the invisible, coaxial touch target around the orange handle on coarse pointers. */
export const TOUCH_HANDLE_RADIUS = 0.14;
/** Length of the orange handle (and the smallest length of its touch target). */
export const HANDLE_LENGTH = 0.16;
/** Review A-S5 (WCAG 2.5.5): the touch target covers at least this many CSS pixels across and along the handle. */
export const TOUCH_TARGET_PX = 44;

/** World metres per CSS pixel at `point` for the current camera and canvas height (perspective or orthographic). */
export function worldPerPixel(camera: Camera, point: Vector3, canvasHeightPx: number): number {
  const height = Math.max(1, canvasHeightPx);
  if ((camera as OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as OrthographicCamera;
    return (ortho.top - ortho.bottom) / Math.max(1e-6, ortho.zoom) / height;
  }
  const perspective = camera as PerspectiveCamera;
  // Depth along the view direction (not the straight distance), as the projection uses.
  const forward = perspective.getWorldDirection(new Vector3());
  const depth = Math.max(1e-3, point.clone().sub(perspective.position).dot(forward));
  return (2 * depth * Math.tan(((perspective.fov ?? 50) * Math.PI) / 360)) / Math.max(1e-6, perspective.zoom ?? 1) / height;
}

/** Radius and length (metres) of the touch proxy so it covers `TOUCH_TARGET_PX` on screen, never below its base size. */
export function touchProxySize(metresPerPixel: number): { radius: number; length: number } {
  return {
    radius: Math.max(TOUCH_HANDLE_RADIUS, (TOUCH_TARGET_PX / 2) * metresPerPixel),
    length: Math.max(HANDLE_LENGTH, TOUCH_TARGET_PX * metresPerPixel),
  };
}
