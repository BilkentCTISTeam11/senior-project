import { selectEffectiveCapturedObjects } from '../capturedSelectors';
import { editorPointerEvents } from './handlePriority';
import { capturedPermissions } from '../capturedEdits';
import { PlacementWallTargets } from './PlacementWallTargets';
import { SurfacePicker } from './SurfacePicker';
import { Canvas, useThree } from '@react-three/fiber';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MathUtils } from 'three';
import { effectiveRoom, fixtureOn, renderLights, sceneBackground } from '@keyif/scene-engine';
import { type CameraMode, useEditorStore } from '../editor.store';
import { useOpeningMove, withOpeningMove } from '../openingMove';
import { OpeningResizeHandles } from './OpeningResizeHandles';
import { sameShell } from '../shellSelection';
import { useFrozenDuringRunDrag } from '../useFrozenDuringRunDrag';
import { groupMemberIds } from '../modularEditing';
import { useVisibleIssueIds } from '../IssueNotices';
import { CameraRig } from './CameraRig';
import { EnvironmentLifecycle } from './EnvironmentLifecycle';
import { InspectController } from './InspectController';
import { InspectDimensionsLabel } from '../InspectDimensionsLabel';
import { clickClearsSelection } from './deselect';
import { installClickGesture, takeClick } from './clickGesture';
import { ShellSelectionToolbar } from '../ShellSelectionToolbar';
import { cursorFor, ORBIT_CURSOR } from './cursors';
import { RoomMeasurements, SpacingLines } from './MeasurementOverlay';
import { PlacedItemMesh, SelectedItemToolbar } from './PlacedItemMesh';
import { CapturedObjectsMesh } from './CapturedObjectsMesh';
import { RoomShell } from './RoomShell';
import { HomeStairsLayer } from './HomeStairsLayer';
import { useEditorHomeStairs } from '../useEditorHomeStairs';
import type { RoomStairView } from '@keyif/scene-engine';
import { RunPartsLayer } from './RunPartsLayer';
import { KitchenGhost } from './KitchenGhost';
import { KitchenTargetChips } from './KitchenTargetChips';
import { WalkthroughRig } from './WalkthroughRig';
import { fixtureDimsOf, fixtureProps } from './fixtureLights';
import { FixtureHalos } from './FixtureHalos';
import { HumanReference } from './HumanReference';
import { lightingAtTime } from '../lightingTime';
import { Lights } from './Lights';
import { LightingContext, LightItem, lightingModeFor } from './lampGlowGate';
import { PreviewDaylight, usePreviewDaylight } from './previewDaylight';
import { captureSize, registerCapture } from '../share/image';
import { SunHandle } from './SunHandle';
import { DISPLAY_SHADOWS } from './displayRig';
import { liveCameraGl, liveFrameloop, useLiveCameraStore } from './liveCamera';
import { BakedCamera } from './BakedCamera';
import { ScreenAoLayer } from './ScreenAoLayer';
import { renderLiveFrame } from './screenAo';
import { SecondFingerCancel } from './SecondFingerCancel';
import { RendererInfoProbe, rendererOverlayEnabled } from './RendererInfoProbe';
import { useAreaEdit } from '../areaEdit.store';
import { AreaEditHandles3D } from '../areaEdit/AreaEditHandles3D';
import { designZonesEditEnabled } from '../designZones/designZonesGate';
import { ZoneHandles3D } from '../designZones/ZoneHandles3D';
import { AreaEditToolbar3D } from '../areaEdit/AreaEditToolbar3D';
import { draftAreasOver } from '../areaEdit/draftShellRoom';
import { areaEdit3dEnabled } from '../sheets/areaListGate';
import { RenderBridge } from '../render/RenderBridge';
import { useRenderUi } from '../render/renderUi.store';
import { BakeLightmapLayer } from '../bake/BakeLightmapLayer';
import { useBakeStore } from '../bake/bake.store';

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
    // S7-07e review item 9: the same frame as the loop (the walkthrough's contact shadows included).
    renderLiveFrame(gl, scene, camera);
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

function SceneContents({ stairView }: { stairView: RoomStairView }) {
  const readOnly = useEditorStore((s) => s.readOnly);
  const room = useEditorStore((s) => s.room);
  // AI-06: while a proposal is under review the merged preview scene is drawn instead of the real one.
  const scene = useEditorStore((s) => s.aiPreview ?? s.scene);
  const bakeViewMode = useBakeStore((s) => s.viewMode);
  const solo = useBakeStore((s) => s.soloId);
  const aiLocked = useEditorStore((s) => s.aiPhase !== 'idle');
  const products = useEditorStore((s) => s.products);
  const selectedCapturedId = useEditorStore((s) => s.selectedCapturedId);
  const selectedId = useEditorStore((s) => s.selectedId);
  const selectedCompositionId = useEditorStore((s) => s.selectedCompositionId);
  // MOD-FIX-01 B: every member of the selected group gets the thinner group outline (the tapped one keeps the primary).
  const groupMembers = useMemo(() => groupMemberIds(scene, selectedCompositionId), [scene, selectedCompositionId]);
  const validation = useEditorStore((s) => s.aiPreviewValidation ?? s.validation);
  const mode = useEditorStore((s) => s.cameraMode);
  const lightingMode = useBakeStore((s) => lightingModeFor(s, mode));
  const daylight = usePreviewDaylight(room, scene, products, bakeViewMode, lightingMode === 'live' && !solo);
  const sheet = useEditorStore((s) => s.sheet);
  // CV2-12c-2: picking a wall for a new item locks the canvas like the wall-finish pick.
  const wallPick = useEditorStore((s) => s.wallPick || s.placementPick !== null);
  const showRoomMeasurements = useEditorStore((s) => s.measurements.room);
  const structureDrafts = useEditorStore((s) => s.structureDrafts);
  // GENEL-11: a saved door/window being dragged is drawn at its live place, as the structure drafts are.
  const openingMove = useOpeningMove((s) => s.live);
  const activeOpeningId = useEditorStore((s) => s.activeOpeningId);
  const activeStructureId = useEditorStore((s) => s.activeStructureId);
  const selectedShell = useEditorStore((s) => s.selectedShell);
  const inspecting = useEditorStore((s) => s.inspect !== null);
  // S1-02 §3: presentation mode keeps only the scene (plus the selection outline and size label its switches allow).
  const presenting = useEditorStore((s) => s.presenting);
  const { invalidate } = useThree();
  // CV3-05a3 (§8): a run drag moves kitchen modules only; the room shell (walls, floor, ceiling, openings) reads none of
  // that, so it keeps the scene it had when the drag began and re-renders nothing per move.
  const frozenShellScene = useFrozenDuringRunDrag((s) => s.aiPreview ?? s.scene);
  const shellScene = useMemo(() => {
    if (!frozenShellScene || !bakeViewMode) return frozenShellScene;
    return { ...frozenShellScene, lighting: lightingAtTime(frozenShellScene.lighting, bakeViewMode) };
  }, [frozenShellScene, bakeViewMode]);
  useEffect(
    () => invalidate(),
    [
      scene,
      selectedId,
      selectedCapturedId,
      selectedCompositionId,
      validation,
      mode,
      structureDrafts,
      openingMove,
      activeStructureId,
      activeOpeningId,
      selectedShell,
      invalidate,
    ],
  );
  // Task 40: while the structures panel has unsaved edits, draw those instead of the saved ones.
  // LV-8b step 4: with the 3D flag on, the room lists of the draft the plan shows (published on commit / release only).
  const areaEdit3d = areaEdit3dEnabled();
  const draftAreaRoom = useAreaEdit((s) => (areaEdit3d ? s.draftRoom : null));
  const shellRoom = useMemo(() => {
    const withStructures = room && structureDrafts ? { ...room, structures: structureDrafts } : room;
    const withOpening = withStructures && withOpeningMove(withStructures, openingMove);
    return withOpening && draftAreaRoom ? draftAreasOver(withOpening, draftAreaRoom) : withOpening;
  }, [room, structureDrafts, openingMove, draftAreaRoom]);

  // LV-8 ADR-1 §3.4: the walker's eye height follows the designed floor levels (the same room object without a layer).
  const designZones = scene?.designZones;
  const walkRoom = useMemo(() => (room ? effectiveRoom(room, { designZones }) : room), [room, designZones]);
  const captured = useEditorStore(selectEffectiveCapturedObjects);
  const inventory = useMemo(() => room && scene ? renderLights({ room, scene, fixtures: fixtureDimsOf(products) }) : [], [room, scene, products]);
  const lampKelvin = useMemo(() => new Map(inventory.map((light) => [light.id, light.cctK])), [inventory]);
  useEffect(() => {
    if (solo && !scene?.items.some((item) => item.id === solo)) useBakeStore.getState().setSolo(null);
  }, [scene, solo]);
  // Task 59: a marker shows while its issue is fresh, the issues panel is open, or the item is hovered or selected.
  const { blocked, warned } = useVisibleIssueIds();
  useEffect(() => invalidate(), [blocked, warned, invalidate]);
  if (!room || !shellRoom || !scene) return null;
  const editable = !readOnly && !aiLocked && mode !== 'FLOOR_PLAN' && mode !== 'WALKTHROUGH' && !wallPick;
  // INS-00 3.5a: the one canvas gate. Inspect mode is view only: nothing on the canvas is picked, hovered or dragged. The selection
  // outline, the measurements and the item toolbar keep `editable`.
  const canvasInteractive = editable && !inspecting;
  const fixtureOverrides = new Map(
    scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]),
  );

  const effectiveLighting = lightingAtTime(scene.lighting, bakeViewMode);

  return (
    <LightingContext.Provider value={lightingMode}><PreviewDaylight.Provider value={daylight}>
      <color attach="background" args={[sceneBackground(effectiveLighting)]} />
      <CursorController editable={canvasInteractive} mode={mode} />
      <PointerCaptureSafetyNet />
      <SecondFingerCancel />
      <ClickGestureTracker />
      <SurfacePicker />
      <PlacementWallTargets />
      <CaptureView />
      <Lights room={room} scene={scene} inventory={inventory} />
      <BakeLightmapLayer />
      {/* S7-07a: Render's camera (ACES, baked exposure) while a v2 bake is applied in a perspective mode. */}
      <BakedCamera />
      {/* S7-07e: contact shadows (forward GTAO) in the desktop walkthrough, baked or not. */}
      <ScreenAoLayer />
      {mode === 'WALKTHROUGH' ? (
        <WalkthroughRig room={walkRoom!} />
      ) : (
        <CameraRig room={room} mode={mode} />
      )}
      <InspectController />
      <MemoRoomShell room={shellRoom} scene={shellScene ?? scene} stairView={stairView} />
      {/* P3-6i: the home's stairs (read-only, no pointer, no fade); already stale-frame checked. */}
      <HomeStairsLayer view={stairView} />
      <CapturedObjectsMesh objects={captured} editable={canvasInteractive} />
      {/* GENEL-14: the edge handles of the selected door/window (flag default off: draws nothing). */}
      <OpeningResizeHandles room={shellRoom} editable={canvasInteractive} />
      {/* LV-8b step 4: the 3D "Düzenle" handles of the selected zone (flags default off: nothing is mounted). */}
      {areaEdit3d && !presenting && <AreaEditHandles3D />}
      {/* LV-8e-3: the zone adapter of the same 3D handles (needs the zone flag as well). */}
      {areaEdit3d && !presenting && designZonesEditEnabled() && <ZoneHandles3D />}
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
      {!presenting && <KitchenGhost />}
      {!presenting && <KitchenTargetChips />}
      {scene.items.map((item) => {
        // The store's own product object: PlacedItemMesh applies a configured size itself, so its memo holds (CV3-02 §9).
        const product = products[item.productId];
        if (!product) return null;
        return (
          <LightItem.Provider key={item.id} value={item.id}>
          <PlacedItemMesh
            item={item}
            product={product}
            selected={item.id === selectedId}
            groupSelected={groupMembers.has(item.id) && item.id !== selectedId}
            blocked={blocked.has(item.id)}
            warned={warned.has(item.id)}
            editable={editable}
            interactive={canvasInteractive}
            {...fixtureProps(
              product,
              // CV2-16c2: "on" also follows the default-spots switch, so a switched-off default spot does not glow.
              { ...fixtureOverrides.get(item.id), colorTemp: lampKelvin.get(item.id), on: fixtureOn(scene, item) },
            )}
          />
          </LightItem.Provider>
        );
      })}
      {/* Capture proxies only. Placed luminaires show their actual diffusers. */}
      <FixtureHalos room={room} scene={scene} products={products} />
      {/* HUMAN-01: the 165 cm human scale reference (a view preference; never picked, never rendered or baked). */}
      <HumanReference mode={mode} />
    </PreviewDaylight.Provider></LightingContext.Provider>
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
  // GENEL-11: the selected door/window can be dragged.
  const hoveredOpeningMovable = useEditorStore((s) => s.hoveredShell?.kind === 'opening' && sameShell(s.hoveredShell, s.selectedShell));
  const hoveredEdge = useOpeningMove((s) => s.hoveredEdge && (s.hoveredEdge === 'left' || s.hoveredEdge === 'right' ? 'width' : 'height'));
  const hoveredItemHandle = useEditorStore((s) => s.hoveredHandle);
  const hoveredHandle = hoveredEdge ?? hoveredItemHandle;
  const wallPick = useEditorStore((s) => s.wallPick);
  const hoveredWall = useEditorStore((s) => s.hoveredWall);
  const presenting = useEditorStore((s) => s.presenting);
  useEffect(() => {
    mutableGl.current.domElement.style.cursor = wallPick
      ? orbiting ? (mode === 'TOP_DOWN' ? 'grabbing' : ORBIT_CURSOR) : hoveredWall !== null ? 'pointer' : 'auto'
      : cursorFor({
          editable, dragging, orbiting, hoveredItem, hoveredCaptured, hoveredCapturedMovable,
          hoveredShell, hoveredOpeningMovable, hoveredHandle, mode, presenting,
        });
  }, [
    editable, dragging, orbiting, hoveredItem, hoveredCaptured, hoveredCapturedMovable,
    hoveredShell, hoveredOpeningMovable, hoveredHandle, hoveredWall, wallPick, mode, presenting,
  ]);
  return null;
}

/** CV3-05a3 (§8): memoised here (the shell's handler tests call `RoomShell` as a plain function). */
const MemoRoomShell = memo(RoomShell);

export function Viewport() {
  const mode = useEditorStore((s) => s.cameraMode);
  // S1-02 §3: no toolbar over the canvas in presentation mode; the inspect label follows the size label switch.
  const presenting = useEditorStore((s) => s.presenting);
  const inspectLabel = useEditorStore((s) => !s.presenting || s.presentationOptions.sizeLabel);
  // P3-6i: read outside the Canvas (plain React tree); a failed or missing home means no stairs.
  const stairView = useEditorHomeStairs();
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
  // LV-8i: a render pauses the live frame loop through this (false, i.e. R3F's default 'always', unless a render runs).
  const loopPaused = useRenderUi((s) => s.liveLoopPaused);
  // S7-07a §9 items 1 and 9: the `gl` prop mirrors the live tone mapping (R3F re-applies it on every Canvas render, so a
  // constant DISPLAY_GL would put Neutral back under the baked camera), and the baked camera's compile hold stops the loop.
  const liveToneMapping = useLiveCameraStore((s) => s.toneMapping);
  const liveExposure = useLiveCameraStore((s) => s.exposure);
  const cameraHold = useLiveCameraStore((s) => s.hold);
  const glProps = useMemo(
    () => liveCameraGl({ toneMapping: liveToneMapping, exposure: liveExposure }),
    [liveToneMapping, liveExposure],
  );

  const revealCanvas = () => {
    if (reducedMotion) return;
    requestAnimationFrame(() => setCanvasVisible(true));
  };
  return (
    <div className="relative size-full bg-ink-100">
      <Canvas
        frameloop={liveFrameloop(loopPaused, cameraHold)}
        // S1-03a: PCF (r186 dropped PCFSoft) and neutral tone mapping at exposure 1 (`displayRig.ts`); S7-07a: ACES at the
        // baked exposure while `BakedCamera` is active (`useLiveCameraStore`).
        shadows={DISPLAY_SHADOWS}
        gl={glProps}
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
            !s.inspect && // D3: a tap on empty space does not leave inspect (it would deselect, and the reconciler would exit)
            (s.selectedId || s.selectedCapturedId || s.selectedShell) &&
            clickClearsSelection(event, s) &&
            takeClick(event)
          )
            s.select(null);
        }}
      >
        <SceneContents stairView={stairView} />
        <EnvironmentLifecycle />
        {rendererOverlay && <RendererInfoProbe />}
        {import.meta.env.VITE_RENDER === 'true' ? <RenderBridge /> : <RenderBridge />}
      </Canvas>
      {!presenting && <SelectedItemToolbar />}
      {inspectLabel && <InspectDimensionsLabel />}
      {!presenting && <ShellSelectionToolbar />}
      {!presenting && areaEdit3dEnabled() && <AreaEditToolbar3D />}
    </div>
  );
}
