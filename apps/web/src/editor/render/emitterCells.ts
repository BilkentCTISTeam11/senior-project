import { Vector3 } from 'three';
import type { RenderLight, RenderVec3 } from '@keyif/scene-engine';

export const nativePanel = (light: RenderLight) =>
  light.kind === 'AREA_RECT' && light.profileId === 'panel-lambert' && !light.customIesUrl;

/** Split the long axis into finite sources. All consumers divide the lumens by the returned length. */
export function emitterCells(light: RenderLight, limit = 8): { position: RenderVec3; radius: number }[] {
  const { width, height } = light.size;
  const length = Math.max(width, height);
  const across = Math.min(width, height);
  const axis = width >= height ? new Vector3(...light.axis) :
    new Vector3(...light.direction).cross(new Vector3(...light.axis)).normalize();
  const count = Math.min(limit, Math.max(1, Math.ceil(length / Math.max(0.18, across))));
  const radius = Math.min(length / count, across) * 0.5;
  return Array.from({ length: count }, (_, i) => {
    const centre = new Vector3(...light.position).addScaledVector(axis, length * ((i + 0.5) / count - 0.5));
    return { position: centre.toArray(), radius };
  });
}
