import { PointerLockControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { type Camera, MathUtils, type PerspectiveCamera } from 'three';
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { registerViewCamera } from '../viewHeading';
import {
  clampMoveToPolygon,
  floorElevationAt,
  WALK_MARGIN,
  walkthroughSpawn,
} from '@keyif/scene-engine';
import {
  clearWalkInput,
  LOOK_TURN_HOLD_MS,
  lookTurnDirection,
  resolveWalkInput,
  screenWalkInput,
  setLookTurn,
  setWalkKey,
  type WalkDir,
  walkKeys,
  walkObstacles,
  yawDelta,
} from './walkInput';
import { WALK_LOCK_SELECTOR, walkExitsOnKey, walkLock } from './walkLock';

export { WALK_LOCK_SELECTOR };

/** Eye height above the floor for the first-person walkthrough (metres). */
export const WALKTHROUGH_EYE_HEIGHT = 1.6;
const WALK_SPEED = 1.5; // m/s
const RUN_SPEED = 3; // m/s with Shift
const TURN_SPEED = MathUtils.degToRad(100); // per second, Z/C keyboard turn
const ACCEL = 10; // damping lambda for velocity changes (higher = snappier)
const WALK_FOV = 70;
const DEFAULT_FOV = 50;
const PITCH_LIMIT = MathUtils.degToRad(75);

/** Elements whose own keyboard handling wins over walking (mirrors the editor's shortcut guard). */
const KEY_OWNERS = 'input, select, textarea, [contenteditable="true"], [role="menu"]';

// Q leaves the tour (Esc only pauses it while the pointer is locked), so the keyboard turn sits on Z/C.
const KEYS: Record<string, WalkDir | 'reset' | 'exit'> = {
  KeyW: 'f',
  ArrowUp: 'f',
  KeyS: 'b',
  ArrowDown: 'b',
  KeyA: 'l',
  ArrowLeft: 'l',
  KeyD: 'r',
  ArrowRight: 'r',
  KeyZ: 'tl',
  KeyC: 'tr',
  KeyQ: 'exit',
  ShiftLeft: 'run',
  ShiftRight: 'run',
  KeyR: 'reset',
};

/** Place the camera just inside the door (or at the room centre) looking into the room. */
function spawnCamera(camera: Camera, room: RoomDocument) {
  const spawn = walkthroughSpawn(room.floorPolygon, room.openings);
  const eye = Math.min(
    floorElevationAt(room, spawn.position[0], spawn.position[1]) + WALKTHROUGH_EYE_HEIGHT,
    room.ceilingHeight - 0.3,
  );
  camera.position.set(spawn.position[0], eye, spawn.position[1]);
  camera.rotation.order = 'YXZ';
  // The camera looks down -Z at yaw 0; yaw for a floor direction (lx, lz) is atan2(-lx, -lz).
  camera.rotation.set(0, Math.atan2(-spawn.look[0], -spawn.look[1]), 0);
  setFov(camera, WALK_FOV);
}

function setFov(camera: Camera, fov: number) {
  const p = camera as PerspectiveCamera;
  if (!p.isPerspectiveCamera) return;
  p.fov = fov;
  p.updateProjectionMatrix();
}

/**
 * WALKTHROUGH camera: mouse-look via pointer lock (click the canvas), WASD / arrow keys to walk at
 * eye height, Shift to run, Z/C to turn without the mouse, R to return to the start, Q to leave. Esc releases
 * the pointer lock (the pause card in `WalkthroughExit` takes over); a refused lock falls back to
 * drag-to-look. Movement is
 * velocity-damped so starts and stops feel smooth. Collision is the room boundary only
 * (`clampMoveToPolygon`); furniture is walkable. Desktop only — pointer lock has no touch story.
 * The camera is only touched from the frame loop so React never sees a hook value being mutated.
 */
export function WalkthroughRig({ room }: { room: RoomDocument }) {
  const spawned = useRef<RoomDocument | null>(null);
  const cameraRef = useRef<Camera | null>(null);
  const velocity = useRef<Vec2>([0, 0]);
  const touchLook = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const lastTouchAt = useRef(0);
  /** Heading at the end of the previous frame: what changed since is the mouse or a finger turning. */
  const lastYaw = useRef(0);
  // Columns and interior walls are solid to the walker, like the room's walls (task 40).
  // P3-2g-i: a hanging wall stays above head height (headroom >= 1.8 m), so the walker passes under it.
  const obstacles = useMemo(() => walkObstacles(room.structures), [room]);
  const lookHold = useRef<{ dir: -1 | 1; until: number } | null>(null);
  const { gl, camera: viewCamera } = useThree();
  // S1.2: the chat placement request reads the view direction from the live camera.
  useEffect(() => registerViewCamera(() => viewCamera), [viewCamera]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const d = KEYS[e.code];
      // Browser shortcuts (Ctrl+R, Cmd+D…), widgets that own their keys (a menu, a field) and an
      // open panel over the tour (focus may still be on the button that opened it) are not walking.
      if (!d || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest(KEY_OWNERS)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (d === 'exit') {
        if (e.repeat || !walkExitsOnKey(walkLock.get(), e.code)) return;
        e.preventDefault();
        useEditorStore.getState().exitWalkthrough();
        return;
      }
      if (d === 'reset')
        spawned.current = null; // re-spawn on the next frame
      else setWalkKey(d, true);
      e.preventDefault(); // arrows must not scroll the page
    };
    const up = (e: KeyboardEvent) => {
      const d = KEYS[e.code];
      if (d && d !== 'reset' && d !== 'exit') setWalkKey(d, false);
    };
    const clear = () => clearWalkInput();
    const clearWhenHidden = () => {
      if (document.hidden) clearWalkInput();
    };
    // Pointer-lock changes drive the pause card; a held key must not outlive the lock either.
    const lockChange = () => {
      const locked = Boolean(document.pointerLockElement);
      if (!locked) clearWalkInput();
      walkLock.dispatch({ type: 'lockChange', locked });
    };
    const lockError = () => walkLock.dispatch({ type: 'lockError' });
    walkLock.reset();
    if (document.pointerLockElement) walkLock.dispatch({ type: 'lockChange', locked: true });
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clearWhenHidden);
    document.addEventListener('pointerlockchange', lockChange);
    document.addEventListener('pointerlockerror', lockError);
    return () => {
      document.removeEventListener('pointerlockchange', lockChange);
      document.removeEventListener('pointerlockerror', lockError);
      walkLock.reset();
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clearWhenHidden);
      // The input lives in module singletons: a key or joystick held while the tour ends (Esc, the
      // exit pill) must not start the next tour already walking.
      clearWalkInput();
      if (cameraRef.current) setFov(cameraRef.current, DEFAULT_FOV);
      if (document.pointerLockElement) document.exitPointerLock();
    };
  }, []);

  useEffect(() => {
    const element = gl.domElement;
    // Drag-to-look: a finger always, the mouse when pointer lock was refused (embedded frame, browser).
    const dragMouse = () => walkLock.get() === 'dragLook';
    const down = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' ? !dragMouse() || event.button !== 0 : event.pointerType !== 'touch')
        return;
      lastTouchAt.current = Date.now();
      touchLook.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
      try {
        element.setPointerCapture?.(event.pointerId);
      } catch {
        /* the pointer is already gone: the up / cancel event will not follow */
      }
      event.preventDefault();
    };
    const move = (event: PointerEvent) => {
      const state = touchLook.current;
      const camera = cameraRef.current;
      if (!state || state.pointerId !== event.pointerId || !camera) return;
      const dx = event.clientX - state.x;
      const dy = event.clientY - state.y;
      state.x = event.clientX;
      state.y = event.clientY;
      camera.rotation.order = 'YXZ';
      camera.rotation.y -= dx * 0.005;
      camera.rotation.x = MathUtils.clamp(camera.rotation.x - dy * 0.005, -PITCH_LIMIT, PITCH_LIMIT);
      event.preventDefault();
    };
    const up = (event: PointerEvent) => {
      if (touchLook.current?.pointerId !== event.pointerId) return;
      touchLook.current = null;
      element.releasePointerCapture?.(event.pointerId);
    };
    // Capture touch interaction before PointerLockControls' click handler runs on hybrid devices.
    const click = (event: MouseEvent) => {
      if (touchLook.current || event.detail === 0) return;
      // A synthetic click follows touch release; PointerEvent pointerType is not available here.
      // In drag-to-look the lock is known to be refused: do not ask again on every click.
      if (dragMouse() || Date.now() - lastTouchAt.current < 800) event.stopImmediatePropagation();
    };
    element.addEventListener('pointerdown', down, { capture: true, passive: false });
    element.addEventListener('pointermove', move, { capture: true, passive: false });
    element.addEventListener('pointerup', up, { capture: true });
    element.addEventListener('pointercancel', up, { capture: true });
    element.addEventListener('click', click, { capture: true });
    return () => {
      element.removeEventListener('pointerdown', down, true);
      element.removeEventListener('pointermove', move, true);
      element.removeEventListener('pointerup', up, true);
      element.removeEventListener('pointercancel', up, true);
      element.removeEventListener('click', click, true);
    };
  }, [gl]);

  useFrame(({ camera }, rawDelta) => {
    cameraRef.current = camera;
    if (spawned.current !== room) {
      spawnCamera(camera, room);
      spawned.current = room;
      velocity.current = [0, 0];
      lastYaw.current = camera.rotation.y;
    }
    const delta = Math.min(rawDelta, 0.1);

    // Show the on-screen turn button pressed while the mouse (pointer lock) or a finger turns the
    // view. Measured before the keyboard / button turn below, so only look input is counted.
    const looked = lookTurnDirection(yawDelta(lastYaw.current, camera.rotation.y));
    const now = performance.now();
    if (looked !== 0) lookHold.current = { dir: looked, until: now + LOOK_TURN_HOLD_MS };
    setLookTurn(lookHold.current && now < lookHold.current.until ? lookHold.current.dir : 0);
    const input = resolveWalkInput(walkKeys, screenWalkInput);

    // Keyboard turn (Q/E) — mouse-look owns the quaternion, so edit the YXZ euler and let it sync.
    const turn = input.turn;
    if (turn !== 0) camera.rotation.y += turn * TURN_SPEED * delta;

    // Desired floor velocity from the held keys, in the camera's heading.
    const f = input.forward;
    const r = input.strafe;
    const yaw = camera.rotation.y; // YXZ order → .y is the heading; pitch is ignored for walking
    const speed = input.run ? RUN_SPEED : WALK_SPEED;
    const wantX = (-Math.sin(yaw) * f + Math.cos(yaw) * r) * speed;
    const wantZ = (-Math.cos(yaw) * f - Math.sin(yaw) * r) * speed;

    const v = velocity.current;
    v[0] = MathUtils.damp(v[0], wantX, ACCEL, delta);
    v[1] = MathUtils.damp(v[1], wantZ, ACCEL, delta);
    if (Math.abs(v[0]) < 1e-3 && Math.abs(v[1]) < 1e-3) v[0] = v[1] = 0;
    if (v[0] !== 0 || v[1] !== 0) {
      const from: Vec2 = [camera.position.x, camera.position.z];
      const to: Vec2 = [from[0] + v[0] * delta, from[1] + v[1] * delta];
      const next = clampMoveToPolygon(from, to, room.floorPolygon, WALK_MARGIN, obstacles);
      camera.position.x = next[0];
      camera.position.z = next[1];
    }
    const eye = Math.min(
      floorElevationAt(room, camera.position.x, camera.position.z) + WALKTHROUGH_EYE_HEIGHT,
      room.ceilingHeight - 0.3,
    );
    camera.position.y = MathUtils.damp(camera.position.y, eye, 15, delta);
    lastYaw.current = camera.rotation.y;
  });

  return (
    <PointerLockControls
      makeDefault
      selector={WALK_LOCK_SELECTOR}
      pointerSpeed={0.8}
      minPolarAngle={Math.PI / 2 - PITCH_LIMIT}
      maxPolarAngle={Math.PI / 2 + PITCH_LIMIT}
    />
  );
}
