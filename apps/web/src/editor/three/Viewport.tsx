import { selectEffectiveCapturedObjects } from '../capturedSelectors';
import { editorPointerEvents } from './handlePriority';
import { capturedPermissions } from '../capturedEdits';
import { SurfacePicker } from './SurfacePicker';
import { Canvas, useThree } from '@react-three/fiber';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MathUtils } from 'three';
import { fixtureOn, sceneBackground } from '@keyif/scene-engine';
import { type CameraMode, useEditorStore } from '../editor.store';
import { useFrozenDuringRunDrag } from '../useFrozenDuringRunDrag';
import { useVisibleIssueIds } from '../IssueNotices';
import { CameraRig } from './CameraRig';
import { clickClearsSelection } from './deselect';
import { installClickGesture, takeClick } from './clickGesture';
import { ShellSelectionToolbar } from '../ShellSelectionToolbar';
import { cursorFor, ORBIT_CURSOR } from './cursors';
import { RoomMeasurements, SpacingLines } from './MeasurementOverlay';
import { PlacedItemMesh, SelectedItemToolbar } from './PlacedItemMesh';
import { CapturedObjectsMesh } from './CapturedObjectsMesh';
import { RoomShell } from './RoomShell';
import { RunPartsLayer } from './RunPartsLayer';
import { KitchenGhost } from './KitchenGhost';
import { KitchenTargetChips } from './KitchenTargetChips';
import { WalkthroughRig } from './WalkthroughRig';
import { fixtureProps, useLitFixtureIds } from './fixtureLights';
import { Lights } from './Lights';
import { captureSize, registerCapture } from '../share/image';
import { SunHandle } from './SunHandle';
import { SHADOW_ONLY_LAYER } from './shadowLayers';
import { SecondFingerCancel } from './SecondFingerCancel';
import { RendererInfoProbe, rendererOverlayEnabled } from './RendererInfoProbe';

/**
 * Safety net for stuck drags. If a drag's own onPointerUp/onPointerCancel never runs (a lost
 * native event, or a re-render that swaps out the object R3F thinks holds pointer capture),
 * the canvas can keep routing every future pointer event to that stale target — nothing else
 * becomes selectable and the selection is stuck until reload. A real button release always
 * reaches window regardless of capture, so use it to force the capture and the `dragging` flag
 * to clear even when the app's own handlers missed it.
 */
export function PointerCaptureSafetyNet() {
  const { gl } = useThree();
  useEffect(() => {
    const releaseStuckCapture = (e: PointerEvent) => {
      const store = useEditorStore.getState();
      if (store.dragPointerId !== null && store.dragPointerId !== e.pointerId) return;
      const canvas = gl.domElement;
      if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      const now = useEditorStore.getState();
      if (!now.dragging) return;
      // Review MJ3: a run drag's cancel reverts (§5.3: no undo entry); only its lift drops it. Free and captured items
      // keep their own rule (a cancel ends the drag where it is, as `Draggable.onPointerCancel` intends).
      if (e.type === 'pointercancel' && now.runDrag) now.cancelDrag();
      else now.setDragging(false, e.pointerId);
    };
    window.addEventListener('pointerup', releaseStuckCapture);
    window.addEventListener('pointercancel', releaseStuckCapture);
    return () => {
      window.removeEventListener('pointerup', releaseStuckCapture);
      window.removeEventListener('pointercancel', releaseStuckCapture);
    };
  }, [gl]);
  return null;
}

/** B2: the canvas's click-or-drag tracking (see clickGesture.ts); a tap also drops any shell hover (S4). */
function ClickGestureTracker() {
  const { gl } = useThree();
  useEffect(
    () =>
      installClickGesture(gl.domElement, () => {
        if (useEditorStore.getState().hoveredShell) useEditorStore.getState().setHoveredShell(null);
      }),
    [gl],
  );
  return null;
}

function CaptureView() {
  const { gl, scene, camera } = useThree();
  useEffect(() => registerCapture(() => new Promise<Blob>((resolve, reject) => {
    // Rendering and copying the drawing buffer happen together; preserveDrawingBuffer stays off.
    gl.render(scene, camera);
    const size = captureSize(gl.domElement.width, gl.domElement.height);
    let canvas = gl.domElement;
    if (size.width !== canvas.width || size.height !== canvas.height) {
      const scaled = document.createElement('canvas');
      scaled.width = size.width; scaled.height = size.height;
      const context = scaled.getContext('2d');
      if (!context) { reject(new Error('CAPTURE_FAILED')); return; }
      context.drawImage(canvas, 0, 0, size.width, size.height);
      canvas = scaled;
    }
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('CAPTURE_FAILED')), 'image/png');
  })), [gl, scene, camera]);
  return null;
}

function SceneContents() {
  const readOnly = useEditorStore((s) => s.readOnly);
  const room = useEditorStore((s) => s.room);
  // AI-06: while a proposal is under review the merged preview scene is drawn instead of the real one.
  const scene = useEditorStore((s) => s.aiPreview ?? s.scene);
  const aiLocked = useEditorStore((s) => s.aiPhase !== 'idle');
  const products = useEditorStore((s) => s.products);
  const selectedCapturedId = useEditorStore((s) => s.selectedCapturedId);
  const selectedId = useEditorStore((s) => s.selectedId);
  const validation = useEditorStore((s) => s.aiPreviewValidation ?? s.validation);
  const mode = useEditorStore((s) => s.cameraMode);
  const sheet = useEditorStore((s) => s.sheet);
  const wallPick = useEditorStore((s) => s.wallPick);
  const showRoomMeasurements = useEditorStore((s) => s.measurements.room);
  const structureDrafts = useEditorStore((s) => s.structureDrafts);
  const activeOpeningId = useEditorStore((s) => s.activeOpeningId);
  const activeStructureId = useEditorStore((s) => s.activeStructureId);
  const selectedShell = useEditorStore((s) => s.selectedShell);
  const { invalidate } = useThree();
  // CV3-05a3 (§8): a run drag moves kitchen modules only; the room shell (walls, floor, ceiling, openings) reads none of
  // that, so it keeps the scene it had when the drag began and re-renders nothing per move.
  const shellScene = useFrozenDuringRunDrag((s) => s.aiPreview ?? s.scene);
  useEffect(
    () => invalidate(),
    [
      scene,
      selectedId,
      selectedCapturedId,
      validation,
      mode,
      structureDrafts,
      activeStructureId,
      activeOpeningId,
      selectedShell,
      invalidate,
    ],
  );
  // CV2-14b: which fixtures really cast light; the other `on` fixtures only glow.
  const litIds = useLitFixtureIds(room, scene, products);
  // Task 40: while the structures panel has unsaved edits, draw those instead of the saved ones.
  const shellRoom = useMemo(
    () => (room && structureDrafts ? { ...room, structures: structureDrafts } : room),
    [room, structureDrafts],
  );

  const captured = useEditorStore(selectEffectiveCapturedObjects);
  // Task 59: a marker shows while its issue is fresh, the issues panel is open, or the item is hovered or selected.
  const { blocked, warned } = useVisibleIssueIds();
  useEffect(() => invalidate(), [blocked, warned, invalidate]);
  if (!room || !shellRoom || !scene) return null;
  const editable = !readOnly && !aiLocked && mode !== 'FLOOR_PLAN' && mode !== 'WALKTHROUGH' && !wallPick;
  const fixtureOverrides = new Map(
    scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]),
  );

  return (
    <>
      <color attach="background" args={[sceneBackground(scene.lighting)]} />
      <CursorController editable={editable} mode={mode} />
      <PointerCaptureSafetyNet />
      <SecondFingerCancel />
      <ClickGestureTracker />
      <SurfacePicker />
      <CaptureView />
      <Lights room={room} scene={scene} products={products} />
      {mode === 'WALKTHROUGH' ? (
        <WalkthroughRig room={room} />
      ) : (
        <CameraRig room={room} mode={mode} />
      )}
      <MemoRoomShell room={shellRoom} scene={shellScene ?? scene} />
      <CapturedObjectsMesh objects={captured} editable={editable} />
      {!readOnly && sheet === 'lighting' &&
        (mode === 'ORBIT' || mode === 'DOLLHOUSE' || mode === 'TOP_3D' || mode === 'ELEVATION') && (
          <SunHandle room={room} scene={scene} />
        )}
      {mode !== 'WALKTHROUGH' && <SpacingLines />}
      {showRoomMeasurements && mode !== 'WALKTHROUGH' && (
        <RoomMeasurements room={room} mode={mode} />
      )}
      {/* CV3-04 §8.3: the run parts, a sibling of the item loop (worktop, plinth, cornice per run). */}
      <RunPartsLayer />
      {/* CV3-05a §6.1: the Mutfak tool's plan preview (≤ 2 draws, never raycast). */}
      <KitchenGhost />
      <KitchenTargetChips />
      {scene.items.map((item) => {
        // The store's own product object: PlacedItemMesh applies a configured size itself, so its memo holds (CV3-02 §9).
        const product = products[item.productId];
        if (!product) return null;
        return (
          <PlacedItemMesh
            key={item.id}
            item={item}
            product={product}
            selected={item.id === selectedId}
            blocked={blocked.has(item.id)}
            warned={warned.has(item.id)}
            editable={editable}
            {...fixtureProps(
              product,
              // CV2-16c2: "on" also follows the default-spots switch, so a switched-off default spot neither lights nor glows.
              { ...fixtureOverrides.get(item.id), on: fixtureOn(scene, item) },
              litIds.has(item.id),
            )}
          />
        );
      })}
    </>
  );
}

/**
 * The one thing that touches the canvas's CSS cursor (see cursorFor's own docs for the priority
 * order). Runs as a plain effect, not per frame: none of its inputs change more than a few times a
 * second, so there is nothing to gain from checking on every render.
 */
function CursorController({ editable, mode }: { editable: boolean; mode: CameraMode }) {
  const { gl } = useThree();
  // The renderer is a hook return value the linter treats as read-only; go through a ref to reach
  // its DOM element (same trick CameraRig uses for the camera).
  const mutableGl = useRef(gl);
  useEffect(() => {
    mutableGl.current = gl;
  }, [gl]);
  const dragging = useEditorStore((s) => s.dragging);
  const orbiting = useEditorStore((s) => s.orbiting);
  const hoveredItem = useEditorStore((s) => s.hoveredItemId !== null);
  const hoveredCaptured = useEditorStore((s) => s.hoveredCapturedId !== null);
  const hoveredShell = useEditorStore((s) => s.hoveredShell !== null);
  const hoveredCapturedMovable = useEditorStore((s) => {
    if (!s.hoveredCapturedId || s.selectedCapturedId !== s.hoveredCapturedId) return false;
    const raw = s.room?.capturedObjects.find((object) => object.id === s.hoveredCapturedId);
    return Boolean(raw && capturedPermissions(raw).move);
  });
  const hoveredHandle = useEditorStore((s) => s.hoveredHandle);
  const wallPick = useEditorStore((s) => s.wallPick);
  const hoveredWall = useEditorStore((s) => s.hoveredWall);
  useEffect(() => {
    mutableGl.current.domElement.style.cursor = wallPick
      ? orbiting ? (mode === 'TOP_DOWN' ? 'grabbing' : ORBIT_CURSOR) : hoveredWall !== null ? 'pointer' : 'auto'
      : cursorFor({
          editable, dragging, orbiting, hoveredItem, hoveredCaptured, hoveredCapturedMovable,
          hoveredShell, hoveredHandle, mode,
        });
  }, [
    editable, dragging, orbiting, hoveredItem, hoveredCaptured, hoveredCapturedMovable,
    hoveredShell, hoveredHandle, hoveredWall, wallPick, mode,
  ]);
  return null;
}

/** CV3-05a3 (§8): memoised here (the shell's handler tests call `RoomShell` as a plain function). */
const MemoRoomShell = memo(RoomShell);

export function Viewport() {
  const mode = useEditorStore((s) => s.cameraMode);
  const ortho = mode === 'TOP_DOWN';
  const previousOrtho = useRef(ortho);
  const [canvasVisible, setCanvasVisible] = useState(true);
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // TOP_DOWN must remount its orthographic canvas. Fade the new canvas in from the editor backdrop,
  // with a safety reveal in case WebGL never calls onCreated (for example after a context loss).
  useLayoutEffect(() => {
    if (previousOrtho.current === ortho || reducedMotion) {
      previousOrtho.current = ortho;
      return;
    }
    previousOrtho.current = ortho;
    setCanvasVisible(false);
    const safety = window.setTimeout(() => setCanvasVisible(true), 500);
    return () => window.clearTimeout(safety);
  }, [ortho, reducedMotion]);

  // CV3-02 §10: draw calls and triangles next to the PerfMeter fps (dev builds with ?perf=1 only).
  const rendererOverlay = rendererOverlayEnabled(window.location.search);

  const revealCanvas = () => {
    if (reducedMotion) return;
    requestAnimationFrame(() => setCanvasVisible(true));
  };
  return (
    <div className="relative size-full bg-ink-100">
      <Canvas
        shadows
        dpr={[1, 1.75]}
        orthographic={ortho}
        camera={
          ortho
            ? { position: [0, 20, 0], zoom: 1, near: 0.1, far: 100 }
            : { fov: 50, position: [5, 4, 6], near: 0.05, far: 200 }
        }
        key={ortho ? 'ortho' : 'persp'}
        // Task 61 review (N5): the always-on-top orange handle wins the raycast over nearer furniture or the ceiling.
        events={editorPointerEvents}
        className="touch-none transition-opacity duration-[180ms]"
        style={{ opacity: canvasVisible || reducedMotion ? 1 : 0 }}
        // Pointer-lock click target for the walkthrough (see WALK_LOCK_SELECTOR).
        data-walk-lock=""
        onCreated={({ camera }) => {
          // WebGLShadowMap filters casters against the view camera's layers.
          camera.layers.enable(SHADOW_ONLY_LAYER);
          if (ortho) camera.up.set(0, 0, -1);
          camera.rotation.order = 'YXZ';
          camera.rotation.x = -MathUtils.degToRad(30);
          revealCanvas();
        }}
        // A click that hits nothing interactive — the sky/background, the ground outside the room —
        // clears every selection (task 58-C: a wall or the floor is now selected instead). B2: only a
        // short, still, single-pointer press counts, never an orbit/pan drag.
        onPointerMissed={(event) => {
          const s = useEditorStore.getState();
          if (
            !s.readOnly &&
            (s.selectedId || s.selectedCapturedId || s.selectedShell) &&
            clickClearsSelection(event, s) &&
            takeClick(event)
          )
            s.select(null);
        }}
      >
        <SceneContents />
        {rendererOverlay && <RendererInfoProbe />}
      </Canvas>
      <SelectedItemToolbar />
      <ShellSelectionToolbar />
    </div>
  );
}
