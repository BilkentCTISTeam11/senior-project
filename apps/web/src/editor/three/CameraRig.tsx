import { registerSurfaceCameraTarget } from '../surfaceCamera';
import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { registerKitchenCamera } from '../kitchenCamera';
import { MathUtils, type OrthographicCamera, type PerspectiveCamera, Vector3 } from 'three';
import { type RoomDocument } from '@keyif/scene-schema';
import { elevationCamera } from '@keyif/scene-engine';
import { type CameraMode, useEditorStore } from '../editor.store';
import {
  clampZoom,
  dollyDistance,
  dollyLimitsOf,
  ORTHO_ZOOM,
  topViewDistanceToFit,
  type ZoomDirection,
  zoomLimitsOf,
} from './zoom';
import {
  type CameraPose,
  clampOrbitTarget,
  easeInOutCubic,
  interpolateOrbit,
  type OrbitPose,
  orbitPoseOf,
  overheadPose,
} from './cameraTransition';
import { sunHandleFrame, type VisibleWindow } from './sunHandleFrame';
import { lightingVisibleWindow } from '../sheets/sheetSnap';
import { applyPinchZoom, pinchCentreNdc, type PinchState, pinchStateOf } from './pinchZoom';
import { touchCount, watchTouchPositions } from './touchPositions';
import { onSecondFinger } from './touchGesture';
import { handOverToCamera } from './SecondFingerCancel';

const MIN_DISTANCE = 1.2;
const DEFAULT_FOV = 50;
const CAMERA_TRANSITION_MS = 600;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * FR-DSN-20/22/23/25: per-mode camera rules. Orbit is bounded so a first-time user cannot
 * lose the room off-screen; the 2D top view locks rotation; dollhouse is a corner preset with
 * tighter angle bounds. The 3D top-down and wall views are ordinary 3D cameras that merely start at
 * a fixed position (straight above the room / eye level facing a wall): from there they orbit,
 * pan and zoom like "3D", including stepping back out of the room.
 */
/** CV3-05a2 review m3: the vertical view offset (px) under an open phone kitchen sheet of `panelHeight` px. */
export function kitchenViewOffset(sheet: string | null, width: number, height: number, panelHeight: number): number {
  if (sheet !== 'kitchen' || width >= 768 || panelHeight <= 0) return 0;
  return Math.round(Math.min(panelHeight, height * 0.45) / 2);
}

export function CameraRig({ room, mode }: { room: RoomDocument; mode: CameraMode }) {
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const { camera, size, gl } = useThree();
  useEffect(() => registerSurfaceCameraTarget(() => controls.current?.target ?? null), []);
  const mutableCamera = useRef(camera);
  // CV3-05a3: the toolbar's and keys' screen direction along a run.
  useEffect(() => registerKitchenCamera(() => mutableCamera.current), []);
  const request = useEditorStore((s) => s.cameraRequest);
  const selectedId = useEditorStore((s) => s.selectedId);
  const scene = useEditorStore((s) => s.scene);
  const sheet = useEditorStore((s) => s.sheet);
  const sheetSnap = useEditorStore((s) => s.sheetSnap);
  const elevationWall = useEditorStore((s) => s.elevationWall);
  const dragging = useEditorStore((s) => s.dragging);
  const setOrbiting = useEditorStore((s) => s.setOrbiting);
  // CV3-05a §6.1 (M9) / 05a2 review m3: on a phone the non-modal kitchen sheet covers the bottom of the view; the
  // projection (perspective or the top-down orthographic one) shifts by half the panel's measured height, so what the
  // camera looks at stays centred in the part above the sheet.
  const kitchenSheetHeight = useEditorStore((s) => s.kitchenSheetHeight);
  const kitchenOffset = kitchenViewOffset(sheet, size.width, size.height, kitchenSheetHeight);
  useEffect(() => {
    const cam = camera as PerspectiveCamera | OrthographicCamera;
    if (kitchenOffset > 0) cam.setViewOffset(size.width, size.height, 0, kitchenOffset, size.width, size.height);
    else cam.clearViewOffset();
    return () => cam.clearViewOffset();
  }, [camera, kitchenOffset, size.width, size.height]);
  const lightingMode = sheet === 'lighting' && (mode === 'ORBIT' || mode === 'DOLLHOUSE')
    ? mode
    : null;

  // CV2-19 B: every persisted edit ends in `setRoom(serverDocument)` with a fresh `floorPolygon` array of the same values; keyed on the
  // reference, `bounds` changed and the effect below re-framed the camera on each toolbar change. So `bounds` is memoised on a value
  // key: the polygon rounded to 1e-4, the ceiling height and the room id (a room or design switch re-frames even for the same polygon).
  const roomId = useEditorStore((s) => s.roomId);
  const boundsKey = `${roomId ?? ''}|${room.ceilingHeight}|${room.floorPolygon
    .map((p) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`)
    .join(';')}`;
  const bounds = useMemo(() => {
    const xs = room.floorPolygon.map((p) => p[0]);
    const zs = room.floorPolygon.map((p) => p[1]);
    const minX = Math.min(...xs),
      maxX = Math.max(...xs),
      minZ = Math.min(...zs),
      maxZ = Math.max(...zs);
    return {
      minX,
      maxX,
      minZ,
      maxZ,
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
      span: Math.max(maxX - minX, maxZ - minZ, room.ceilingHeight),
    };
    // Keyed on `boundsKey` (values, not references): an openings-only or round-trip update must not recompute this, because bounds is
    // a dep of the reset-camera effect below and would snap the camera away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey]);
  const aspect = size.width / Math.max(size.height, 1);
  const targetBox = useMemo(() => ({ ...bounds, ceilingHeight: room.ceilingHeight }), [bounds, room.ceilingHeight]);
  // The straight-down fit can be farther than the usual maximum on a narrow phone; never clip it.
  const top3dDistance = useMemo(
    () => room.ceilingHeight + topViewDistanceToFit(bounds.span, aspect),
    [room.ceilingHeight, bounds.span, aspect],
  );
  // 54-F / 60-C: the lighting frame is fitted to what the open panel leaves visible (see Sheet.tsx: on
  // desktop a 420 px card 108 px from the right edge, on a phone everything above the bottom sheet at its
  // current snap), below the top bar. Never let the zoom limit pull it closer.
  const phoneLightingSnap = lightingMode && size.width < 768 ? sheetSnap : null;
  const lightingWindow = useMemo(
    (): VisibleWindow =>
      lightingVisibleWindow(size.width, size.height, sheet ? sheetSnap : null),
    [size.width, size.height, sheet, sheetSnap],
  );
  const lightingDistance = useMemo(() => {
    if (!lightingMode) return 0;
    const pose = sunHandleFrame(bounds, room.ceilingHeight, lightingMode, aspect, DEFAULT_FOV, lightingWindow);
    return new Vector3(...pose.position).distanceTo(new Vector3(...pose.target));
  }, [lightingMode, bounds, room.ceilingHeight, aspect, lightingWindow]);
  const maxDistance = lightingMode
    ? Math.max(bounds.span * 4.5, lightingDistance * 1.25)
    : mode === 'TOP_3D' ? Math.max(bounds.span * 3, top3dDistance * 1.25) : bounds.span * 3;
  const elevation = useMemo(
    // A wall index left over from a bigger room must not take the whole viewport down.
    () =>
      elevationCamera(room, Math.min(elevationWall, room.floorPolygon.length - 1), aspect),
    [room, elevationWall, aspect],
  );
  // The wall view may come closer to its wall than the others (detail), and goes as far back as they do.
  const distanceLimits = { min: mode === 'ELEVATION' ? elevation.minDistance : MIN_DISTANCE, max: maxDistance };
  const transition = useRef<{
    from: OrbitPose;
    goal: OrbitPose;
    to: CameraPose; // the exact landing pose, applied at the end rather than the blend's last step
    startedAt: number | null;
  } | null>(null);
  // Written by the frame loop every frame: the pose is never allocated per frame.
  const flight = useRef<CameraPose>({ position: [0, 0, 0], target: [0, 0, 0], fov: DEFAULT_FOV });
  const initialFrame = useRef(true);
  // 60-C (S4, Q7): the user orbited, panned or zoomed since the last lighting frame; a later sheet snap keeps their view.
  // Set only when the camera pose actually changed by the user (a tap, a pinch that has not moved yet, or a sun-handle
  // drag, which disables the controls, do not count); `applyingPose` marks the rig's own pose writes.
  const userMovedSinceFrame = useRef(false);
  const applyingPose = useRef(false);
  // The target of the rig's last pose write; the pan clamp keeps it reachable (see clampOrbitTarget).
  const rigTarget = useRef(new Vector3());
  const rigPlacedTarget = useRef(false);
  // Task 65 (B-zoom): the camera's distance / zoom before the controls' last dolly step, while two fingers are down, so the
  // pinch can zoom about its centre (see pinchZoom.ts). Taken when the second finger lands and after every change.
  const pinchPrevious = useRef<PinchState>({ radius: 0, zoom: 1 });
  const [transitioning, setTransitioning] = useState(false);
  const transitioningRef = useRef(false);
  useEffect(() => {
    transitioningRef.current = transitioning;
  }, [transitioning]);
  useEffect(() => {
    watchTouchPositions();
    return onSecondFinger(() => {
      const c = controls.current;
      if (!c) return;
      // B3: before OrbitControls sees this finger, cancel a touch drag and give the controls back (they are owned here).
      handOverToCamera(c, transitioningRef.current || transition.current !== null);
      pinchStateOf(c.object, c.target, pinchPrevious.current);
    });
  }, []);
  // A mode change relaxes the limits in the very render that carries it, so the outgoing pose is
  // never clamped to the new mode's bounds for a frame before the flight starts.
  const [seenMode, setSeenMode] = useState(mode);
  if (seenMode !== mode) {
    setSeenMode(mode);
    setTransitioning(true);
  }
  // Do not let OrbitControls clamp the outgoing pose while it is travelling to a mode with tighter limits.
  const controlDistanceLimits = transitioning
    ? {
        min: 0.6,
        max: Math.max(maxDistance, top3dDistance * 1.25),
      }
    : distanceLimits;

  const setPerspectiveFov = (fov: number) => {
    const perspective = mutableCamera.current as PerspectiveCamera;
    if (!perspective.isPerspectiveCamera || perspective.fov === fov) return;
    perspective.fov = fov;
    perspective.updateProjectionMatrix();
  };

  const poseForFrame = (kind: 'reset' | 'focus'): CameraPose => {
    const target = new Vector3(bounds.cx, room.ceilingHeight * 0.35, bounds.cz);
    const focusing = kind === 'focus' && selectedId && mode !== 'TOP_3D' && mode !== 'ELEVATION';
    // Give the farther handle room at every azimuth, including straight overhead, only while the
    // lighting controls are open. Explicit focus requests keep their usual close-up framing.
    if (lightingMode && !focusing)
      return {
        ...sunHandleFrame(bounds, room.ceilingHeight, lightingMode, aspect, DEFAULT_FOV, lightingWindow),
        fov: DEFAULT_FOV,
      };
    if (focusing) {
      const item = scene?.items.find((i) => i.id === selectedId);
      if (item) target.set(item.position.x, item.position.y + 0.4, item.position.z);
    }
    const dist = focusing ? Math.max(2.5, bounds.span * 0.6) : bounds.span * 1.35;
    const position = new Vector3();
    let fov = DEFAULT_FOV;
    if (mode === 'TOP_DOWN') {
      position.set(target.x, dist * 2, target.z + 0.001);
    } else if (mode === 'DOLLHOUSE') {
      position.set(
        bounds.maxX + dist * 0.6,
        room.ceilingHeight + dist * 0.55,
        bounds.maxZ + dist * 0.6,
      );
    } else if (mode === 'TOP_3D') {
      // Straight down (0°) from the middle of the room, no side view. Wall tops are ceilingHeight
      // closer to the camera than the floor and look correspondingly bigger: the distance fits the
      // span at that height.
      const overhead = overheadPose([bounds.cx, bounds.cz], top3dDistance, DEFAULT_FOV);
      target.fromArray(overhead.target);
      position.fromArray(overhead.position);
    } else if (mode === 'ELEVATION') {
      target.fromArray(elevation.target);
      position.fromArray(elevation.position);
      fov = elevation.fov;
    } else {
      position.set(
        target.x + dist * 0.55,
        room.ceilingHeight * 0.9 + dist * 0.35,
        target.z + dist * 0.85,
      );
    }
    return {
      position: [position.x, position.y, position.z],
      target: [target.x, target.y, target.z],
      fov,
    };
  };

  const currentPose = (): CameraPose => {
    const c = controls.current;
    const cam = mutableCamera.current as PerspectiveCamera;
    return {
      position: [cam.position.x, cam.position.y, cam.position.z],
      target: c ? [c.target.x, c.target.y, c.target.z] : [bounds.cx, 0, bounds.cz],
      fov: cam.isPerspectiveCamera ? cam.fov : DEFAULT_FOV,
    };
  };

  const applyPose = (pose: CameraPose) => {
    const c = controls.current;
    if (!c) return;
    const cam = mutableCamera.current as PerspectiveCamera;
    cam.position.set(pose.position[0], pose.position[1], pose.position[2]);
    c.target.set(pose.target[0], pose.target[1], pose.target[2]);
    rigTarget.current.copy(c.target);
    rigPlacedTarget.current = true;
    setPerspectiveFov(pose.fov);
    applyingPose.current = true;
    try {
      c.update();
    } finally {
      applyingPose.current = false;
    }
  };

  /**
   * Ends OrbitControls' damping glide (the inertia a swipe or pinch leaves behind) at once. Without this the
   * leftover `sphericalDelta` / `panOffset` is added on top of every frame of a rig flight and keeps moving the
   * camera after it lands, which also reads as a user move (60-C, Q7).
   */
  const stopInertia = () => {
    const c = controls.current;
    if (!c || !c.enableDamping) return;
    c.enableDamping = false;
    applyingPose.current = true;
    try {
      c.update(); // undamped: applies and clears what is left
    } finally {
      applyingPose.current = false;
      c.enableDamping = true;
    }
  };

  const frame = (kind: 'reset' | 'focus') => {
    const c = controls.current;
    if (!c) {
      setTransitioning(false);
      return;
    }
    const pose = poseForFrame(kind);
    if (lightingMode && kind === 'reset') userMovedSinceFrame.current = false;
    const framed = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    const instant =
      initialFrame.current ||
      (framed as OrthographicCamera).isOrthographicCamera ||
      prefersReducedMotion();
    initialFrame.current = false;
    if (instant) {
      transition.current = null;
      stopInertia();
      applyPose(pose);
      setTransitioning(false);
      if ((framed as OrthographicCamera).isOrthographicCamera) framed.zoom = 1;
      fitOrtho();
      publishZoomLimits();
      return;
    }
    // Capture the live pose, including an interrupted transition's current frame, before restarting.
    transition.current = {
      from: orbitPoseOf(currentPose()),
      goal: orbitPoseOf(pose),
      to: pose,
      startedAt: null,
    };
    // After the live pose is captured: the flight's first frame overwrites whatever this moves.
    stopInertia();
    c.enabled = false;
    setTransitioning(true);
  };

  const fitOrtho = () => {
    const cam = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    if ((cam as OrthographicCamera).isOrthographicCamera) {
      const o = cam as OrthographicCamera;
      const aspect = size.width / size.height;
      const half = bounds.span * 0.62;
      o.left = -half * aspect;
      o.right = half * aspect;
      o.top = half;
      o.bottom = -half;
      o.near = 0.1;
      o.far = 100;
      o.updateProjectionMatrix();
    }
  };

  /** Tells the zoom buttons whether the current view can still zoom in / out. */
  const publishZoomLimits = () => {
    const c = controls.current;
    if (!c) return;
    const cam = mutableCamera.current;
    const limit = (cam as OrthographicCamera).isOrthographicCamera
      ? zoomLimitsOf(cam.zoom, ORTHO_ZOOM)
      : dollyLimitsOf(cam.position.distanceTo(c.target), {
          min: distanceLimits.min,
          max: distanceLimits.max,
        });
    useEditorStore.getState().setZoomAtLimit(limit);
  };

  /** One zoom-button step: ortho cameras scale `zoom`, perspective cameras dolly along the view ray. */
  const zoomBy = (direction: ZoomDirection) => {
    const c = controls.current;
    if (!c) return;
    // Zoom is deliberately immediate, even if a camera move was underway: land that move first so the
    // camera is never left at an in-between position or field of view.
    if (transition.current) applyPose(transition.current.to);
    transition.current = null;
    userMovedSinceFrame.current = true;
    setTransitioning(false);
    const cam = mutableCamera.current;
    if ((cam as OrthographicCamera).isOrthographicCamera) {
      const o = cam as OrthographicCamera;
      o.zoom = clampZoom(o.zoom, direction, ORTHO_ZOOM);
      o.updateProjectionMatrix();
    } else {
      const offset = cam.position.clone().sub(c.target);
      const next = dollyDistance(offset.length(), direction, {
        min: distanceLimits.min,
        max: distanceLimits.max,
      });
      cam.position.copy(c.target).add(offset.setLength(next));
    }
    c.update();
    publishZoomLimits();
  };

  // Re-frame on mode change, elevation wall change, and explicit reset/focus requests.
  useEffect(() => {
    mutableCamera.current = camera;
  }, [camera]);
  // MOD-3 §3.4: the Viewport is unmounted while the configurator sheet is open. The pose is read the moment the sheet opens (the
  // store notifies subscribers synchronously, before React unmounts this rig) and put back when the rig mounts again.
  useEffect(
    () =>
      useEditorStore.subscribe((state, previous) => {
        if (!state.modularSheet || previous.modularSheet) return;
        // The walkthrough's eye pose is not an orbit pose: never saved, so the orbit camera is framed afresh on return.
        if (state.cameraMode === 'WALKTHROUGH' || previous.cameraMode === 'WALKTHROUGH') return;
        const pose = currentPose();
        state.setModularCameraPose({ position: pose.position, target: pose.target });
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    const saved = useEditorStore.getState().modularCameraPose;
    if (saved && initialFrame.current) {
      const restore = () => {
        initialFrame.current = false;
        useEditorStore.getState().setModularCameraPose(null);
        applyPose({ position: saved.position, target: saved.target, fov: DEFAULT_FOV });
        publishZoomLimits();
      };
      if (controls.current) {
        restore();
        return;
      }
      // The controls attach a frame late on some mounts: try again on the next frame, then frame the room as usual.
      const id = requestAnimationFrame(() => {
        if (controls.current && initialFrame.current) restore();
        else frame('reset');
      });
      return () => cancelAnimationFrame(id);
    }
    frame('reset');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, elevationWall, bounds]);
  // CV2-19 B (owner): opening or closing the lighting sheet keeps the camera where it is, so no lighting frame was made and nothing
  // moved: the phone snap effect below must not reframe either (it would fly the camera at the first snap change). The sun handle stays
  // reachable by orbiting; `maxDistance` still allows the zoom-out the lighting frame needed.
  useEffect(() => {
    if (lightingMode) userMovedSinceFrame.current = true;
  }, [lightingMode]);
  // 60-C: a phone lighting sheet that settles at another height reframes into the new visible area, unless the user
  // has moved the camera since the last lighting frame. Opening and closing the panel are the effect above.
  const seenLightingSnap = useRef(phoneLightingSnap);
  useEffect(() => {
    const previous = seenLightingSnap.current;
    seenLightingSnap.current = phoneLightingSnap;
    if (previous === phoneLightingSnap || previous === null || phoneLightingSnap === null) return;
    if (!userMovedSinceFrame.current) frame('reset');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneLightingSnap]);
  // A request that predates this mount (mode switches remount the rig) is not ours to replay.
  const handledNonce = useRef(request?.nonce ?? 0);
  useEffect(() => {
    if (!request || request.nonce === handledNonce.current) return;
    handledNonce.current = request.nonce;
    if (request.kind === 'zoomIn') zoomBy('in');
    else if (request.kind === 'zoomOut') zoomBy('out');
    else frame(request.kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  useEffect(fitOrtho, [size]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame(() => {
    const active = transition.current;
    if (!active) return;
    if (active.startedAt === null) active.startedAt = performance.now();
    const progress = Math.min(1, Math.max(0, (performance.now() - active.startedAt) / CAMERA_TRANSITION_MS));
    const amount = easeInOutCubic(progress);
    const c = controls.current;
    const cam = mutableCamera.current as PerspectiveCamera;
    if (!c) return;
    // Blend around the target (see OrbitPose); writes into a reused pose, so nothing is allocated here.
    const pose = interpolateOrbit(active.from, active.goal, amount, flight.current);
    cam.position.set(pose.position[0], pose.position[1], pose.position[2]);
    c.target.set(pose.target[0], pose.target[1], pose.target[2]);
    rigTarget.current.copy(c.target);
    rigPlacedTarget.current = true;
    setPerspectiveFov(pose.fov);
    c.update();
    if (progress === 1) {
      applyPose(active.to); // exact target, rather than a floating-point approximation.
      transition.current = null;
      setTransitioning(false);
      publishZoomLimits();
    }
    // With the orbit controls (-1), before the shell fade (SHELL_FADE_PRIORITY): a flight's pose is the one the walls fade
    // for in the same frame (phone round 2, review N1).
  }, -1);

  // 3D top-down and the wall view are the ordinary 3D camera with a different starting position: the
  // overhead one needs a minimum polar angle of 0 (not 10°) to be reachable, the eye-level one a maximum
  // of 90° (not 88°), and every 3D control works from there.
  const orbitLimits =
    mode === 'DOLLHOUSE'
      ? { minPolar: MathUtils.degToRad(25), maxPolar: MathUtils.degToRad(60) }
      : {
          minPolar: mode === 'TOP_3D' ? 0 : MathUtils.degToRad(10),
          maxPolar: MathUtils.degToRad(mode === 'ELEVATION' ? 90 : 88),
        };
  // The flight interpolates through poses the target mode would not allow; OrbitControls clamps
  // the polar angle on every update, so the limits open up until it lands.
  const polarLimits = transitioning ? { minPolar: 0, maxPolar: Math.PI } : orbitLimits;
  const rotate = mode !== 'TOP_DOWN'; // every 3D view; only the orthographic 2D top view is flat

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enabled={!dragging && !transitioning}
      enableRotate={rotate}
      enablePan
      enableZoom
      enableDamping
      dampingFactor={0.12}
      minDistance={controlDistanceLimits.min}
      maxDistance={controlDistanceLimits.max}
      minZoom={ORTHO_ZOOM.min}
      maxZoom={ORTHO_ZOOM.max}
      minPolarAngle={polarLimits.minPolar}
      maxPolarAngle={polarLimits.maxPolar}
      // The cursor: a hold-drag on the view (rotate or pan) reads as "grabbing" while it lasts.
      onStart={() => setOrbiting(true)}
      onEnd={() => setOrbiting(false)}
      // Keep the pan target inside the room so the user can never lose it (FR-DSN-22).
      onChange={() => {
        const c = controls.current;
        if (!c) return;
        // A change outside the rig's own pose writes and flights is the user's (orbit, pan, pinch, wheel, damping).
        if (!applyingPose.current && !transition.current) userMovedSinceFrame.current = true;
        // Two touch fingers: the dolly step the controls just made is redone about the point between the fingers.
        if (touchCount() === 2) {
          const centre = pinchCentreNdc(gl.domElement.getBoundingClientRect());
          if (centre && !applyingPose.current && !transition.current)
            applyPinchZoom(c.object as PerspectiveCamera | OrthographicCamera, c.target, pinchPrevious.current, centre);
          pinchStateOf(c.object, c.target, pinchPrevious.current);
        }
        clampOrbitTarget(
          c.target,
          targetBox,
          rigPlacedTarget.current ? rigTarget.current : null,
        );
        publishZoomLimits();
      }}
      mouseButtons={{ LEFT: rotate ? 0 : 2, MIDDLE: 1, RIGHT: 2 }}
      touches={{ ONE: rotate ? 0 : 1, TWO: 2 }}
    />
  );
}
