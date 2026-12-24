import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { CanvasTexture, Color, DoubleSide, SRGBColorSpace, type Mesh } from 'three';
import { ceilingVisible, resolveExterior, roomBounds, sceneBackground, type CeilingExposure } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { cameraNearRoom, SKY_CARD_HEIGHT, SKY_CARD_MARGIN, skyCardVisible, skyGradient } from './skylightSky';
import { renderExclude } from '../../render/renderTags';
import { useBakedOverlayScale } from '../liveCamera';
import { textureContext } from '../textureCanvas';

/**
 * LV-8g-2 THROWAWAY (spec §4.4.1; LV-8i replaces it): a procedural gradient card above the skylights so the opening shows a sky instead of the flat scene
 * background. ISOLATED in this one component: delete it and the shell, the cut, the glass and the fill light are unchanged.
 *
 * `MeshBasicMaterial` (no lighting, no fog, no tone mapping), a canvas radial gradient (no download). Drawn only while the room has a skylight, its
 * exposure is not COVERED and the camera is below the ceiling plane (the shell's `ceilingVisible`, with its hysteresis): above the ceiling (TOP_3D,
 * dollhouse) the card at ceiling + 3 m would sit in front of the camera, so the mesh is hidden. MOON darkens it. It never takes a pointer.
 * S7-07c (D13): it ignores the exposure (`toneMapped={false}`), so under the baked camera its colour is multiplied by the store's
 * `overlayScale` (min(1, night share); 1 elsewhere), through the declarative `color` prop (an imperative change would be reset by it).
 */
export function SkylightSkyCard({
  openings,
  exposure,
  room,
  lighting,
}: {
  openings: number;
  exposure: CeilingExposure | null;
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>;
  lighting: SceneDocument['lighting'];
}) {
  const ceilingHeight = room.ceilingHeight;
  const bounds = roomBounds(room);
  const centre: [number, number] = [bounds.cx, bounds.cz];
  const halfExtent = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) / 2;
  const moon = resolveExterior(lighting).mode === 'MOON';
  const background = sceneBackground(lighting);
  const mesh = useRef<Mesh | null>(null);
  const below = useRef(true);
  const texture = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = textureContext(canvas);
    if (!ctx) return null; // no canvas (a test DOM): the material keeps a flat zenith colour
    const g = skyGradient(moon, background);
    const grad = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, g.zenith);
    grad.addColorStop(0.45, g.mid);
    grad.addColorStop(1, g.rim);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace; // the canvas holds sRGB colours: without this the gradient washes out and its disc edge shows
    return tex;
  }, [moon, background]);
  useEffect(() => () => texture?.dispose(), [texture]);
  const overlayScale = useBakedOverlayScale();
  const flat = texture ? null : skyGradient(moon, background).mid;
  const color = useMemo(() => {
    const s = Number.isFinite(overlayScale) && overlayScale >= 0 ? Math.min(1, overlayScale) : 1;
    return new Color(flat ?? '#ffffff').multiplyScalar(s);
  }, [flat, overlayScale]);
  useFrame(({ camera }) => {
    if (!mesh.current) return;
    below.current = ceilingVisible(camera.position.y, ceilingHeight, below.current);
    mesh.current.visible = skyCardVisible({ openings, exposure, cameraBelowCeiling: below.current, cameraNearRoom: cameraNearRoom(camera.position, bounds) });
  });
  if (openings === 0) return null;
  const size = 2 * (halfExtent + SKY_CARD_MARGIN);
  return (
    <mesh ref={mesh} name="skylight-sky-card" {...renderExclude('sky-card')} position={[centre[0], ceilingHeight + SKY_CARD_HEIGHT, centre[1]]} rotation={[Math.PI / 2, 0, 0]} raycast={() => null} renderOrder={-1}>
      <planeGeometry args={[size, size]} />
      <meshBasicMaterial map={texture} color={color} side={DoubleSide} fog={false} toneMapped={false} depthWrite={false} />
    </mesh>
  );
}
