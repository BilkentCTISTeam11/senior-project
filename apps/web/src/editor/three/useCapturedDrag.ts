import { type ThreeEvent, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { Plane, Raycaster, Vector3 } from 'three';
import type { CapturedObject } from '@keyif/scene-schema';
import { capturedPermissions } from '../capturedEdits';
import { useEditorStore } from '../editor.store';
import { capturedPickAllowed } from './capturedPicking';
import { pointerRay } from './pointerRay';
import { isMultiTouchGesture } from './touchGesture';

/** Select first, then follow the grabbed point on a fixed horizontal plane. Scan y stays unchanged. */
export function useCapturedDrag(object: CapturedObject, editable: boolean) {
  const { camera, gl } = useThree();
  const raycaster = useMemo(() => new Raycaster(), []);
  const drag = useRef<{ target: Element; pointerId: number; plane: Plane; offset: Vector3 } | null>(null);

  useEffect(() => useEditorStore.subscribe((store) => {
    const current = drag.current;
    if (current && (!store.dragging || store.dragPointerId !== current.pointerId)) {
      drag.current = null;
      current.target.releasePointerCapture?.(current.pointerId);
    }
  }), []);

  const onPointerDown = (event: ThreeEvent<PointerEvent>) => {
    const store = useEditorStore.getState();
    // Task 65 (B5): a second finger (a pinch) never starts the drag.
    if (event.pointerType === 'touch' && isMultiTouchGesture()) return;
    const raw = store.room?.capturedObjects.find((candidate) => candidate.id === object.id);
    if (
      event.button !== 0 ||
      event.intersections[0]?.object !== event.eventObject ||
      store.selectedCapturedId !== object.id ||
      !raw ||
      !capturedPermissions(raw).move ||
      !capturedPickAllowed(event, { editable, dragging: store.dragging, wallPick: store.wallPick })
    )
      return;
    const hit = event.point;
    const plane = new Plane(new Vector3(0, 1, 0), -hit.y);
    event.stopPropagation();
    drag.current = {
      target: event.target as Element,
      pointerId: event.pointerId,
      plane,
      offset: new Vector3(object.position.x - hit.x, 0, object.position.z - hit.z),
    };
    (event.target as Element).setPointerCapture?.(event.pointerId);
    store.setDragging(true, event.pointerId);
  };

  const onPointerMove = (event: ThreeEvent<PointerEvent>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    // The viewport safety net may have ended a drag whose local release was missed.
    const store = useEditorStore.getState();
    if (!store.dragging || store.dragPointerId !== current.pointerId) {
      drag.current = null;
      return;
    }
    event.stopPropagation();
    const hit = new Vector3();
    if (!pointerRay(event, gl, camera, raycaster).intersectPlane(current.plane, hit)) return;
    store.moveCapturedTo(object.id, hit.x + current.offset.x, hit.z + current.offset.z);
  };

  const onPointerUp = (event: ThreeEvent<PointerEvent>) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    drag.current = null;
    (event.target as Element).releasePointerCapture?.(event.pointerId);
    const store = useEditorStore.getState();
    if (store.dragging && store.dragPointerId === event.pointerId)
      store.setDragging(false, event.pointerId);
  };
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp };
}
