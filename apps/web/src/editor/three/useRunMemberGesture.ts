/**
 * CV3-05a §6.4 (05a3, M1/M2, CV2-13 §B) — the pointer protocol of a run member while run editing is on:
 * - every press holds the orbit's rotation (`holdOrbitRotation`), nothing is captured yet;
 * - a lift within the slop is a tap: select;
 * - touch: travel beyond 6 px on an unselected member releases the hold (the finger orbits); on the selected member it
 *   starts the run drag (`startRunDrag`, pointer capture from then on);
 * - mouse: beyond 3 px it drags, selected or not;
 * - moves are filtered by the drag's pointer, projected onto the run's wall plane and sent once per animation frame
 *   (`moveRunDrag`: an invalid position keeps the last valid one, the outline turns red);
 * - the lift drops (`endRunDrag`), a cancel reverts (`cancelRunDrag`);
 * - a second finger cancels the drag in the window's capture phase and re-enables the camera controls imperatively.
 *
 * Review MJ1–MJ3, mn2–mn4: R3F delivers neither a real `pointercancel` nor a lift that lands off the member, so every
 * press also listens on the window for its own pointer (move, up, cancel) and on its capture target for
 * `lostpointercapture`: a press always ends itself, a cancel reverts the drag, a mouse move with no button down never
 * drags. A finger that leaves an unselected member to orbit is handed to the controls by releasing the hold (the hold
 * is a zero rotate speed, so the controls already follow that finger: see `orbitHold.ts`). The second-finger handler is registered with the
 * press (before or during a drag) and cleared only by its own press. A touch tap is a lift within the slop in under 300 ms
 * (a longer touch is a hold, not a tap; a slow mouse click still selects).
 */
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { Plane, Raycaster, Vector3 } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { useEditorStore } from '../editor.store';
import { pointerRay } from './pointerRay';
import { holdOrbitRotation, syncOrbitPointer } from './orbitHold';
import { isMultiTouchGesture, onSecondFinger, watchTouchGesture } from './touchGesture';
import { kitchenDragPerf } from '../kitchenPerf';

/** CV2-13 §B / §6.4: one slop for every run member (and the locked tap): CSS px. */
export const RUN_TAP_SLOP_PX = 6;
export const RUN_MOUSE_SLOP_PX = 3;
/** §6.4: a tap is a lift within the slop in under 300 ms. */
export const RUN_TAP_MS = 300;

interface Press {
  pointerId: number;
  x: number;
  y: number;
  mouse: boolean;
  selected: boolean;
  release: () => void;
  started: boolean;
  grab: number;
  target: Element;
  downAt: number;
  /** The native pointerdown (the orbit controls keep it as this finger's start). */
  native: Event | undefined;
  /** The last point seen for this pointer (a drag's own; the controls lose it while disabled). */
  lastX: number;
  lastY: number;
  /** Removes the press's window / target listeners and its second-finger registration. */
  dispose: () => void;
}

const stamp = (e: { timeStamp?: number }) => (typeof e.timeStamp === 'number' ? e.timeStamp : performance.now());


export function useRunMemberGesture(itemId: string) {
  const { camera, gl, controls } = useThree();
  const press = useRef<Press | null>(null);
  const raycaster = useMemo(() => new Raycaster(), []);
  const frame = useRef(0);
  const pending = useRef<number | null>(null);
  useEffect(watchTouchGesture, []);
  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      // A host that unmounts mid-drag (the canvas remounts) must not leave the run drag, and the frozen UI, stuck.
      const d = useEditorStore.getState().runDrag;
      if (d && press.current && d.pointerId === press.current.pointerId) useEditorStore.getState().cancelRunDrag();
      press.current?.release();
      press.current?.dispose();
    },
    [],
  );

  const runEditable = () => {
    const s = useEditorStore.getState();
    const item = s.scene?.items.find((i) => i.id === itemId);
    return !!item && item.runId !== undefined && item.slot === undefined && s.customFurnitureEnabled && !s.readOnly;
  };

  /** The run `t` under the pointer: the ray against the vertical plane through the run's wall (else the floor). */
  const tAt = (e: Pick<PointerEvent, 'clientX' | 'clientY'>): number | null => {
    const d = useEditorStore.getState().runDrag;
    const f = d?.layout.frame;
    if (!f) return null;
    const ray = pointerRay(e, gl, camera, raycaster);
    const n = new Vector3(f.wall.inwardNormal[0], 0, f.wall.inwardNormal[1]);
    const origin = new Vector3(f.wall.start[0], 0, f.wall.start[1]);
    const hit = new Vector3();
    const planes = [new Plane().setFromNormalAndCoplanarPoint(n, origin), new Plane(new Vector3(0, 1, 0), 0)];
    if (!planes.some((p) => ray.intersectPlane(p, hit))) return null;
    const along = (hit.x - f.wall.start[0]) * f.wall.dir[0] + (hit.z - f.wall.start[1]) * f.wall.dir[1];
    return f.sigma * (along - f.fixedAlong);
  };

  const flush = () => {
    frame.current = 0;
    const t = pending.current;
    pending.current = null;
    if (t === null) return;
    const started = kitchenDragPerf.enabled ? performance.now() : 0;
    useEditorStore.getState().moveRunDrag(t);
    if (kitchenDragPerf.enabled) kitchenDragPerf.record(performance.now() - started);
  };

  const finish = (p: Press) => {
    p.release();
    p.dispose();
    if (press.current === p) press.current = null;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    pending.current = null;
  };

  /** A finger that left an unselected member (or a pinch): the press ends; releasing the hold lets the finger orbit. */
  const orbitAway = (p: Press) => finish(p);

  /** The press ends: a drop (`endRunDrag`, last valid place) or a cancel (`cancelRunDrag`, nothing changes). */
  const settle = (p: Press, cancelled: boolean) => {
    if (p.started) {
      if (cancelled) {
        if (frame.current) cancelAnimationFrame(frame.current);
        frame.current = 0;
        pending.current = null;
      } else if (frame.current) {
        cancelAnimationFrame(frame.current);
        flush();
      }
      p.target.releasePointerCapture?.(p.pointerId);
      const s = useEditorStore.getState();
      if (cancelled) s.cancelRunDrag();
      else s.endRunDrag(p.pointerId);
    }
    finish(p);
  };

  /** Everything that must end a press although R3F never tells the object (see the header). */
  const arm = (p: Press): (() => void) => {
    const mine = (e: PointerEvent) => press.current === p && e.pointerId === p.pointerId;
    const onMove = (e: PointerEvent) => {
      if (!mine(e)) return;
      // MJ2: a mouse move with no button down belongs to no press: the lift was missed.
      if (p.mouse && e.buttons === 0) return settle(p, false);
      p.lastX = e.clientX;
      p.lastY = e.clientY;
      if (p.started || p.mouse || p.selected) return;
      // MJ1: the finger left the unselected member before R3F saw it beyond the slop: it is an orbit.
      if (isMultiTouchGesture() || Math.hypot(e.clientX - p.x, e.clientY - p.y) > RUN_TAP_SLOP_PX) orbitAway(p);
    };
    const onUp = (e: PointerEvent) => {
      if (mine(e)) settle(p, false);
    };
    const onCancel = (e: PointerEvent) => {
      if (mine(e)) settle(p, true);
    };
    const onLost = (e: Event) => {
      if (press.current === p && p.started && (e as PointerEvent).pointerId === p.pointerId) settle(p, true);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    p.target.addEventListener?.('lostpointercapture', onLost);
    // M2 / mn3: a second finger (before or during the drag) cancels the drag and gives the pinch to the controls.
    const off = onSecondFinger(() => {
      if (press.current !== p) return;
      if (p.started) {
        useEditorStore.getState().cancelRunDrag();
        const orbit = controls as { enabled?: boolean } | null;
        if (orbit) orbit.enabled = true;
        // mn2: the controls stopped following finger 1 when the drag disabled them; tell them where it is now.
        syncOrbitPointer(controls, { pointerId: p.pointerId, x: p.lastX, y: p.lastY, down: p.native });
        p.target.releasePointerCapture?.(p.pointerId);
      }
      finish(p);
    });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      p.target.removeEventListener?.('lostpointercapture', onLost);
      off();
    };
  };

  const down = (e: ThreeEvent<PointerEvent>): boolean => {
    if (!runEditable()) return false;
    e.stopPropagation();
    const s = useEditorStore.getState();
    if (s.dragging) return true;
    // A finger that is the second of a pinch is the controls' (dolly and pan): no press, no hold on its account.
    if (e.pointerType === 'touch' && isMultiTouchGesture()) return true;
    if (e.pointerType === 'mouse' && e.button !== 0) {
      s.select(itemId);
      return true;
    }
    if (press.current) finish(press.current);
    const p: Press = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      mouse: e.pointerType === 'mouse',
      selected: s.selectedId === itemId,
      release: holdOrbitRotation(controls, e.pointerId) ?? (() => undefined),
      started: false,
      grab: 0,
      target: e.target as Element,
      downAt: stamp(e),
      native: (e as { nativeEvent?: Event }).nativeEvent,
      lastX: e.clientX,
      lastY: e.clientY,
      dispose: () => undefined,
    };
    press.current = p;
    p.dispose = arm(p);
    return true;
  };

  const move = (e: ThreeEvent<PointerEvent>): boolean => {
    const p = press.current;
    if (!p || p.pointerId !== e.pointerId) return false;
    // MJ2: a mouse move with no button down is never part of a press (its lift was missed): end it, do not drag.
    if (p.mouse && (e as { buttons?: number }).buttons === 0) {
      settle(p, false);
      return false;
    }
    p.lastX = e.clientX;
    p.lastY = e.clientY;
    if (!p.started) {
      const travel = Math.hypot(e.clientX - p.x, e.clientY - p.y);
      if (travel <= (p.mouse ? RUN_MOUSE_SLOP_PX : RUN_TAP_SLOP_PX)) return true;
      if (isMultiTouchGesture() || (!p.mouse && !p.selected)) {
        // An unselected member under a moving finger: the finger orbits (or pinches).
        orbitAway(p);
        return false;
      }
      const s = useEditorStore.getState();
      if (!p.selected) s.select(itemId);
      if (!s.startRunDrag(itemId, e.pointerId).ok) {
        finish(p);
        return true;
      }
      p.started = true;
      p.target.setPointerCapture?.(e.pointerId);
      const t = tAt(e);
      const t0 = useEditorStore.getState().runDrag?.offset ?? 0;
      p.grab = t === null ? 0 : t - t0;
    }
    e.stopPropagation();
    const t = tAt(e);
    if (t === null) return true;
    pending.current = t - p.grab;
    if (!frame.current) frame.current = requestAnimationFrame(flush);
    return true;
  };

  const up = (e: ThreeEvent<PointerEvent>, cancelled = false): boolean => {
    const p = press.current;
    if (!p || p.pointerId !== e.pointerId) return false;
    e.stopPropagation();
    if (!p.started && !cancelled && !isMultiTouchGesture() && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= RUN_TAP_SLOP_PX && (p.mouse || stamp(e) - p.downAt < RUN_TAP_MS)) {
      useEditorStore.getState().select(itemId);
    }
    settle(p, cancelled);
    return true;
  };

  return { down, move, up };
}
