import { type Mesh, MeshDistanceMaterial, type Object3D } from 'three';
import { placedItemIdOf } from '../render/renderTags';

/**
 * A point approximation inside a broad glowing cup otherwise projects an enormous, razor-sharp
 * copy of its own sockets onto the walls. Omit only the fitting's own housing during that light's
 * cube pass. Other lamps, the sun and the path tracer retain all opaque geometry. Each instance
 * owns this distance material. Never toggle the renderer's shared shadow material or castShadow.
 */
export function chandelierShadow(mesh: Mesh): MeshDistanceMaterial | undefined {
  if (mesh.customDistanceMaterial) return;
  const distance = new MeshDistanceMaterial();
  mesh.customDistanceMaterial = distance;
  const before = mesh.onBeforeShadow;
  mesh.onBeforeShadow = function (...args) {
    before.apply(this, args);
    const [, , , camera, , material] = args;
    if (material !== distance) return;
    const source = camera.userData.previewFixture;
    let own = false;
    if (typeof source === 'string' && source) {
      for (let parent: Object3D | null = this.parent; parent; parent = parent.parent) {
        const id = placedItemIdOf(parent);
        if (id) { own = source === id; break; }
      }
    }
    distance.depthWrite = distance.colorWrite = !own;
  };
  return distance;
}

/**
 * Both device tiers reuse the lamp shadow maps until the scene changes. A model that finishes
 * loading changes what they should contain without touching the scene document, so the models say so
 * here and the lights listen.
 */
const listeners = new Set<() => void>();

export function requestLampShadowRefresh(): void {
  listeners.forEach((listener) => listener());
}

export function onLampShadowRefresh(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
