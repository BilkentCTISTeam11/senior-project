import { type ExteriorMode, INTERIOR_BASE_DAY, interiorBaseIntensity } from '@keyif/scene-engine';
import { type MeshStandardMaterial, type Texture } from 'three';

/**
 * How strongly a metal reflects the room environment by day. The viewer's `scene.environmentIntensity` is 0.3 next to its own lights;
 * the editor keeps that level: under the day base light chrome reads as chrome, and half of it is near black.
 */
export const EDITOR_METAL_ENV_INTENSITY = 0.3;

/**
 * The environment is a fixed bright room, so at night a metal would glow in the dark. Its strength follows the interior base light
 * (`interiorBaseIntensity`), the one level every surface of the room already follows.
 */
export function editorMetalEnvIntensity(mode: ExteriorMode): number {
  return (EDITOR_METAL_ENV_INTENSITY * interiorBaseIntensity(mode)) / INTERIOR_BASE_DAY;
}

/** The editor has no environment map, so unmapped metals otherwise render near-black. */
export function editorMetalness(material: Pick<MeshStandardMaterial, 'metalness' | 'metalnessMap'>): number {
  return !material.metalnessMap && material.metalness > 0.5 ? 0 : material.metalness;
}

/** A metal: strongly metallic, or with a metalness map (its texels decide where). */
export function isEditorMetal(material: Pick<MeshStandardMaterial, 'metalness' | 'metalnessMap'>): boolean {
  return !!material.metalnessMap || material.metalness > 0.5;
}

/**
 * Prepares an instance's own (cloned) material for the editor. A metal gets the environment on its own `envMap`; without one it falls
 * back to `editorMetalness`. Every other material is left alone: in particular it never gets an `envMap`.
 */
export function applyEditorMaterial(material: MeshStandardMaterial, environment: Texture | null): void {
  if (!isEditorMetal(material)) return;
  // LV-8i: the render hand-over restores the catalogue values (no environment lighting there); stored once, before the first mutation.
  const data = material.userData as Record<string, unknown>;
  data.renderOriginal ??= { metalness: material.metalness, envMapIntensity: material.envMapIntensity };
  if (environment) {
    material.envMap = environment;
    material.envMapIntensity = EDITOR_METAL_ENV_INTENSITY;
  } else material.metalness = editorMetalness(material);
}

/** Sets the day or night reflection strength on materials that carry the environment. A uniform only: nothing is recompiled. */
export function setEditorMetalEnvIntensity(materials: readonly Pick<MeshStandardMaterial, 'envMapIntensity'>[], mode: ExteriorMode): void {
  const intensity = editorMetalEnvIntensity(mode);
  for (const material of materials) material.envMapIntensity = intensity;
}
