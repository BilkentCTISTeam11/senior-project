import { Canvas, useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { MathUtils } from 'three';
import { LIGHTING_PRESETS } from '../materials';
import { useEditorStore } from '../editor.store';
import { CameraRig } from './CameraRig';
import { RoomMeasurements } from './MeasurementOverlay';
import { PlacedItemMesh, SelectedItemToolbar } from './PlacedItemMesh';
import { RoomShell } from './RoomShell';
import { WalkthroughRig } from './WalkthroughRig';

function SceneContents() {
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  const validation = useEditorStore((s) => s.validation);
  const mode = useEditorStore((s) => s.cameraMode);
  const elevationWall = useEditorStore((s) => s.elevationWall);
  const showMeasurements = useEditorStore((s) => s.showMeasurements);
  const { invalidate } = useThree();
  useEffect(() => invalidate(), [scene, selectedId, validation, mode, invalidate]);

  if (!room || !scene) return null;
  const preset =
    LIGHTING_PRESETS.find((p) => p.key === scene.lighting.preset) ?? LIGHTING_PRESETS[0]!;
  const fixture = scene.lighting.fixtureItemId
    ? scene.items.find((i) => i.id === scene.lighting.fixtureItemId)
    : null;
  const blocked = new Set(
    validation?.issues.filter((i) => i.severity === 'BLOCK').flatMap((i) => i.itemIds) ?? [],
  );
  const warned = new Set(
    validation?.issues.filter((i) => i.severity === 'WARNING').flatMap((i) => i.itemIds) ?? [],
  );
  const editable = mode !== 'FLOOR_PLAN' && mode !== 'WALKTHROUGH';

  return (
    <>
      <color attach="background" args={[preset.background]} />
      <ambientLight intensity={preset.ambient} />
      {/* Sky/ground fill so walls that face away from the sun still read their colour and texture. */}
      <hemisphereLight args={[preset.sunColor, '#b8a892', preset.ambient * 0.9]} />
      <directionalLight
        position={[6, 9, 4]}
        intensity={preset.sun}
        color={preset.sunColor}
        castShadow
        shadow-mapSize={[1024, 1024]}
      />
      {fixture && (
        <pointLight
          position={[fixture.position.x, fixture.position.y + 0.1, fixture.position.z]}
          intensity={preset.fixtureIntensity}
          color={preset.fixtureColor}
          distance={8}
          decay={2}
          castShadow
        />
      )}
      {mode === 'WALKTHROUGH' ? (
        <WalkthroughRig room={room} />
      ) : (
        <CameraRig room={room} mode={mode} />
      )}
      <RoomShell room={room} scene={scene} />
      {showMeasurements && mode !== 'WALKTHROUGH' && <RoomMeasurements room={room} />}
      {scene.items.map((item) => {
        const product = products[item.productId];
        if (!product) return null;
        // Elevation shows only wall/ceiling items (FR-DSN-25) — floor items are filtered out entirely.
        if (mode === 'ELEVATION' && (item.anchor === 'FLOOR' || item.anchor === 'SURFACE'))
          return null;
        if (mode === 'ELEVATION' && item.anchor === 'WALL' && item.wallIndex !== elevationWall)
          return null;
        return (
          <PlacedItemMesh
            key={item.id}
            item={item}
            product={product}
            selected={item.id === selectedId}
            blocked={blocked.has(item.id)}
            warned={warned.has(item.id)}
            editable={editable}
          />
        );
      })}
    </>
  );
}

export function Viewport() {
  const mode = useEditorStore((s) => s.cameraMode);
  const ortho = mode === 'TOP_DOWN' || mode === 'ELEVATION';
  return (
    <div className="relative size-full">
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
        className="touch-none"
        // Pointer-lock click target for the walkthrough (see WALK_LOCK_SELECTOR).
        data-walk-lock=""
        onCreated={({ camera }) => {
          if (ortho) camera.up.set(0, 0, -1);
          camera.rotation.order = 'YXZ';
          camera.rotation.x = -MathUtils.degToRad(30);
        }}
      >
        <SceneContents />
      </Canvas>
      <SelectedItemToolbar />
    </div>
  );
}
