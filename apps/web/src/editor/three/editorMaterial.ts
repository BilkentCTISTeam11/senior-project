import { type ExteriorMode } from '@keyif/scene-engine';
import { type MeshStandardMaterial, type Texture } from 'three';
import { displayBase } from './displayRig';
import { isBakedProbeBound } from './bakedProbe';

/**
 * How strongly a metal reflects the room environment by day. The viewer's `scene.environmentIntensity` is 0.3 next to its own lights;
 * the editor keeps that level: under the day base light chrome reads as chrome, and half of it is near black.
 */
export const EDITOR_METAL_ENV_INTENSITY = 0.3;

/**
 * The environment is a fixed bright room, so at night a metal would glow in the dark. Its strength follows the display rig's base
 * (S1-03a `displayBase`: 1 by day, 0.5 at night), the one level every surface of the room already follows.
 */
export function editorMetalEnvIntensity(mode: ExteriorMode): number {
  return EDITOR_METAL_ENV_INTENSITY * displayBase(mode);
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
  // S7-07b §8 B1: the baked probe owns a bound material's strength; the binder recomputes this value on restore.
  for (const material of materials) if (!isBakedProbeBound(material)) material.envMapIntensity = intensity;
}

/** How much of its strength a light surface loses to the environment: little by day, a lot at night (the room is not lit then). */
const ALBEDO_ENV_CUT_DAY = 0.2;
const ALBEDO_ENV_CUT_NIGHT = 0.6;

/**
 * CV3-09m: strength of the room environment on one cabinet material. The environment lights the surface diffusely too, so a white
 * front catches the most of it and, with the fixed bright room, glowed at night. The strength follows the base light (squared at night,
 * since the lamps and the moon are far weaker than the fixed environment) and a light colour (high luminance) loses part of it.
 * By day only a mild albedo cut applies, so the 09r-1 look stays close. Pure; `baseStrength` is the finish class's day strength.
 */
export function cabinetEnvStrength(baseStrength: number, luminance: number, mode: ExteriorMode): number {
  // S1-03a: the display rig's base as a share of the day's (1 by day, 0.5 at night).
  const ratio = displayBase(mode);
  const night = mode === 'MOON';
  const lightFactor = ratio * ratio;
  const cut = night ? ALBEDO_ENV_CUT_NIGHT : ALBEDO_ENV_CUT_DAY;
  const lum = Math.min(1, Math.max(0, luminance));
  return baseStrength * lightFactor * (1 - cut * lum);
}

/** A cabinet / storage / fill material's own environment strength for `mode` (`cabinetEnvIntensity` recorded), else undefined. */
export function cabinetEnvIntensityOf(material: { userData: Record<string, unknown> }, mode: ExteriorMode): number | undefined {
  const data = material.userData as { cabinetEnvIntensity?: number; cabinetAlbedo?: number };
  return data.cabinetEnvIntensity !== undefined ? cabinetEnvStrength(data.cabinetEnvIntensity, data.cabinetAlbedo ?? 0.5, mode) : undefined;
}

/**
 * S7-07b §8 B1: what the editor-environment owner of a material would set its `envMapIntensity` to in `mode`: the cabinet
 * strength when the material records one, else the metal strength. The probe binder restores this, not a saved number.
 */
export function editorEnvIntensityOf(material: { userData: Record<string, unknown> }, mode: ExteriorMode): number {
  return cabinetEnvIntensityOf(material, mode) ?? editorMetalEnvIntensity(mode);
}
