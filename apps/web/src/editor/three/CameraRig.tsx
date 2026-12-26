import { registerSurfaceCameraTarget } from '../surfaceCamera';
import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { frameDistance, registerCameraFramer, registerKitchenCamera, visibleFramePose, type FrameRequest } from '../kitchenCamera';
import { registerViewCamera } from '../viewHeading';
import { MathUtils, type OrthographicCamera, type PerspectiveCamera, Vector3 } from 'three';
import { type RoomDocument } from '@keyif/scene-schema';
import { ceilingElevationAt, effectiveRoom, elevationCamera, floorElevationAt } from '@keyif/scene-engine';
import { type CameraMode, dimsOf, useEditorStore } from '../editor.store';
import { compositionOfItem } from '../modularEditing';
import { runFade } from '../runs';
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
  easeStep,
  gestureDevice,
  newWheelGesture,
  pendingDolly,
  pendingOrthoZoom,
  type WheelLike,
  wheelPanShift,
  wheelZoomLog,
} from './wheelInput';
import {
  type CameraPose,
  clampOrbitTarget,
  copyPose,
  easeInOutCubic,
  interpolateOrbit,
  type OrbitPose,
  orbitPoseOf,
  overheadPose,
} from './cameraTransition';
import { sunHandleFrame, type VisibleWindow } from './sunHandleFrame';
import { halfRatioOf, LIFTED_BOTTOM_ROW_PX, lightingVisibleWindow, snapHeights } from '../sheets/sheetSnap';
import { selectEffectiveCapturedObjects } from '../capturedSelectors';
import { shiftPoseIntoWindow } from './focusFrame';
import { fitOrthoTop, fitPose, freeWindow, posePointsFit, roomPoints, WHOLE_CANVAS } from './roomFit';
import { SIDE_SHEET_INSET_PX } from '../FloatingSelectionToolbar';
import { applyPinchZoom, pinchCentreNdc, type PinchState, pinchStateOf } from './pinchZoom';
import { touchCount, watchTouchPositions } from './touchPositions';
import { onSecondFinger } from './touchGesture';
import { handOverToCamera } from './SecondFingerCancel';
import { useAreaEdit } from '../areaEdit.store';
import { areaEdit3dEnabled } from '../sheets/areaListGate';
import { exitPose, type InspectLimits, polarLimits, type ViewOffset } from './inspectCamera';
import { type InspectPlan, inspectSubject, inspectSubjectKey, planInspect } from './inspectRigPlan';
import { registerCameraProbe, registerInspectRig } from './inspectEntry';
import { LEVEL_LOCK, type OrbitLimits, orbitModeLimits, restoreLimitsFor } from './orbitLimits';
import { registerSavedCameraSource, type SavedCameraSourcePose } from '../savedCameraSource';
import { type LensChange, type LensResult, publishLens, registerLens } from '../cameraLens';
import { insidePolygon } from '../render/renderBounds';
import {
  correctPose, EYE_ABOVE_FLOOR, EYE_BELOW_CEILING, focalOfFov, fovOfFocal, LENS_SHIFT_MAX, samePose, uncorrectPose, withEyeHeight, withFocal,
  withinOrbit,
} from './lensMath';
const DEFAULT_FOV = 50;
/** What decides how much of a phone's canvas an open sheet covers. */
type OpenSheet = Pick<ReturnType<typeof useEditorStore.getState>, 'sheet' | 'sheetSnap' | 'kitchenSheetHeight'>;
const CAMERA_TRANSITION_MS = 600;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * INS-00 INS-3: what the rig keeps while the product inspect mode runs. `returnPose` is the pose exit flies back to (the
 * live pose when inspect started, kept across a guest re-target); `fitKey` is the subject (box, anchor) the frame was fitted
 * to, so a re-fit only follows a real change.
 */
interface InspectSession {
  itemId: string;
  plan: InspectPlan;
  returnPose: CameraPose;
  fitKey: string | null;
  /** The canvas size and sheet state the frame was fitted to. */
  fitWindow: string;
}

/** The inspect limits OrbitControls is given as props once the enter flight has landed. */
type InspectLimitProps = Pick<InspectLimits, 'minDistance' | 'maxDistance' | 'minPolar' | 'maxPolar' | 'azimuth'>;

/** Relaxed minimum distance while a flight runs (an inspect close-up is nearer than any room view allows). */
const FLIGHT_MIN_DISTANCE = 0.2;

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
  const { camera, size, gl, events } = useThree();
  useEffect(() => registerSurfaceCameraTarget(() => controls.current?.target ?? null), []);
  const mutableCamera = useRef(camera);
  // CV3-05a3: the toolbar's and keys' screen direction along a run.
  useEffect(() => registerKitchenCamera(() => mutableCamera.current), []);
  // S1.2: the chat placement request reads the view direction from the live camera.
  useEffect(() => registerViewCamera(() => mutableCamera.current), []);
  const request = useEditorStore((s) => s.cameraRequest);
  const selectedId = useEditorStore((s) => s.selectedId);
  const selectedCapturedId = useEditorStore((s) => s.selectedCapturedId);
  const scene = useEditorStore((s) => s.scene);
  const sheet = useEditorStore((s) => s.sheet);
  const sheetSnap = useEditorStore((s) => s.sheetSnap);
  const elevationWall = useEditorStore((s) => s.elevationWall);
  const dragging = useEditorStore((s) => s.dragging);
  // LV-8b step 4: an area-edit handle gesture (3D "Düzenle") disables the orbit like a scene drag does, and only while it is active.
  const areaEdit3d = areaEdit3dEnabled();
  const areaEditDragging = useAreaEdit((s) => areaEdit3d && s.gesture !== null);
  // INS-00: only the item id matters to the rig (a flag changed on the same inspect, like `switched`, is not a new flight).
  const inspectItemId = useEditorStore((s) => s.inspect?.itemId ?? null);
  const setOrbiting = useEditorStore((s) => s.setOrbiting);
  // CV3-05a §6.1 (M9) / 05a2 review m3: on a phone the non-modal kitchen sheet covers the bottom of the view; the
  // projection (perspective or the top-down orthographic one) shifts by half the panel's measured height, so what the
  // camera looks at stays centred in the part above the sheet.
  const kitchenSheetHeight = useEditorStore((s) => s.kitchenSheetHeight);
  const kitchenOffset = kitchenViewOffset(sheet, size.width, size.height, kitchenSheetHeight);
  // v1-7a: the live vertical shift (undefined = correction off), and inspect's own offset. `composeViewOffset` is the only writer of the
  // camera's view offset: the shift is added to the kitchen sheet's offset, or to inspect's while a flight blends the lens out or in.
  const lensShift = useRef<number | undefined>(undefined);
  const inspectOffset = useRef<ViewOffset | null>(null);
  const composeViewOffset = (cam: PerspectiveCamera | OrthographicCamera) => {
    const perspective = (cam as PerspectiveCamera).isPerspectiveCamera;
    const shift = perspective ? (lensShift.current ?? 0) : 0;
    const inspected = perspective ? inspectOffset.current : null;
    if (inspected) {
      const { fullWidth, fullHeight, x, y, width, height } = inspected;
      cam.setViewOffset(fullWidth, fullHeight, x, y + shift * fullHeight, width, height);
      return;
    }
    const y = kitchenOffset + shift * size.height;
    if (y !== 0) cam.setViewOffset(size.width, size.height, 0, y, size.width, size.height);
    else cam.clearViewOffset();
  };
  useEffect(() => {
    const cam = camera as PerspectiveCamera | OrthographicCamera;
    composeViewOffset(cam);
    return () => cam.clearViewOffset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      lightingVisibleWindow(size.width, size.height, sheet ? sheetSnap : null, halfRatioOf(sheet)),
    [size.width, size.height, sheet, sheetSnap],
  );
  const lightingDistance = useMemo(() => {
    if (!lightingMode) return 0;
    const pose = sunHandleFrame(bounds, room.ceilingHeight, lightingMode, aspect, DEFAULT_FOV, lightingWindow);
    return new Vector3(...pose.position).distanceTo(new Vector3(...pose.target));
  }, [lightingMode, bounds, room.ceilingHeight, aspect, lightingWindow]);
  const elevation = useMemo(
    // A wall index left over from a bigger room must not take the whole viewport down.
    () =>
      elevationCamera(room, Math.min(elevationWall, room.floorPolygon.length - 1), aspect),
    [room, elevationWall, aspect],
  );
  // GENEL-09: the canvas no control or panel covers. The kitchen sheet already shifts the picture (`kitchenOffset`), so its window does too.
  const roomWindowUnder = (open: OpenSheet): VisibleWindow => {
    const covered = !open.sheet
      ? 0
      : size.width >= 768
        ? SIDE_SHEET_INSET_PX
        : open.sheet === 'kitchen'
          ? open.kitchenSheetHeight
          : snapHeights(size.height, halfRatioOf(open.sheet))[open.sheetSnap] + (open.sheetSnap === 'small' ? LIFTED_BOTTOM_ROW_PX : 0);
    const free = freeWindow(size.width, size.height, covered);
    const shift = kitchenViewOffset(open.sheet, size.width, size.height, open.kitchenSheetHeight) / Math.max(size.height, 1);
    return { ...free, top: free.top + shift, bottom: free.bottom + shift };
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the function reads the canvas size and its argument only
  const roomWindow = useMemo(() => roomWindowUnder({ sheet, sheetSnap, kitchenSheetHeight }), [size.width, size.height, sheet, sheetSnap, kitchenSheetHeight]);
  // A desktop keeps the usual view as long as the room is on the canvas at all; on a phone the controls take too much of it.
  const keepWindow = size.width < 768 ? roomWindow : WHOLE_CANVAS;
  /** The start pose (first frame, view change, reset) of the 3D views: the usual one, or moved back until the whole room is visible. */
  const startPose = useMemo((): CameraPose | null => {
    const { cx, cz, maxX, maxZ, span } = bounds;
    const height = room.ceilingHeight;
    const dist = span * 1.35;
    const target: CameraPose['target'] = [cx, height * 0.35, cz];
    const usual: CameraPose | null =
      mode === 'ORBIT'
        ? { position: [cx + dist * 0.55, height * 0.9 + dist * 0.35, cz + dist * 0.85], target, fov: DEFAULT_FOV }
        : mode === 'DOLLHOUSE'
          ? { position: [maxX + dist * 0.6, height + dist * 0.55, maxZ + dist * 0.6], target, fov: DEFAULT_FOV }
          : // Straight down (0°) from the middle of the room, no side view. Wall tops are ceilingHeight closer to the camera than the floor
            // and look correspondingly bigger: the distance fits the span at that height.
            mode === 'TOP_3D' ? overheadPose([cx, cz], top3dDistance, DEFAULT_FOV) : null;
    if (!usual) return null;
    const points = roomPoints(room.floorPolygon, height);
    return posePointsFit(usual, points, aspect, keepWindow) ? usual : fitPose(usual, points, aspect, roomWindow);
    // `bounds` follows the polygon's values (see above), so an equal document does not make a new pose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, bounds, room.ceilingHeight, top3dDistance, aspect, keepWindow, roomWindow]);
  const orthoFrameIn = (window: VisibleWindow) =>
    fitOrthoTop({ width: bounds.maxX - bounds.minX, depth: bounds.maxZ - bounds.minZ, span: bounds.span }, aspect, size.width < 768 ? window : WHOLE_CANVAS, window);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the function reads these values only
  const orthoFrame = useMemo(() => orthoFrameIn(roomWindow), [bounds, aspect, size.width, roomWindow]);
  /**
   * How the 2D top view was last framed: under which sheet, and how far off the room's centre. A new canvas size (a turned phone) works
   * the same frame out again, whatever sheet is open by then.
   */
  const orthoFramed = useRef<{ under: OpenSheet; x: number; z: number } | null>(null);
  // The farthest start pose of this view and room so far: an open sheet needs a farther one, and closing it must not pull the camera in.
  const startDistance = startPose ? new Vector3(...startPose.position).distanceTo(new Vector3(...startPose.target)) : 0;
  const [farthest, setFarthest] = useState({ mode, bounds, height: room.ceilingHeight, distance: startDistance });
  const sameStart = farthest.mode === mode && farthest.bounds === bounds && farthest.height === room.ceilingHeight;
  const startReach = sameStart ? Math.max(farthest.distance, startDistance) : startDistance;
  if (!sameStart || !Object.is(farthest.distance, startReach)) setFarthest({ mode, bounds, height: room.ceilingHeight, distance: startReach });
  // FR-DSN-20/22/23/25 (see `orbitModeLimits`): this mode's distance and polar limits at this canvas size and sheet state.
  const modeLimits = orbitModeLimits({
    mode,
    span: bounds.span,
    lightingDistance: lightingMode ? lightingDistance : null,
    top3dDistance,
    elevationMinDistance: elevation.minDistance,
    startDistance: startReach,
  });
  const maxDistance = modeLimits.maxDistance;
  // S1-01 §5: while a restored saved camera rests, the mode limits widened so its pose fits (it may have been saved with the lighting
  // sheet open or at another aspect). Cleared by the next user move, mode change, reset or inspect. The ref is read by handlers.
  const [restoreLimits, setRestoreLimitsState] = useState<OrbitLimits | null>(null);
  const restoreLimitsRef = useRef<OrbitLimits | null>(null);
  const setRestoreLimits = (limits: OrbitLimits | null) => {
    if (restoreLimitsRef.current === limits) return;
    restoreLimitsRef.current = limits;
    setRestoreLimitsState(limits);
  };
  // S1-01 §5: set by the restore effect so the mode effect, in the same commit, does not reset-frame over the restored pose.
  const skipModeFrame = useRef(false);
  // S1-01 (review 3): the restore limits an inspect session put aside; its fly-back lands on that pose again, so they return with it.
  const limitsBeforeInspect = useRef<OrbitLimits | null>(null);
  // S1-01 (review 5): a restore that landed in its next-frame retry; the mode effect's retry of the same commit then stands down.
  const restoreLandedLate = useRef(false);
  // v1-7a: correction is on in the resting pose: the polar angle is locked level, in the props below and in every direct write.
  const [levelLocked, setLevelLocked] = useState(false);
  // The wall view may come closer to its wall than the others (detail), and goes as far back as they do.
  // INS-00 INS-3: the inspect session (a ref, so every handler reads the live one) and the limits it hands OrbitControls.
  const session = useRef<InspectSession | null>(null);
  const [inspectLimits, setInspectLimits] = useState<InspectLimitProps | null>(null);
  const modeDistanceLimits = { min: modeLimits.minDistance, max: maxDistance };
  // INS-00: while inspecting, the one source of the zoom limits for `zoomBy`, `publishZoomLimits` and the controls is the
  // inspect frame's (read from the session ref, which is set the moment inspect starts, not a render later).
  const activeDistanceLimits = () => {
    const active = session.current;
    const restored = restoreLimitsRef.current;
    return active
      ? { min: active.plan.frame.limits.minDistance, max: active.plan.frame.limits.maxDistance }
      : restored ? { min: restored.minDistance, max: restored.maxDistance } : modeDistanceLimits;
  };
  const distanceLimits = inspectLimits
    ? { min: inspectLimits.minDistance, max: inspectLimits.maxDistance }
    : restoreLimits ? { min: restoreLimits.minDistance, max: restoreLimits.maxDistance } : modeDistanceLimits;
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
  /** The part of the wheel's zoom the camera has not travelled yet, and when it was last stepped. */
  const wheelZoom = useRef({ pending: 0, at: 0 });
  const wheelGesture = useRef(newWheelGesture());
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
  // S1-01: a restore flight may land farther (or nearer) than any mode limit; the flight's limits include its pose.
  const controlDistanceLimits = transitioning
    ? {
        min: Math.min(FLIGHT_MIN_DISTANCE, restoreLimits?.minDistance ?? Infinity),
        max: Math.max(maxDistance, top3dDistance * 1.25, restoreLimits?.maxDistance ?? 0),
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
    const focusing = kind === 'focus' && (selectedId || selectedCapturedId) && mode !== 'TOP_3D' && mode !== 'ELEVATION';
    // Give the farther handle room at every azimuth, including straight overhead, only while the
    // lighting controls are open. Explicit focus requests keep their usual close-up framing.
    if (lightingMode && !focusing)
      return {
        ...sunHandleFrame(bounds, room.ceilingHeight, lightingMode, aspect, DEFAULT_FOV, lightingWindow),
        fov: DEFAULT_FOV,
      };
    if (!focusing && startPose) return copyPose(startPose);
    if (focusing) {
      const item = selectedId ? scene?.items.find((i) => i.id === selectedId) : undefined;
      if (item) target.set(item.position.x, item.position.y + 0.4, item.position.z);
      else if (selectedCapturedId) {
        // M9-5: a scanned box (a review row's "Göster" or a tap on the row).
        const box = selectEffectiveCapturedObjects(useEditorStore.getState()).find((o) => o.id === selectedCapturedId);
        if (box) target.set(box.position.x, box.position.y + box.height / 2, box.position.z);
      }
    }
    const dist = focusing ? Math.max(2.5, bounds.span * 0.6) : bounds.span * 1.35; // the latter: only the 2D top view gets here
    const position = new Vector3();
    let fov = DEFAULT_FOV;
    if (mode === 'TOP_DOWN') {
      if (!focusing) target.set(target.x + orthoFrame.x, target.y, target.z + orthoFrame.z);
      position.set(target.x, dist * 2, target.z + 0.001);
    } else if (mode === 'DOLLHOUSE') {
      position.set(
        bounds.maxX + dist * 0.6,
        room.ceilingHeight + dist * 0.55,
        bounds.maxZ + dist * 0.6,
      );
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
    const pose: CameraPose = {
      position: [position.x, position.y, position.z],
      target: [target.x, target.y, target.z],
      fov,
    };
    // M9-5: the scan review panel covers part of the view (the lower part of a phone); the object it points at goes into the part that stays visible.
    return focusing && sheet === 'match' ? shiftPoseIntoWindow(pose, lightingWindow, aspect) : pose;
  };

  const currentPose = (): CameraPose => {
    const c = controls.current;
    const cam = mutableCamera.current as PerspectiveCamera;
    return {
      position: [cam.position.x, cam.position.y, cam.position.z],
      target: c ? [c.target.x, c.target.y, c.target.z] : [bounds.cx, 0, bounds.cz],
      fov: cam.isPerspectiveCamera ? cam.fov : DEFAULT_FOV,
      ...(lensShift.current === undefined ? {} : { verticalShift: lensShift.current }),
    };
  };

  // v1-7a: what a run of focal or of height changes from the lens panel started with, and where it left the camera: every step is worked
  // out from the start, so a limit on the way takes nothing for good. A run ends when anything else moves the camera.
  const focalRun = useRef<{ from: { fov: number; shift: number }; fov: number; shift: number } | null>(null);
  const heightRun = useRef<{ from: CameraPose; at: CameraPose } | null>(null);

  const setLensShift = (shift: number | undefined) => {
    if (lensShift.current === shift) return;
    lensShift.current = shift;
    composeViewOffset(mutableCamera.current as PerspectiveCamera | OrthographicCamera);
  };

  const applyPose = (pose: CameraPose) => {
    const c = controls.current;
    if (!c) return;
    setLensShift(pose.verticalShift);
    setLevelLocked(pose.verticalShift !== undefined);
    // The limit props may not change value in the next render (the same or another corrected camera), so the controls get the lock here too.
    if (pose.verticalShift !== undefined) {
      c.minPolarAngle = LEVEL_LOCK.minPolar;
      c.maxPolarAngle = LEVEL_LOCK.maxPolar;
    } else if (c.minPolarAngle === c.maxPolarAngle) {
      // Leaving a corrected view at once: the lock must not level this pose. The next render writes the same mode limits as props.
      const free = restoreLimitsFor(pose, modeLimits);
      c.minPolarAngle = free.minPolar;
      c.maxPolarAngle = free.maxPolar;
    }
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

  /** The camera goes to `pose`: a flight, or a cut when asked, on the first frame, on an orthographic camera and with reduced motion. */
  const flyTo = (pose: CameraPose, cut = false, keepRestoreLimits = false) => {
    // S1-01: any flight but a restore (or the way back to a restored pose) ends the widened limits of a restored camera.
    if (!keepRestoreLimits) setRestoreLimits(null);
    // v1-7a: any other pose ends a run of lens changes (the panel's own change starts or continues its run after this).
    focalRun.current = null;
    heightRun.current = null;
    wheelZoom.current.pending = 0;
    const c = controls.current;
    if (!c) {
      setTransitioning(false);
      return;
    }
    const framed = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    const instant =
      cut ||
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
      // A focused item is not off the room's centre: it stays where it was put.
      const whole = Math.abs(pose.target[0] - bounds.cx - orthoFrame.x) < 1e-6 && Math.abs(pose.target[2] - bounds.cz - orthoFrame.z) < 1e-6;
      orthoFramed.current = whole ? { under: { sheet, sheetSnap, kitchenSheetHeight }, x: orthoFrame.x, z: orthoFrame.z } : null;
      fitOrtho(orthoFrame.half);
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

  const frame = (kind: 'reset' | 'focus') => {
    if (!controls.current) {
      setTransitioning(false);
      return;
    }
    const pose = poseForFrame(kind);
    if (lightingMode && kind === 'reset') userMovedSinceFrame.current = false;
    setRestoreLimits(null); // S1-01: a frame is the mode's own pose again
    flyTo(pose);
  };

  const fitOrtho = (half: number) => {
    const cam = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    if ((cam as OrthographicCamera).isOrthographicCamera) {
      const o = cam as OrthographicCamera;
      const aspect = size.width / size.height;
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
      : dollyLimitsOf(cam.position.distanceTo(c.target), activeDistanceLimits());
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
    wheelZoom.current.pending = 0;
    userMovedSinceFrame.current = true;
    setRestoreLimits(null); // S1-01: a zoom step is a user move
    setTransitioning(false);
    const cam = mutableCamera.current;
    if ((cam as OrthographicCamera).isOrthographicCamera) {
      const o = cam as OrthographicCamera;
      o.zoom = clampZoom(o.zoom, direction, ORTHO_ZOOM);
      o.updateProjectionMatrix();
    } else {
      const offset = cam.position.clone().sub(c.target);
      const next = dollyDistance(offset.length(), direction, activeDistanceLimits());
      cam.position.copy(c.target).add(offset.setLength(next));
    }
    c.update();
    publishZoomLimits();
  };


  // ───────────── INS-00 INS-3: product inspect mode ─────────────
  const applyInspectOffset = (offset: ViewOffset | null) => {
    inspectOffset.current = offset;
    composeViewOffset(mutableCamera.current as PerspectiveCamera | OrthographicCamera);
  };

  // CV3-09 §7.4: the interior editor frames a zone's front (orbit only; a flight like any other, instant under reduced motion).
  const framer = useRef<(r: FrameRequest) => boolean>(() => false);
  useEffect(() => {
    framer.current = (r) => {
      if (mode !== 'ORBIT') return false;
      const visible = visibleFramePose(r, DEFAULT_FOV, aspect, maxDistance * 0.95, kitchenOffset, size.height);
      if (visible) {
        flyTo({ position: visible.position, target: visible.target, fov: DEFAULT_FOV });
        return true;
      }
      const dist = frameDistance(r.span, DEFAULT_FOV, aspect);
      flyTo({
        position: [r.target[0] + r.normal[0] * dist, r.target[1] + dist * 0.08, r.target[2] + r.normal[1] * dist],
        target: r.target,
        fov: DEFAULT_FOV,
      });
      return true;
    };
  });
  useEffect(() => registerCameraFramer((r) => framer.current(r)), []);
  /** The inspect frame for `itemId` from the live camera, or null (it cannot be framed). Reads the store, not a render's copy. */
  const inspectPlanFor = (itemId: string, current: CameraPose, currentMode: CameraMode): InspectPlan | null => {
    const store = useEditorStore.getState();
    if (!store.scene) return null;
    return planInspect({
      scene: store.scene,
      room,
      dims: dimsOf(store.products),
      inspect: { itemId, compositionId: compositionOfItem(store.scene, itemId)?.id ?? null },
      fade: runFade(store.room, store.scene, store.templates),
      current,
      currentMode,
      canvas: { width: size.width, height: size.height },
      sheetSnap: store.sheetSnap,
      sheetOpen: store.sheet !== null,
      roomSpan: bounds.span,
    });
  };

  // The entry points ask this before `enterInspect`, so an item that cannot be framed never flips the camera mode.
  useEffect(
    () =>
      registerInspectRig((itemId) => {
        const cam = mutableCamera.current as PerspectiveCamera;
        return cam.isPerspectiveCamera && inspectPlanFor(itemId, currentPose(), useEditorStore.getState().cameraMode) !== null;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [room, size.width, size.height, bounds],
  );

  // Dev builds only: the e2e test reads the live camera (see inspectEntry.ts).
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return registerCameraProbe(() => {
      const c = controls.current;
      const cam = mutableCamera.current as PerspectiveCamera;
      if (!c || !cam.isPerspectiveCamera) return null;
      const screen = c.target.clone().project(cam);
      return {
        position: cam.position.toArray(),
        target: c.target.toArray(),
        fov: cam.fov,
        distance: cam.position.distanceTo(c.target),
        targetScreen: { x: ((screen.x + 1) / 2) * size.width, y: ((1 - screen.y) / 2) * size.height },
        canvas: { width: size.width, height: size.height },
        viewOffset: cam.view?.enabled === true,
        verticalShift: lensShift.current ?? null,
      };
    });
  }, [size.width, size.height]);

  /**
   * A cut applies its pose through `OrbitControls.update`, which clamps to the limits the PREVIOUS render handed it (inspect's
   * on the way out, the mode's on the way in). The limits open up first; the next render sets the new ones.
   */
  const relaxControls = () => {
    const c = controls.current;
    if (!c) return;
    c.minDistance = FLIGHT_MIN_DISTANCE;
    c.maxDistance = Math.max(maxDistance, top3dDistance * 1.25, c.maxDistance);
    c.minPolarAngle = 0;
    c.maxPolarAngle = Math.PI;
    c.minAzimuthAngle = -Infinity;
    c.maxAzimuthAngle = Infinity;
  };

  /** Fits the camera to the inspected item and flies there. `retarget` keeps the pose exit returns to. */
  const fitInspect = (fresh: boolean) => {
    const store = useEditorStore.getState();
    const inspect = store.inspect;
    if (!inspect) return;
    const cam = mutableCamera.current as PerspectiveCamera;
    const live = currentPose();
    const plan = cam.isPerspectiveCamera ? inspectPlanFor(inspect.itemId, live, inspect.returnMode) : null;
    if (!plan) {
      // Cannot be framed after all (the camera became orthographic, the item vanished): inspect ends, nothing flies.
      session.current = null;
      setInspectLimits(null);
      applyInspectOffset(null); // a re-fit may fail after an earlier fit set it
      store.exitInspect();
      return;
    }
    const previous = session.current;
    // The pose before inspect: the live one, or where an interrupted flight was heading. A re-target keeps the first.
    const returnPose = fresh || !previous ? { ...(transition.current?.to ?? live) } : previous.returnPose;
    session.current = {
      itemId: inspect.itemId,
      plan,
      returnPose,
      fitKey: inspectSubjectKey(plan.subject),
      fitWindow: `${size.width}x${size.height}|${store.sheet !== null}|${store.sheetSnap}`,
    };
    if (fresh || !previous) store.setInspectReturnPose(copyPose(returnPose));
    userMovedSinceFrame.current = false;
    if (fresh || !previous) limitsBeforeInspect.current = restoreLimitsRef.current;
    setRestoreLimits(null); // S1-01: inspect has its own limits
    applyInspectOffset(plan.frame.viewOffset);
    const { limits } = plan.frame;
    setInspectLimits({
      minDistance: limits.minDistance,
      maxDistance: limits.maxDistance,
      minPolar: limits.minPolar,
      maxPolar: limits.maxPolar,
      azimuth: limits.azimuth,
    });
    relaxControls();
    flyTo(plan.frame.pose);
    // The inspect-owned switch to ORBIT has landed at once when the flight is a cut; otherwise `useFrame` reports it.
    if (!transition.current) store.markInspectSwitched();
  };

  /** Ends the rig's part of inspect: the view offset goes first, then the camera flies back where it was. */
  const leaveInspect = (flyBack: boolean) => {
    const ended = session.current;
    session.current = null;
    setInspectLimits(null);
    applyInspectOffset(null);
    const putAside = limitsBeforeInspect.current;
    limitsBeforeInspect.current = null;
    if (!ended || !flyBack) return;
    const store = useEditorStore.getState();
    // The way back is the saved pose, in the mode it was taken in. A restored mode (pending pose) is flown by the mode
    // effect below, and a mode the user switched to has its own frame: only a same-mode exit flies here.
    if (store.cameraMode !== 'ORBIT' || store.pendingCameraPose || ended.plan.returnMode !== 'ORBIT') return;
    relaxControls();
    setRestoreLimits(putAside);
    flyTo(exitPose({ returnPose: ended.returnPose, returnMode: ended.plan.returnMode }).pose, false, putAside !== null);
  };

  // S1-01 §4/§5: the pose source `saveCamera` reads (the latest render's closure; null while the camera is not at rest).
  const savedCameraSource = useRef<() => SavedCameraSourcePose | null>(() => null);
  useEffect(() => {
    savedCameraSource.current = () => {
      const cam = mutableCamera.current as PerspectiveCamera;
      if (!controls.current || !cam.isPerspectiveCamera) return null;
      if (transition.current || transitioningRef.current || session.current) return null;
      if (mode !== 'ORBIT' && mode !== 'TOP_3D' && mode !== 'DOLLHOUSE' && mode !== 'ELEVATION') return null;
      const pose = currentPose();
      return {
        mode,
        position: pose.position,
        target: pose.target,
        fov: pose.fov,
        ...(mode === 'ELEVATION' ? { elevationWall: Math.min(elevationWall, room.floorPolygon.length - 1) } : {}),
        aspect,
        ...(pose.verticalShift === undefined ? {} : { verticalShift: pose.verticalShift }),
      };
    };
  });
  useEffect(() => registerSavedCameraSource(() => savedCameraSource.current()), []);

  // S1-01 §5: a saved camera the store asked for. Declared before the inspect and mode effects: it ends a running inspect session
  // without its fly-back, and the mode effect of the same commit skips its reset frame. A request for another mode (or wall) waits for
  // the commit that brings it, also across a remount (the store field carries it, not a mount-seeded nonce).
  const cameraRestore = useEditorStore((s) => s.cameraRestore);
  useEffect(() => {
    const request = cameraRestore;
    if (!request || request.mode !== mode) return;
    if (request.mode === 'ELEVATION' && request.elevationWall !== elevationWall) return;
    const land = () => {
      const c = controls.current;
      if (!c) return false;
      if (session.current) leaveInspect(false);
      // §5 step 1: the landing writes the pose's own view offset (`composeViewOffset`). The phone kitchen sheet's offset stays; the pixel
      // guarantee is without it.
      relaxControls();
      stopInertia();
      const limits = restoreLimitsFor(request.pose, modeLimits);
      // `relaxControls` caps the distance at the room's; a pose saved with the lighting sheet open may be farther.
      c.minDistance = Math.min(c.minDistance, limits.minDistance);
      c.maxDistance = Math.max(c.maxDistance, limits.maxDistance);
      setRestoreLimits(limits);
      // Always a flight (zero-length under reduced motion, on the first frame, or for an `instant` request, S1-04): a mode change already
      // set `transitioning`, and only a landing clears it. The landing is `applyPose(pose)`, exact.
      flyTo(copyPose(request.pose), request.instant === true, true);
      if (!transition.current) {
        // Landed at once: the limit props may not change value in this render, so the controls get them here.
        c.minDistance = limits.minDistance;
        c.maxDistance = limits.maxDistance;
        c.minPolarAngle = limits.minPolar;
        c.maxPolarAngle = limits.maxPolar;
      }
      useEditorStore.getState().clearCameraRestore(request.nonce);
      userMovedSinceFrame.current = true;
      return true;
    };
    if (land()) {
      skipModeFrame.current = true;
      return;
    }
    // The controls attach a frame late on some mounts: try once more on the next frame, else drop the request.
    const id = requestAnimationFrame(() => {
      // Review 5: the mode effect's own late retry (scheduled after this one) must not reset-frame over a pose landed here.
      if (land()) restoreLandedLate.current = true;
      else useEditorStore.getState().clearCameraRestore(request.nonce);
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraRestore, mode, elevationWall]);

  // Inspect starts, re-targets (the guest list) or ends. Before the mode effect: an exit that restores the mode leaves the
  // pose in `pendingCameraPose`, which that effect flies; this one must see it first.
  useEffect(() => {
    if (inspectItemId === null) {
      if (session.current) leaveInspect(true);
      return;
    }
    if (session.current?.itemId === inspectItemId) return;
    fitInspect(session.current === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectItemId]);
  // The rig leaves with the camera in the canvas's hands again (the walkthrough and the configurator share it).
  useEffect(
    () => () => {
      if (session.current) {
        session.current = null;
        const cam = mutableCamera.current as PerspectiveCamera;
        if (cam.isPerspectiveCamera) {
          cam.clearViewOffset();
          cam.updateProjectionMatrix();
        }
      }
    },
    [],
  );
  // The box changed (rotate, variant, replace, resize) or the visible window did (canvas size, a sheet at another snap).
  const subjectKey = useEditorStore((s) => {
    if (!s.inspect || !s.scene || !room) return null;
    return inspectSubjectKey(inspectSubject(s.scene, room, dimsOf(s.products), s.inspect, runFade(s.room, s.scene, s.templates)));
  });
  const windowKey = useEditorStore((s) => `${s.sheet !== null}|${s.sheetSnap}`);
  useEffect(() => {
    const active = session.current;
    if (!active) return;
    // The re-fit follows a changed box always, and a changed window only until the user has orbited or zoomed (60-C rule).
    const boxChanged = subjectKey !== null && subjectKey !== active.fitKey;
    const windowChanged = `${size.width}x${size.height}|${windowKey}` !== active.fitWindow;
    if (!boxChanged && !windowChanged) return;
    if (boxChanged || !userMovedSinceFrame.current) fitInspect(false);
    else {
      active.fitWindow = `${size.width}x${size.height}|${windowKey}`;
      applyInspectOffset(inspectPlanFor(active.itemId, currentPose(), active.plan.returnMode)?.frame.viewOffset ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjectKey, windowKey, size.width, size.height]);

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
        // INS-00 §3.4a (R3 option b): opening the configurator from inspect already wrote the pre-inspect pose. Read from
        // the store, not this notification (a nested write by the reconciler may be newer); with no pose written (before
        // INS-3 records one) the live pose is still better than none.
        if (previous.inspect && useEditorStore.getState().pendingCameraPose) return;
        // The walkthrough's eye pose is not an orbit pose: never saved, so the orbit camera is framed afresh on return.
        if (state.cameraMode === 'WALKTHROUGH' || previous.cameraMode === 'WALKTHROUGH') return;
        // v1-7a: half-way through a flight with a shift the pose is neither level nor tilted: where it was heading is kept instead.
        const heading = lensShift.current === undefined ? null : transition.current;
        state.setPendingCameraPose(heading ? copyPose(heading.to) : currentPose());
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    // S1-01 §5: a saved camera landed (or is flying) in this commit; it is this mode's pose.
    if (skipModeFrame.current) {
      skipModeFrame.current = false;
      return;
    }
    setRestoreLimits(null);
    restoreLandedLate.current = false;
    const store = useEditorStore.getState();
    // INS-00: while inspect runs its flight owns the camera; the switch to ORBIT must not also reset-frame the room.
    if (store.inspect) return;
    const saved = store.pendingCameraPose;
    // R3: the pose inspect mode returns to, after it restored another mode: a flight there, not a reset frame.
    if (saved && !initialFrame.current) {
      store.setPendingCameraPose(null);
      flyTo(copyPose(saved));
      return;
    }
    if (saved && initialFrame.current) {
      const restore = () => {
        initialFrame.current = false;
        useEditorStore.getState().setPendingCameraPose(null);
        applyPose(copyPose(saved));
        publishZoomLimits();
      };
      if (controls.current) {
        restore();
        return;
      }
      // The controls attach a frame late on some mounts: try again on the next frame, then frame the room as usual.
      const id = requestAnimationFrame(() => {
        if (restoreLandedLate.current) return;
        if (controls.current && initialFrame.current) restore();
        else frame('reset');
      });
      return () => cancelAnimationFrame(id);
    }
    frame('reset');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, elevationWall, bounds]);
  // S1-01: the skip lives one commit. A same-mode restore never runs the mode effect; a later real mode change must still frame.
  useEffect(() => {
    skipModeFrame.current = false;
  });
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
    else {
      // INS-00: reset and focus end inspect first, then do their usual frame. With a restored mode the saved pose is dropped
      // and the mode effect frames that mode; in the same mode the frame is made here (nothing flies back first).
      if (useEditorStore.getState().inspect) {
        useEditorStore.getState().exitInspect();
        if (useEditorStore.getState().inspect) return; // refused (an AI phase): the reconciler ends it
        useEditorStore.getState().setPendingCameraPose(null);
        // eslint-disable-next-line react-hooks/set-state-in-effect -- a store request is the external event; the rig's own limits follow it
        leaveInspect(false);
      }
      if (useEditorStore.getState().cameraMode === mode) frame(request.kind);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  useEffect(() => {
    if (!(mutableCamera.current as OrthographicCamera).isOrthographicCamera) return;
    const framed = orthoFramed.current ?? { under: { sheet, sheetSnap, kitchenSheetHeight }, x: orthoFrame.x, z: orthoFrame.z };
    const next = orthoFrameIn(roomWindowUnder(framed.under));
    const [dx, dz] = [next.x - framed.x, next.z - framed.z];
    if (dx || dz) {
      // By the difference, so what the user moved stays moved.
      const { position, target, ...rest } = currentPose();
      applyPose({ ...rest, position: [position[0] + dx, position[1], position[2] + dz], target: [target[0] + dx, target[1], target[2] + dz] });
    }
    orthoFramed.current = { under: framed.under, x: next.x, z: next.z };
    fitOrtho(next.half);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size]);

  // ───────────── v1-7a: the lens panel (focal length, camera height, vertical correction), 3D view only ─────────────
  const lensOpen = sheet === 'cameraLens';
  /** Null while the panel is closed: nothing asks for a height then. */
  const lensRoom = useMemo(
    () => (lensOpen ? effectiveRoom(room, { designZones: scene?.designZones }) : null),
    [lensOpen, room, scene?.designZones],
  );
  /** The floor and ceiling at the eye, and the heights the eye may have between them (a very low spot keeps the lower one). */
  const eyeRange = (inRoom: RoomDocument, x: number, z: number) => {
    const floor = floorElevationAt(inRoom, x, z);
    const ceiling = ceilingElevationAt(inRoom, x, z);
    return { floor, ceiling, min: EYE_ABOVE_FLOOR, max: Math.max(EYE_ABOVE_FLOOR, ceiling - floor - EYE_BELOW_CEILING) };
  };
  const lensAvailable = () => mode === 'ORBIT' && !session.current && (mutableCamera.current as PerspectiveCamera).isPerspectiveCamera;
  /** The panel's readout, rounded to what it shows, so a frame that changes nothing visible writes nothing. */
  const publishLensReadout = () => {
    if (!lensRoom || !lensAvailable()) {
      publishLens(null);
      return;
    }
    const cam = mutableCamera.current as PerspectiveCamera;
    const { x, y, z } = cam.position;
    const { floor, ceiling, min, max } = eyeRange(lensRoom, x, z);
    const round = (value: number) => Math.round(value * 100) / 100;
    publishLens({
      focalMm: Math.round(focalOfFov(cam.fov, aspect)),
      heightM: round(y - floor),
      minHeightM: min,
      maxHeightM: round(max),
      aboveCeiling: y >= ceiling,
      outside: !insidePolygon(x, z, lensRoom.floorPolygon),
      tiltDeg: Math.round(90 - MathUtils.radToDeg(controls.current?.getPolarAngle() ?? Math.PI / 2)),
      shift: lensShift.current === undefined ? null : round(lensShift.current),
      ready: transition.current === null && !transitioningRef.current,
    });
  };
  const changeLens = (change: LensChange): LensResult => {
    if (!controls.current || !lensRoom || !lensAvailable() || transition.current || transitioningRef.current) return 'UNAVAILABLE';
    const pose = currentPose();
    // Inside the mode's own limits: a restored camera's widened ones end here, and the user's next drag must not jump.
    const cut = (next: CameraPose): LensResult => {
      flyTo(withinOrbit(next, modeLimits), true);
      userMovedSinceFrame.current = true;
      publishLensReadout(); // now, not on the next frame: the slider that sent the change shows this value
      return 'OK';
    };
    const fly = (next: CameraPose): LensResult => {
      flyTo(withinOrbit(next, modeLimits));
      userMovedSinceFrame.current = true;
      return 'OK';
    };
    switch (change.kind) {
      case 'focal': {
        const run = focalRun.current;
        const from =
          run && run.fov === pose.fov && run.shift === pose.verticalShift
            ? run.from
            : { fov: pose.fov, shift: pose.verticalShift ?? 0 };
        const next = withFocal(pose, fovOfFocal(change.mm, aspect), from);
        const result = cut(next);
        if (next.verticalShift !== undefined) focalRun.current = { from, fov: next.fov, shift: next.verticalShift };
        return result;
      }
      case 'height': {
        const { floor, min, max } = eyeRange(lensRoom, pose.position[0], pose.position[2]);
        const run = heightRun.current;
        const from = run && samePose(run.at, pose) ? run.from : pose;
        const result = cut(withEyeHeight(from, floor + Math.min(max, Math.max(min, change.metres)), modeLimits));
        heightRun.current = { from, at: currentPose() };
        return result;
      }
      case 'shift':
        if (pose.verticalShift === undefined) return 'UNAVAILABLE';
        return cut({ ...pose, verticalShift: Math.min(LENS_SHIFT_MAX, Math.max(-LENS_SHIFT_MAX, change.shift)) });
      case 'correction': {
        if (change.on === (pose.verticalShift !== undefined)) return 'OK';
        const next = change.on ? correctPose(pose, modeLimits) : uncorrectPose(pose, modeLimits);
        return next ? fly(next) : 'TOO_STEEP';
      }
      case 'reset':
        return fly({ ...(pose.verticalShift === undefined ? pose : uncorrectPose(pose, modeLimits)), fov: DEFAULT_FOV });
    }
  };
  const lensHandler = useRef(changeLens);
  useEffect(() => {
    lensHandler.current = changeLens;
  });
  useEffect(() => registerLens((change) => lensHandler.current(change)), []);
  // The panel opens with its values and leaves none behind (the frame loop keeps them current in between).
  useEffect(publishLensReadout, [sheet, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const advanceFlight = () => {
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
    setLensShift(pose.verticalShift);
    c.update();
    if (progress === 1) {
      applyPose(active.to); // exact target, rather than a floating-point approximation.
      transition.current = null;
      setTransitioning(false);
      publishZoomLimits();
      if (session.current) useEditorStore.getState().markInspectSwitched();
    }
  };
  // ───────────── desktop wheel and trackpad (see wheelInput.ts) ─────────────
  /** Applies `step` (ln of the distance factor) about the target. */
  const dollyBy = (step: number) => {
    const c = controls.current!;
    const cam = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    if ((cam as OrthographicCamera).isOrthographicCamera) {
      cam.zoom = Math.min(ORTHO_ZOOM.max, Math.max(ORTHO_ZOOM.min, cam.zoom * Math.exp(-step)));
      cam.updateProjectionMatrix();
    } else cam.position.sub(c.target).multiplyScalar(Math.exp(step)).add(c.target);
    c.update();
    // An orthographic zoom moves nothing, so the controls report no change for it.
    publishZoomLimits();
  };

  const advanceWheelZoom = () => {
    const zoom = wheelZoom.current;
    if (!zoom.pending) return;
    // A drag, a flight or inspect has the camera now.
    if (!controls.current?.enabled || transition.current || session.current) {
      zoom.pending = 0;
      return;
    }
    const now = performance.now();
    const step = easeStep(zoom.pending, now - zoom.at);
    zoom.at = now;
    zoom.pending -= step;
    dollyBy(step);
  };

  const onWheel = (event: WheelEvent) => {
    const now = performance.now();
    const wheel = event as WheelEvent & WheelLike;
    // A pinch says nothing about which device is scrolling.
    const device = wheel.ctrlKey ? 'unsure' : gestureDevice(wheelGesture.current, wheel, now);
    const c = controls.current;
    // Disabled controls (flight, item drag) ignore the wheel themselves; inspect keeps their own zoom.
    if (!c || !c.enabled || transition.current || session.current) return;
    event.preventDefault();
    event.stopPropagation();
    const cam = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    if (device === 'trackpad' && c.enablePan) {
      const next = wheelPanShift(cam, c.target, wheel.deltaX, wheel.deltaY, size).add(c.target);
      clampOrbitTarget(next, targetBox, rigPlacedTarget.current ? rigTarget.current : null);
      // Camera and target move together, so a pan stopped at the room's edge does not turn the view.
      cam.position.add(next).sub(c.target);
      c.target.copy(next);
      c.update();
      return;
    }
    const add = wheelZoomLog(wheel, device);
    if (!add) return;
    const zoom = wheelZoom.current;
    if (!zoom.pending) zoom.at = now;
    zoom.pending = (cam as OrthographicCamera).isOrthographicCamera
      ? pendingOrthoZoom(cam.zoom, zoom.pending, add, ORTHO_ZOOM)
      : pendingDolly(cam.position.distanceTo(c.target), zoom.pending, add, activeDistanceLimits());
    if (prefersReducedMotion()) {
      const step = zoom.pending;
      zoom.pending = 0;
      dollyBy(step);
    }
  };
  const wheelHandler = useRef(onWheel);
  useEffect(() => {
    wheelHandler.current = onWheel;
  });
  // The element the controls listen on (as drei picks it). Capture runs first, so a handled wheel never reaches them.
  const wheelElement = (events?.connected ?? gl?.domElement) as HTMLElement | undefined;
  useEffect(() => {
    const listener = (event: WheelEvent) => wheelHandler.current(event);
    wheelElement?.addEventListener('wheel', listener, { capture: true, passive: false });
    return () => wheelElement?.removeEventListener('wheel', listener, { capture: true });
  }, [wheelElement]);

  useFrame(() => {
    advanceFlight();
    advanceWheelZoom();
    publishLensReadout();
    // With the orbit controls (-1), before the shell fade (SHELL_FADE_PRIORITY): a flight's pose is the one the walls fade
    // for in the same frame (phone round 2, review N1).
  }, -1);

  // 3D top-down and the wall view are the ordinary 3D camera with a different starting position (see `orbitModeLimits`): every 3D
  // control works from there. A restored saved camera widens them until the next user move (S1-01).
  const orbitLimits = restoreLimits
    ? { minPolar: restoreLimits.minPolar, maxPolar: restoreLimits.maxPolar }
    : { minPolar: modeLimits.minPolar, maxPolar: modeLimits.maxPolar };
  // The flight interpolates through poses the target mode would not allow; OrbitControls clamps
  // the polar angle on every update, so the limits open up until it lands.
  const polarProps = transitioning
    ? { minPolar: 0, maxPolar: Math.PI }
    : inspectLimits
      ? { minPolar: inspectLimits.minPolar, maxPolar: inspectLimits.maxPolar }
      : levelLocked
        ? LEVEL_LOCK
        : orbitLimits;
  // Wall items only: the azimuth stays within 80 degrees of the wall's inward normal (INS-1 gives it in OrbitControls' frame).
  const azimuthProps =
    !transitioning && inspectLimits?.azimuth
      ? { min: inspectLimits.azimuth.min, max: inspectLimits.azimuth.max }
      : { min: -Infinity, max: Infinity };
  const rotate = mode !== 'TOP_DOWN'; // every 3D view; only the orthographic 2D top view is flat

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enabled={!dragging && !transitioning && !areaEditDragging}
      enableRotate={rotate}
      enablePan={inspectLimits === null}
      enableZoom
      enableDamping
      dampingFactor={0.12}
      minDistance={controlDistanceLimits.min}
      maxDistance={controlDistanceLimits.max}
      minZoom={ORTHO_ZOOM.min}
      maxZoom={ORTHO_ZOOM.max}
      minPolarAngle={polarProps.minPolar}
      maxPolarAngle={polarProps.maxPolar}
      minAzimuthAngle={azimuthProps.min}
      maxAzimuthAngle={azimuthProps.max}
      // The cursor: a hold-drag on the view (rotate or pan) reads as "grabbing" while it lasts.
      onStart={() => setOrbiting(true)}
      onEnd={() => setOrbiting(false)}
      // Keep the pan target inside the room so the user can never lose it (FR-DSN-22).
      onChange={() => {
        const c = controls.current;
        if (!c) return;
        // A change outside the rig's own pose writes and flights is the user's (orbit, pan, pinch, wheel, damping).
        if (!applyingPose.current && !transition.current) {
          userMovedSinceFrame.current = true;
          setRestoreLimits(null); // S1-01: the user moved away from the restored pose; the mode's limits apply again
        }
        // Two touch fingers: the dolly step the controls just made is redone about the point between the fingers.
        if (touchCount() === 2) {
          const centre = pinchCentreNdc(gl.domElement.getBoundingClientRect());
          // Inspect keeps its target on the item: no re-centring about the fingers (INS-00 3.2).
          if (centre && !applyingPose.current && !transition.current && !session.current)
            applyPinchZoom(c.object as PerspectiveCamera | OrthographicCamera, c.target, pinchPrevious.current, centre);
          pinchStateOf(c.object, c.target, pinchPrevious.current);
        }
        const inspecting = session.current;
        if (inspecting) {
          // The floor clamp of the polar range follows the distance (INS-1); the target stays on the item, so no pan clamp.
          if (!transition.current && !transitioningRef.current) {
            const range = polarLimits(
              inspecting.plan.frame.anchor,
              c.target.y,
              c.object.position.distanceTo(c.target),
            );
            c.minPolarAngle = range.min;
            c.maxPolarAngle = range.max;
          }
        } else
          clampOrbitTarget(
            c.target,
            targetBox,
            rigPlacedTarget.current ? rigTarget.current : null,
          );
        // v1-7a: a pan stopped at the floor or the ceiling stops the level camera with it.
        if (lensShift.current !== undefined && !transition.current) c.object.position.y = c.target.y;
        publishZoomLimits();
      }}
      mouseButtons={{ LEFT: rotate ? 0 : 2, MIDDLE: 1, RIGHT: 2 }}
      touches={{ ONE: rotate ? 0 : 1, TWO: 2 }}
    />
  );
}
