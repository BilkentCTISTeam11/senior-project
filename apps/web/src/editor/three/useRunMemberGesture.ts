/**
 * CV3-05a §6.4 (05a3, M1/M2, CV2-13 §B) — the pointer protocol of a run member while run editing is on:
 * - every press holds the orbit's rotation (`holdOrbitWhileDown`), nothing is captured yet;
 * - a lift within the slop is a tap: select;
 * - touch: travel beyond 6 px on an unselected member releases the hold (the finger orbits); on the selected member it
 *   starts the run drag (`startRunDrag`, pointer capture from then on);
 * - mouse: beyond 3 px it drags, selected or not;
 * - moves are filtered by the drag's pointer, projected onto the run's wall plane and sent once per animation frame
 *   (`moveRunDrag`: an invalid position keeps the last valid one, the outline turns red);
 * - the lift drops (`endRunDrag`), a cancel reverts (`cancelRunDrag`);
 * - a second finger cancels the drag in the window's capture phase and re-enables the camera controls imperatively.
 */
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { Plane, Raycaster, Vector3 } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { useEditorStore } from '../editor.store';
import { pointerRay } from './pointerRay';
import { isMultiTouchGesture, onSecondFinger, watchTouchGesture } from './touchGesture';
import { kitchenDragPerf } from '../kitchenPerf';

/** CV2-13 §B / §6.4: one slop for every run member (and the locked tap): CSS px. */
export const RUN_TAP_SLOP_PX = 6;
export const RUN_MOUSE_SLOP_PX = 3;

type Hold = (controls: unknown, pointerId: number) => (() => void) | undefined;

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
}

export function useRunMemberGesture(itemId: string, hold: Hold) {
  const { camera, gl, controls } = useThree();
  const press = useRef<Press | null>(null);
  const raycaster = useMemo(() => new Raycaster(), []);
  const frame = useRef(0);
  const pending = useRef<number | null>(null);
  useEffect(watchTouchGesture, []);
  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      press.current?.release();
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
    const started = performance.now();
    useEditorStore.getState().moveRunDrag(t);
    kitchenDragPerf.record(performance.now() - started);
  };

  const finish = (p: Press) => {
    p.release();
    press.current = null;
    onSecondFinger(null);
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
  };

  const down = (e: ThreeEvent<PointerEvent>): boolean => {
    if (!runEditable()) return false;
    e.stopPropagation();
    const s = useEditorStore.getState();
    if (s.dragging) return true;
    if (e.pointerType === 'mouse' && e.button !== 0) {
      s.select(itemId);
      return true;
    }
    press.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      mouse: e.pointerType === 'mouse',
      selected: s.selectedId === itemId,
      release: hold(controls, e.pointerId) ?? (() => undefined),
      started: false,
      grab: 0,
      target: e.target as Element,
    };
    return true;
  };

  const move = (e: ThreeEvent<PointerEvent>): boolean => {
    const p = press.current;
    if (!p || p.pointerId !== e.pointerId) return false;
    if (!p.started) {
      const travel = Math.hypot(e.clientX - p.x, e.clientY - p.y);
      if (travel <= (p.mouse ? RUN_MOUSE_SLOP_PX : RUN_TAP_SLOP_PX)) return true;
      if (isMultiTouchGesture() || (!p.mouse && !p.selected)) {
        // An unselected member under a moving finger: the finger orbits (or pinches).
        finish(p);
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
      onSecondFinger(() => {
        useEditorStore.getState().cancelRunDrag();
        const orbit = controls as { enabled?: boolean } | null;
        if (orbit) orbit.enabled = true;
        p.target.releasePointerCapture?.(p.pointerId);
        finish(p);
      });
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
    const s = useEditorStore.getState();
    if (p.started) {
      if (frame.current) {
        cancelAnimationFrame(frame.current);
        flush();
      }
      p.target.releasePointerCapture?.(e.pointerId);
      if (cancelled) s.cancelRunDrag();
      else s.endRunDrag(e.pointerId);
    } else if (!cancelled && !isMultiTouchGesture() && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= RUN_TAP_SLOP_PX) s.select(itemId);
    finish(p);
    return true;
  };

  return { down, move, up };
}
