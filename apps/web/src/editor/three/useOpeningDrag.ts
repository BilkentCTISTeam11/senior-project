import type { ThreeEvent } from '@react-three/fiber';
import { useEffect, useRef } from 'react';
import type { WallSegment } from '@keyif/scene-engine';
import type { RoomOpening, StructureOpening } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { cancelOpeningMove, movedOpening, previewOpeningMove, requestOpeningMove, useOpeningMove, type OpeningEdge, type OpeningMove } from '../openingMove';
import { resolveOpeningProduct } from '../openings';
import { sameShell, shellClickAllowed } from '../shellSelection';
import { CLICK_MAX_PX } from './clickGesture';
import { dragOpening, grabOpening, resizeOpening, type OpeningGrab } from './openingDrag';
import { frontmost } from './shellPointer';
import { isMultiTouchGesture } from './touchGesture';

function dragAllowedNow(): boolean {
  const s = useEditorStore.getState();
  return (
    shellClickAllowed(s) &&
    !s.presenting &&
    useOpeningMove.getState().request === null && // the last drop is still being saved
    useOpeningMove.getState().saving === 0 // or the card, the swing, a removal or a product: the answer replaces the room
  );
}

/** Only a saved opening that is selected, in an editable 3D view: a press on any other one keeps turning the camera. */
export function openingDragAllowed(id: string): boolean {
  const s = useEditorStore.getState();
  return sameShell(s.selectedShell, { kind: 'opening', id }) && id !== s.draftOpeningId && dragAllowedNow();
}

/** GENEL-14: an edge is dragged where the opening is, and on the unconfirmed one; a fitted product fixes the size (as in its card). */
export function openingResizeAllowed({ id, type }: Pick<RoomOpening, 'id' | 'type'>): boolean {
  const s = useEditorStore.getState();
  const mine = id === s.draftOpeningId || sameShell(s.selectedShell, { kind: 'opening', id });
  return mine && dragAllowedNow() && !(s.scene && resolveOpeningProduct(s.scene, { id, type }, s.products));
}

/**
 * GENEL-11: drags a saved door/window along (a window also up and down) its own wall, as a column is dragged on the floor. The live
 * place goes through `openingMove`; the drop asks the page to save it (`useOpeningMovePersister`). Returns the pointer handlers of
 * one opening's group, or (GENEL-14) of the handle on one of its edges, which changes the size instead.
 */
export function useOpeningDrag() {
  const active = useRef<{ id: string; edge?: OpeningEdge; grab: OpeningGrab; pointerId: number; target: Element; x: number; y: number; moved: boolean } | null>(null);
  // Task 65 (B3, B5): a second finger cancels a touch drag through the store; the opening goes back and the pointer is let go.
  useEffect(() => {
    const cancel = () => {
      const drag = active.current;
      if (!drag) return;
      active.current = null;
      drag.target.releasePointerCapture?.(drag.pointerId);
      cancelOpeningMove();
    };
    const unsubscribe = useEditorStore.subscribe((store) => {
      if (!store.dragging || store.dragPointerId !== active.current?.pointerId) cancel();
    });
    return () => {
      unsubscribe();
      const pointerId = active.current?.pointerId;
      cancel();
      // The canvas goes in the middle of a drag: the editor must not stay "dragging" (no camera, no shortcuts).
      if (pointerId !== undefined) useEditorStore.getState().setDragging(false, pointerId);
    };
  }, []);

  const placeAt = (event: ThreeEvent<PointerEvent>): OpeningMove | null => {
    const drag = active.current!;
    const room = useEditorStore.getState().room;
    if (!room) return null;
    const { id, edge, grab } = drag;
    if (edge) {
      const size = resizeOpening(grab, edge, event.ray, room.ceilingHeight);
      return size && { id, edge, ...size };
    }
    const place = dragOpening(grab, event.ray, room.ceilingHeight);
    return place && { id, ...place };
  };
  const end = (event: ThreeEvent<PointerEvent>, save: boolean) => {
    const drag = active.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const place = save && drag.moved ? (placeAt(event) ?? useOpeningMove.getState().live) : null;
    active.current = null;
    drag.target.releasePointerCapture?.(event.pointerId);
    useEditorStore.getState().setDragging(false, event.pointerId);
    const old = drag.grab.opening;
    const next = place && movedOpening(old, place);
    if (place && next && (['offset', 'sillHeight', 'width', 'height'] as const).some((field) => next[field] !== old[field])) requestOpeningMove(place);
    else cancelOpeningMove();
  };

  return (opening: RoomOpening | StructureOpening, wall: WallSegment, edge?: OpeningEdge) => ({
    onPointerDown: (event: ThreeEvent<PointerEvent>) => {
      if (event.button !== 0 || !frontmost(event) || !(edge ? openingResizeAllowed(opening) : openingDragAllowed(opening.id))) return;
      if (event.pointerType === 'touch' && isMultiTouchGesture()) return;
      const grab = grabOpening(event.ray, wall, opening, event.point.y, edge);
      if (!grab) return;
      const store = useEditorStore.getState();
      store.setDragging(true, event.pointerId);
      if (useEditorStore.getState().dragPointerId !== event.pointerId) return; // locked (an AI request is open)
      event.stopPropagation();
      const target = event.target as Element;
      active.current = { id: opening.id, edge, grab, pointerId: event.pointerId, target, x: event.clientX, y: event.clientY, moved: false };
      target.setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event: ThreeEvent<PointerEvent>) => {
      const drag = active.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.stopPropagation();
      // The same limit as the click's: what still counts as a tap never moves the opening.
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= CLICK_MAX_PX) return;
      drag.moved = true;
      const place = placeAt(event);
      if (place) previewOpeningMove(place);
    },
    onPointerUp: (event: ThreeEvent<PointerEvent>) => end(event, true),
    // The system took the pointer (a call, a gesture of the phone): nobody dropped it here.
    onPointerCancel: (event: ThreeEvent<PointerEvent>) => end(event, false),
  });
}
