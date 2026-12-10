import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { BufferAttribute, Color, FrontSide, PlaneGeometry, type Mesh } from 'three';
import { ceilingVisible, resolveExterior } from '@keyif/scene-engine';
import { type RoomOpening, type SceneDocument } from '@keyif/scene-schema';
import { renderExclude } from '../render/renderTags';
import { useOpeningGlass } from './glazedOpenings';
import { opensOnNightSky, windowNightSkyCard, windowNightSkyColors } from './windowNightSkyData';

/**
 * S1-03c: the night sky card of one opening of the room's walls (`windowNightSkyData.ts`), mounted in the opening's local frame inside its
 * wall's group, so it fades and hides with its wall (`applyAlpha` scales `userData.base`). Only at night (MOON) and only for glazed
 * openings; by day nothing is mounted. `MeshBasicMaterial` with a two-stop vertex gradient (no texture, no lighting, not tone mapped),
 * front side only, facing the room: from outside the house it is culled. Hidden while the camera is above the ceiling (dollhouse, top
 * view: the backdrop there stays as it was, spec L4), with the shell's hysteresis. Tagged `sky-card` like the skylight's: the Render
 * view drops it (it has its own sky), presentation mode keeps it (policy `content`). It never takes a pointer.
 */
export function WindowNightSky({
  opening,
  style,
  fitted,
  wallThickness,
  ceilingHeight,
  lighting,
}: {
  opening: Pick<RoomOpening, 'id' | 'type' | 'width' | 'height' | 'sillHeight'>;
  style: string;
  fitted: boolean;
  wallThickness: number;
  ceilingHeight: number;
  lighting: SceneDocument['lighting'];
}) {
  const glassReports = useOpeningGlass();
  const night = resolveExterior(lighting).mode === 'MOON';
  const report = glassReports.get(opening.id);
  const shown =
    night && opensOnNightSky({ type: opening.type, style, fitted, glass: report === undefined ? undefined : report.bounds !== null });
  const card = windowNightSkyCard(opening, wallThickness);
  const geometry = useMemo(() => {
    if (!shown) return null;
    const plane = new PlaneGeometry(card.width, card.height);
    const { top, horizon } = windowNightSkyColors();
    const colours = new Float32Array(plane.getAttribute('position').count * 3);
    const position = plane.getAttribute('position');
    const t = new Color(top);
    const h = new Color(horizon);
    for (let i = 0; i < position.count; i++) {
      const c = position.getY(i) > 0 ? t : h;
      colours.set([c.r, c.g, c.b], i * 3);
    }
    plane.setAttribute('color', new BufferAttribute(colours, 3));
    return plane;
  }, [shown, card.width, card.height]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  const mesh = useRef<Mesh | null>(null);
  const below = useRef(true);
  // The opening's group sits at the opening's centre: the camera height is compared with the ceiling in world space.
  useFrame(({ camera }) => {
    if (!mesh.current) return;
    below.current = ceilingVisible(camera.position.y, ceilingHeight, below.current);
    mesh.current.visible = below.current;
  });
  if (!shown || !geometry) return null;
  return (
    <mesh
      ref={mesh}
      name="window-night-sky"
      {...renderExclude('sky-card')}
      geometry={geometry}
      position={[0, 0, card.z]}
      raycast={() => null}
      renderOrder={-1}
    >
      <meshBasicMaterial vertexColors side={FrontSide} fog={false} toneMapped={false} transparent userData={{ base: 1 }} />
    </mesh>
  );
}
