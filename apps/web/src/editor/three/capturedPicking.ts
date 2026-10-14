export const CAPTURE_PICK_LAYER = 2;
import { CLICK_SLOP_PX } from './deselect';
interface PickObject {
  name?: string;
  userData?: Record<string, unknown>;
  parent?: PickObject | null;
}
interface PickEvent {
  delta?: number;
  intersections: { object: PickObject }[];
}
export function capturedPickAllowed(
  event: PickEvent,
  context: { editable: boolean; dragging: boolean; wallPick: boolean },
) {
  if (
    !context.editable ||
    context.dragging ||
    context.wallPick ||
    (event.delta ?? 0) > CLICK_SLOP_PX
  )
    return false;
  if (!event.intersections[0]?.object.name?.startsWith('captured-object-')) return false;
  // Model children may be unnamed: their interactive ancestor owns the ray intersection.
  return !event.intersections.some(({ object }) => {
    for (let node: PickObject | null | undefined = object; node; node = node.parent) {
      if (['item', 'opening', 'handle'].includes(String(node.userData?.editorInteraction)))
        return true;
    }
    return false;
  });
}
