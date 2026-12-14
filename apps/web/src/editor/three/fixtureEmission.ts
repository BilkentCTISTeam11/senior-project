import { Color, type Object3D } from 'three';
import { type FixtureEmission } from '@keyif/scene-engine';

/**
 * CV2-14b: a fixture that is switched on glows with its own base-colour map. Real ABO lamp models carry no emissive part
 * (one mesh, one textured material), so without this the body of a lit lamp is identical to an unlit one.
 * Pure three.js material work, kept out of the component so it can be unit-tested on plain materials.
 */

/** The part of `MeshStandardMaterial` this module drives. */
export interface EmissiveMaterial {
  color: Color;
  map: unknown;
  emissive: Color;
  emissiveMap: unknown;
  emissiveIntensity: number;
}

interface CasterMesh {
  castShadow: boolean;
}

/** One mesh of a fixture clone (or the Glow mesh of a non-fixture model), as recorded when the model is cloned. */
export interface FixturePart {
  mesh: CasterMesh;
  /** Null for a material without emissive support. */
  material: EmissiveMaterial | null;
  /** A mesh literally named "Glow" (generated SPOT / LED_STRIP): keeps its 1/0 convention, no map glow. */
  isGlow: boolean;
  /** The model already emits (map or non-black colour): only its intensity is switched, never its colour or map. */
  authored: boolean;
  authoredIntensity: number;
  /** A non-Glow part of a model that has a Glow mesh: left completely alone (the Glow mesh carries the light). */
  inert: boolean;
  /** Task 57-B: never casts a shadow, on or off (glass, or a model whose shadow comes from elsewhere). */
  shadowless?: boolean;
}

export function isEmissiveMaterial(material: unknown): material is EmissiveMaterial {
  const candidate = material as Partial<EmissiveMaterial> | null | undefined;
  return Boolean(
    candidate &&
      candidate.color instanceof Color &&
      candidate.emissive instanceof Color &&
      typeof candidate.emissiveIntensity === 'number',
  );
}

/** True when any mesh of the model is the generated "Glow" part. */
export function hasGlowMesh(root: Object3D): boolean {
  let found = false;
  root.traverse((object) => {
    if (object.name === 'Glow') found = true;
  });
  return found;
}

/**
 * Called once per cloned material, BEFORE the recess hooks install: assigns `emissiveMap = map` so the on/off toggle
 * never changes the shader program (no `needsUpdate`, no recompile). A material with authored emission is left as is.
 */
export function prepareFixturePart(
  mesh: CasterMesh,
  material: unknown,
  options: { isGlow: boolean; modelHasGlow: boolean },
): FixturePart {
  if (!isEmissiveMaterial(material)) {
    return { mesh, material: null, isGlow: options.isGlow, authored: false, authoredIntensity: 1, inert: true };
  }
  const authored =
    !options.isGlow &&
    (Boolean(material.emissiveMap) ||
      material.emissive.r > 0 ||
      material.emissive.g > 0 ||
      material.emissive.b > 0);
  if (!options.isGlow && !options.modelHasGlow && !authored && material.map) {
    material.emissiveMap = material.map;
  }
  return {
    mesh,
    material,
    isGlow: options.isGlow,
    authored,
    authoredIntensity: material.emissiveIntensity,
    inert: !options.isGlow && options.modelHasGlow,
  };
}

const scratch = new Color();

/** emissive = the material's current (tinted) colour x the light colour, so a COLOUR variant glows in its own colour. */
export function syncEmissiveTint(parts: readonly FixturePart[], emission: Pick<FixtureEmission, 'color'>): void {
  scratch.set(emission.color);
  for (const part of parts) {
    if (!part.material || part.inert || part.isGlow || part.authored) continue;
    part.material.emissive.copy(part.material.color).multiply(scratch);
  }
}

/**
 * S7-07a §9 item 6: a lit fixture's glow under the baked camera. ACES at the baked exposure dims a lamp's emissive part
 * while the `toneMapped = false` halos and discs keep their brightness, so `BakedCamera` scales the glow by a gain while it
 * is active. The intensity `applyFixtureEmission` decides is the base; the material shows `base · gain`. Both live here per
 * material, so a gain is never applied twice and a fixture toggle under the baked camera keeps the gain.
 */
const glowState = new WeakMap<EmissiveMaterial, { base: number; gain: number }>();

function writeGlow(material: EmissiveMaterial, base: number): void {
  const state = glowState.get(material);
  const gain = state?.gain ?? 1;
  glowState.set(material, { base, gain });
  material.emissiveIntensity = base * gain;
}

/** The emissive intensity `applyFixtureEmission` set on a fixture glow material, without the baked-camera gain; undefined for other materials. */
export function fixtureGlowBase(material: unknown): number | undefined {
  return glowState.get(material as EmissiveMaterial)?.base;
}

/** Sets the baked-camera gain of one fixture glow material (`emissiveIntensity = base · gain`). False when it is not one. */
export function setFixtureGlowGain(material: unknown, gain: number): boolean {
  const state = glowState.get(material as EmissiveMaterial);
  if (!state) return false;
  const g = Number.isFinite(gain) && gain > 0 ? gain : 1;
  state.gain = g;
  (material as EmissiveMaterial).emissiveIntensity = state.base * g;
  return true;
}

/** Applies `setFixtureGlowGain` to every fixture glow material under `root`; returns how many were set. */
export function applyFixtureGlowGain(root: Object3D, gain: number): number {
  let count = 0;
  root.traverse((object) => {
    const material = (object as { material?: unknown }).material;
    if (!material) return;
    for (const m of Array.isArray(material) ? material : [material]) if (setFixtureGlowGain(m, gain)) count++;
  });
  return count;
}

/**
 * Applies one fixture state to its clone: an `on` fixture casts no shadow (lit, or glow only: measured, 15 lamps with 9 glow-only
 * shadow casters cost +45 % frame time, see CV2-14-validation.md), emission follows `on`. Returns whether any shadow flag changed, so the caller refreshes static lamp
 * shadow maps only then.
 */
export function applyFixtureEmission(
  parts: readonly FixturePart[],
  emission: FixtureEmission,
): { shadowChanged: boolean } {
  let shadowChanged = false;
  for (const part of parts) {
    const casts = !emission.on && !part.shadowless;
    if (part.mesh.castShadow !== casts) {
      part.mesh.castShadow = casts;
      shadowChanged = true;
    }
    const material = part.material;
    if (!material) continue;
    if (part.isGlow) {
      writeGlow(material, emission.on ? 1 : 0);
    } else if (part.authored) {
      writeGlow(material, emission.on ? part.authoredIntensity : 0);
    } else if (!part.inert) {
      writeGlow(material, emission.on ? emission.strength : 0);
    }
  }
  syncEmissiveTint(parts, emission);
  return { shadowChanged };
}

/**
 * The light proxy of a lit flush ceiling fixture, just under its base: a thin disc (CV2-14b), or for a PANEL/LINEAR light its
 * footprint rectangle (CV2-16a).
 */
export type FixtureProxyShape =
  | {
      kind: 'disc';
      radius: number;
      /** Local y of the disc above the item origin (the model's lowest point). */
      offsetY: number;
    }
  | { kind: 'rect'; width: number; depth: number; offsetY: number };

/** CV2-16a: the fixture types whose proxy is their footprint rectangle (a panel's diffuser, a batten's lens). */
const RECT_PROXY_TYPES = new Set(['PANEL', 'LINEAR']);

/**
 * Pose of the light proxy, derived from the item (not from the light position). Only a flush fixture (height <= 0.3 m) gets
 * one; a hung fixture (chandelier, pendant) has none and relies on the emissive glow (CV2-14 review 1: a stand-in sphere
 * covered the model's own bulb).
 */
export function fixtureProxyShape(
  size: { width: number; depth: number; height: number },
  fixtureType?: string,
): FixtureProxyShape | null {
  if (size.height > 0.3) return null;
  if (fixtureType !== undefined && RECT_PROXY_TYPES.has(fixtureType))
    return { kind: 'rect', width: 0.9 * size.width, depth: 0.9 * size.depth, offsetY: -0.004 };
  return { kind: 'disc', radius: 0.4 * Math.min(size.width, size.depth), offsetY: -0.004 };
}
