/**
 * Task 61 review (N5): the orange height/drop handle is drawn on top of everything (`depthTest: false`), so it must
 * also win the pointer raycast: a wardrobe in front of a chandelier's handle, or the ceiling over a flush one, is nearer
 * to the camera and would otherwise take the press. R3F hands each event to the intersections in distance order; this
 * filter moves hits on a selected item's handle (its group is tagged `userData.heightHandle`) to the front, keeping the
 * distance order within both groups.
 */
import { events as createPointerEvents } from '@react-three/fiber';
import { type Intersection, type Object3D } from 'three';

const isHeightHandle = (object: Object3D | null): boolean => {
  for (let node = object; node; node = node.parent) if (node.userData?.heightHandle !== undefined) return true;
  return false;
};

/** Stable partition: handle hits first, then everything else, each in the order given. */
export function handleHitsFirst<T extends Pick<Intersection, 'object'>>(intersections: T[]): T[] {
  const handles = intersections.filter((hit) => isHeightHandle(hit.object));
  if (handles.length === 0 || handles.length === intersections.length) return intersections;
  return [...handles, ...intersections.filter((hit) => !isHeightHandle(hit.object))];
}

/** The default DOM pointer events of the editor canvas, with `handleHitsFirst` as their filter. */
export const editorPointerEvents: typeof createPointerEvents = (store) => ({
  ...createPointerEvents(store),
  filter: (intersections) => handleHitsFirst(intersections),
});
