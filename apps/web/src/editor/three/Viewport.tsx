import { Canvas, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import { MathUtils, Vector3 } from 'three';
import { wallsOf } from '@keyif/scene-engine';
import { LIGHTING_PRESETS } from '../materials';
import { useEditorStore } from '../editor.store';
import { CameraRig } from './CameraRig';
import { PlacedItemMesh } from './PlacedItemMesh';
import { RoomShell } from './RoomShell';

/** Walls between the camera and the room centre are hidden so the interior stays visible (orbit/dollhouse). */
function useHiddenWalls(): Set<number> {
  const room = useEditorStore((s) => s.room);
  const mode = useEditorStore((s) => s.cameraMode);
  const elevationWall = useEditorStore((s) => s.elevationWall);
  const { camera } = useThree();
  // Recomputed every frame would be ideal; cheap enough to derive per render of the wrapper via a tiny state.
  return useMemo(() => {
    const hidden = new Set<number>();
    if (!room) return hidden;
    if (mode === 'TOP_DOWN') return hidden; // walls are thin from above; keep them
    if (mode === 'ELEVATION') {
      for (const w of wallsOf(room.floorPolygon)) if (w.index !== elevationWall) hidden.add(w.index);
      return hidden;
    }
    const cam = camera.position;
    for (const w of wallsOf(room.floorPolygon)) {
      const mx = (w.start[0] + w.end[0]) / 2, mz = (w.start[1] + w.end[1]) / 2;
      const toCam = new Vector3(cam.x - mx, 0, cam.z - mz).normalize();
      // Camera on the outside of this wall → hide it.
      if (toCam.x * w.inwardNormal[0] + toCam.z * w.inwardNormal[1] < -0.15) hidden.add(w.index);
    }
    return hidden;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, mode, elevationWall, camera.position.x, camera.position.z]);
}

function SceneContents() {
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  const validation = useEditorStore((s) => s.validation);
  const mode = useEditorStore((s) => s.cameraMode);
  const elevationWall = useEditorStore((s) => s.elevationWall);
  const hidden = useHiddenWalls();
  const { invalidate } = useThree();
  useEffect(() => invalidate(), [scene, selectedId, validation, mode, invalidate]);

  if (!room || !scene) return null;
  const preset = LIGHTING_PRESETS.find((p) => p.key === scene.lighting.preset) ?? LIGHTING_PRESETS[0]!;
  const fixture = scene.lighting.fixtureItemId ? scene.items.find((i) => i.id === scene.lighting.fixtureItemId) : null;
  const blocked = new Set(validation?.issues.filter((i) => i.severity === 'BLOCK').flatMap((i) => i.itemIds) ?? []);
  const warned = new Set(validation?.issues.filter((i) => i.severity === 'WARNING').flatMap((i) => i.itemIds) ?? []);
  const editable = mode !== 'FLOOR_PLAN';

  return (
    <>
      <color attach="background" args={[preset.background]} />
      <ambientLight intensity={preset.ambient} />
      <directionalLight position={[6, 9, 4]} intensity={preset.sun} color={preset.sunColor} castShadow shadow-mapSize={[1024, 1024]} />
      {fixture && <pointLight position={[fixture.position.x, fixture.position.y + 0.1, fixture.position.z]} intensity={preset.fixtureIntensity} color={preset.fixtureColor} distance={8} decay={2} castShadow />}
      <CameraRig room={room} mode={mode} />
      <RoomShell room={room} scene={scene} hideWalls={hidden} />
      {scene.items.map((item) => {
        const product = products[item.productId];
        if (!product) return null;
        // Elevation shows only wall/ceiling items (FR-DSN-25) — floor items are filtered out entirely.
        if (mode === 'ELEVATION' && (item.anchor === 'FLOOR' || item.anchor === 'SURFACE')) return null;
        if (mode === 'ELEVATION' && item.anchor === 'WALL' && item.wallIndex !== elevationWall) return null;
        return <PlacedItemMesh key={item.id} item={item} product={product} selected={item.id === selectedId} blocked={blocked.has(item.id)} warned={warned.has(item.id)} editable={editable} />;
      })}
      <gridHelper args={[40, 40, '#b8afa4', '#d9d2c8']} position={[0, -0.002, 0]} />
    </>
  );
}

export function Viewport() {
  const mode = useEditorStore((s) => s.cameraMode);
  const ortho = mode === 'TOP_DOWN' || mode === 'ELEVATION';
  return (
    <Canvas
      shadows
      dpr={[1, 1.75]}
      orthographic={ortho}
      camera={ortho ? { position: [0, 20, 0], zoom: 1, near: 0.1, far: 100 } : { fov: 50, position: [5, 4, 6], near: 0.05, far: 200 }}
      key={ortho ? 'ortho' : 'persp'}
      className="touch-none"
      onCreated={({ camera }) => {
        if (ortho) camera.up.set(0, 0, -1);
        camera.rotation.order = 'YXZ';
        camera.rotation.x = -MathUtils.degToRad(30);
      }}
    >
      <SceneContents />
    </Canvas>
  );
}
