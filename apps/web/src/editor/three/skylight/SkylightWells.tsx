import { useFrame } from '@react-three/fiber';
import { useRef, type MutableRefObject } from 'react';
import type { BufferGeometry, Material, Mesh } from 'three';
import { DoubleSide } from 'three';
import { GLASS } from '../OpeningMesh';
import { renderKeep } from '../../render/renderTags';

/** The window glass material's look (OpeningMesh's pane: `#d4e6f5`, 35% opaque, roughness 0.12, metalness 0.1), reused for the skylight pane. */
const GLASS_OPACITY = 0.35;

/**
 * LV-8g-2: the skylight's shaft (opaque, ceiling finish) and glass pane. Both fade with the ceiling (`alpha`, the shell's ceiling visibility), so a camera
 * above the ceiling (TOP_3D, dollhouse) sees neither. They take no pointer (a click goes to the ceiling) and cast no shadow of their own: the shell's
 * `ShadowCaster` list holds the well geometry (an opaque shaft shades the sun patch) and the glass is clear.
 */
export function SkylightWells({
  wellGeo,
  glassGeo,
  alpha,
  ceilingColor,
}: {
  wellGeo: BufferGeometry | null;
  glassGeo: BufferGeometry | null;
  alpha: MutableRefObject<number>;
  ceilingColor: string;
}) {
  const well = useRef<Mesh | null>(null);
  const glass = useRef<Mesh | null>(null);
  useFrame(() => {
    for (const [mesh, base] of [[well.current, 1], [glass.current, GLASS_OPACITY]] as const) {
      if (!mesh) continue;
      const m = mesh.material as Material & { opacity: number };
      mesh.visible = alpha.current > 0.02;
      // only the glass (and a fading ceiling) is blended; a fully visible opaque shaft stays in the opaque pass
      m.transparent = base < 1 || alpha.current < 0.999;
      m.opacity = base * alpha.current;
      m.depthWrite = base === 1 && alpha.current > 0.5;
    }
  });
  return (
    <>
      {wellGeo && (
        <mesh ref={well} name="shell-skylight-well" geometry={wellGeo} receiveShadow raycast={() => null} {...renderKeep()}>
          <meshStandardMaterial color={ceilingColor} roughness={0.9} side={DoubleSide} userData={{ renderRest: { opacity: 1 } }} />
        </mesh>
      )}
      {glassGeo && (
        <mesh ref={glass} name="shell-skylight-glass" geometry={glassGeo} raycast={() => null} {...renderKeep()}>
          <meshStandardMaterial color={GLASS} roughness={0.12} metalness={0.1} side={DoubleSide} transparent opacity={GLASS_OPACITY} userData={{ renderRest: { opacity: GLASS_OPACITY } }} />
        </mesh>
      )}
    </>
  );
}
