import { useEffect, useMemo } from 'react';
import { DoubleSide, MeshStandardMaterial } from 'three';
import type { RoomStairView } from '@keyif/scene-engine';
import { toGeometry } from './meshData';
import { StairLights } from './StairLights';

const noRaycast = () => null;
const STAIR_COLOR = '#d8d2c8';

/**
 * P3-6i: the home's stairs in the single-room editor, read-only. `view` must already pass the stale-frame rule
 * (`useEditorHomeStairs`). One group carries `view.frame` (home-frame geometry into the room frame); the meshes use one
 * neutral material, take no pointer (`raycast` disabled), cast no shadow, and carry no `userData`, so selection, the wall
 * fade (`shellFade`) and the camera bounds never see them (only `StairLights`' wall spots hide with their wall). Geometries and the material are disposed on change and unmount.
 */
export function HomeStairsLayer({ view }: { view: RoomStairView }) {
  const stairs = view.stairs;
  const parts = useMemo(
    () =>
      stairs.flatMap((s) => [
        { key: `${s.connectionId}:${s.role}:stair`, geometry: toGeometry(s.mesh) },
        ...(s.meshUpper ? [{ key: `${s.connectionId}:${s.role}:guard`, geometry: toGeometry(s.meshUpper) }] : []),
      ]),
    [stairs],
  );
  useEffect(() => () => parts.forEach((p) => p.geometry.dispose()), [parts]);
  const material = useMemo(() => new MeshStandardMaterial({ color: STAIR_COLOR, roughness: 0.85, side: DoubleSide }), []);
  useEffect(() => () => material.dispose(), [material]);
  if (parts.length === 0) return null;
  return (
    <group name="home-stairs" position={view.frame.position} rotation={[0, view.frame.rotationY, 0]}>
      {parts.map((p) => (
        <mesh key={p.key} geometry={p.geometry} material={material} castShadow={false} receiveShadow raycast={noRaycast} />
      ))}
      <StairLights view={view} />
    </group>
  );
}
