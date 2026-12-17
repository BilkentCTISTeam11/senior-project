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
 * The lamp-glow registry (S7-07a §9 item 6, S7-07d). One entry per glowing material (a fixture's Glow / authored / map-glow
 * part, a hidden-LED strip). The intensity on/off decides is the `base`; the material shows
 * `shown ? base · (gainable ? gain : 1) : 0`.
 * - `gain`: ACES at the baked exposure dims a lamp's emissive part while the `toneMapped = false` halos and discs keep their
 *   brightness, so `BakedCamera` scales fixture glow by a gain while it is active (LED strips are not gainable).
 * - `shown`: S7-07d, lighting is shown only in the bake. Before a bake is applied (`useLampGlowShown()` false) a switched-on lamp
 *   looks exactly like the same lamp switched off: intensity 0, colour and map unchanged.
 *
 * INVARIANT: every gated emissive write goes through this registry (`writeLampGlow`, `applyFixtureEmission`), and the base is
 * recorded whatever the gate and the gain are. Every emitter classifier (bake receivers, probe targets, Render clones, the bake
 * scene) reads `fixtureGlowBase` first and only falls back to the live `emissiveIntensity` for a material that is not in here
 * (`bakeReceivers.isEmissiveGlowMesh`): a gated write outside the registry would make a lit lamp a lightmap receiver, because
 * the bake binding syncs BEFORE `setLightmapApplied(true)` opens the gate.
 */
interface LampGlowState {
  base: number;
  gain: number;
  shown: boolean;
  gainable: boolean;
}
const glowState = new WeakMap<EmissiveMaterial, LampGlowState>();

function showGlow(material: EmissiveMaterial, state: LampGlowState): void {
  material.emissiveIntensity = state.shown ? state.base * (state.gainable ? state.gain : 1) : 0;
}

/**
 * Records one lamp-glow material's ungated base and shows `shown ? base · gain : 0`. An existing gain is kept (a toggle under
 * the baked camera keeps it). `gainable: false` (LED strips) never takes the baked-camera gain.
 */
export function writeLampGlow(material: EmissiveMaterial, base: number, shown: boolean, options: { gainable?: boolean } = {}): void {
  const previous = glowState.get(material);
  const state: LampGlowState = { base, gain: previous?.gain ?? 1, shown, gainable: options.gainable ?? true };
  glowState.set(material, state);
  showGlow(material, state);
}

/**
 * The emissive intensity on/off set on a lamp-glow material (fixture glow or LED strip), without the baked-camera gain and the
 * S7-07d gate; undefined for other materials.
 */
export function fixtureGlowBase(material: unknown): number | undefined {
  return glowState.get(material as EmissiveMaterial)?.base;
}

/** Whether a lamp-glow material is shown now (the S7-07d gate); undefined for other materials. Test and diagnostics aid. */
export function lampGlowShown(material: unknown): boolean | undefined {
  return glowState.get(material as EmissiveMaterial)?.shown;
}

/**
 * Sets the baked-camera gain of one fixture glow material (`emissiveIntensity = shown ? base · gain : 0`). False when it is not
 * one, or when it is not gainable (an LED strip). A gain set while the gate is closed is kept and shows when it opens.
 */
export function setFixtureGlowGain(material: unknown, gain: number): boolean {
  const state = glowState.get(material as EmissiveMaterial);
  if (!state || !state.gainable) return false;
  state.gain = Number.isFinite(gain) && gain > 0 ? gain : 1;
  showGlow(material as EmissiveMaterial, state);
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
 * Applies one fixture state to its clone: the glow base follows `on` (Glow 1/0, authored `authoredIntensity`/0, map glow
 * `strength`/0) and shows only while `shown` (S7-07d: a bake is applied). Shadows are not touched: the clone sets
 * `castShadow = !shadowless` once and a lamp casts like any model, on or off (S7-07d D4; the key shadow map is drawn on
 * demand, and with a bake applied the key light casts none).
 */
export function applyFixtureEmission(parts: readonly FixturePart[], emission: FixtureEmission, shown: boolean): void {
  for (const part of parts) {
    const material = part.material;
    if (!material) continue;
    if (part.isGlow) {
      writeLampGlow(material, emission.on ? 1 : 0, shown);
    } else if (part.authored) {
      writeLampGlow(material, emission.on ? part.authoredIntensity : 0, shown);
    } else if (!part.inert) {
      writeLampGlow(material, emission.on ? emission.strength : 0, shown);
    }
  }
  syncEmissiveTint(parts, emission);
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
