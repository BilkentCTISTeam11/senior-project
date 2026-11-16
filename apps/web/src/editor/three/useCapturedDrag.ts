import { type ThreeEvent, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { Plane, Raycaster, Vector3 } from 'three';
import { effectiveCapturedObjects } from '@keyif/scene-engine';
import type { CapturedObject } from '@keyif/scene-schema';
import { capturedPermissions } from '../capturedEdits';
import { useEditorStore } from '../editor.store';
import { capturedPickAllowed } from './capturedPicking';
import { pointerRay } from './pointerRay';
import { isMultiTouchGesture } from './touchGesture';

/**
 * A drag shorter than this (metres on the drag plane) is a click: nothing is written, so a 1 px wobble never marks a box "moved". Past it the box follows the grabbed point.
 */
export const CAPTURED_DRAG_THRESHOLD_M = 0.03;

/** Select first, then follow the grabbed point on a fixed horizontal plane. Scan y stays unchanged. */
export function useCapturedDrag(object: CapturedObject, editable: boolean) {
  const { camera, gl } = useThree();
  const raycaster = useMemo(() => new Raycaster(), []);
  const drag = useRef<{ target: Element; pointerId: number; plane: Plane; start: Vector3; origin: { x: number; z: number }; started: boolean } | null>(null);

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
    // M9-7b review M2: the box may be DRAWN at a corrected pose (S1b display), but the drag starts from the EFFECTIVE (stored) pose, so only the user's own delta is written
    // into the design (never the display correction, which can be more than a metre).
    const effective = store.room && store.scene ? effectiveCapturedObjects(store.room, store.scene).find((candidate) => candidate.id === object.id) : undefined;
    drag.current = {
      target: event.target as Element,
      pointerId: event.pointerId,
      plane,
      start: hit.clone(),
      origin: { x: (effective ?? raw).position.x, z: (effective ?? raw).position.z },
      started: false,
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
    const dx = hit.x - current.start.x;
    const dz = hit.z - current.start.z;
    // Below the click threshold nothing is written; past it the box follows the grabbed point (the threshold is not subtracted: no jump when it starts).
    if (!current.started) {
      if (Math.hypot(dx, dz) < CAPTURED_DRAG_THRESHOLD_M) return;
      current.started = true;
    }
    store.moveCapturedTo(object.id, current.origin.x + dx, current.origin.z + dz);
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
