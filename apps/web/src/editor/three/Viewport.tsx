import { Canvas, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MathUtils } from 'three';
import { SCENE_BACKGROUND } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { CameraRig } from './CameraRig';
import { RoomMeasurements } from './MeasurementOverlay';
import { PlacedItemMesh, SelectedItemToolbar } from './PlacedItemMesh';
import { CapturedObjectsMesh } from './CapturedObjectsMesh';
import { RoomShell } from './RoomShell';
import { WalkthroughRig } from './WalkthroughRig';
import { Lights } from './Lights';
import { SunHandle } from './SunHandle';

function SceneContents() {
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  const validation = useEditorStore((s) => s.validation);
  const mode = useEditorStore((s) => s.cameraMode);
  const sheet = useEditorStore((s) => s.sheet);
  const showRoomMeasurements = useEditorStore((s) => s.measurements.room);
  const { invalidate } = useThree();
  useEffect(() => invalidate(), [scene, selectedId, validation, mode, invalidate]);

  if (!room || !scene) return null;
  const blocked = new Set(
    validation?.issues.filter((i) => i.severity === 'BLOCK').flatMap((i) => i.itemIds) ?? [],
  );
  const warned = new Set(
    validation?.issues.filter((i) => i.severity === 'WARNING').flatMap((i) => i.itemIds) ?? [],
  );
  const editable = mode !== 'FLOOR_PLAN' && mode !== 'WALKTHROUGH';
  const fixtureOverrides = new Map(
    scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]),
  );

  return (
    <>
      <color attach="background" args={[SCENE_BACKGROUND]} />
      <Lights room={room} scene={scene} products={products} />
      {mode === 'WALKTHROUGH' ? (
        <WalkthroughRig room={room} />
      ) : (
        <CameraRig room={room} mode={mode} />
      )}
      <RoomShell room={room} scene={scene} />
      <CapturedObjectsMesh objects={room.capturedObjects} />
      {sheet === 'lighting' &&
        (mode === 'ORBIT' || mode === 'DOLLHOUSE' || mode === 'TOP_3D' || mode === 'ELEVATION') && (
          <SunHandle room={room} scene={scene} />
        )}
      {showRoomMeasurements && mode !== 'WALKTHROUGH' && <RoomMeasurements room={room} />}
      {scene.items.map((item) => {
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
            emitsLight={
              product.fixtureType !== 'NONE' && fixtureOverrides.get(item.id)?.on !== false
            }
          />
        );
      })}
    </>
  );
}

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
      >
        <SceneContents />
      </Canvas>
      <SelectedItemToolbar />
    </div>
  );
}
