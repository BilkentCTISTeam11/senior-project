/**
 * CV3-10-2 (spec §4.2) — the one hidden-LED look of the scene: storage `interior.led` strips (09r-6), wall panel strips and recess strips all use
 * `LED_LOOK` through `createLedMaterial`, and the "Gizli LED" switch (`lighting.builtInLedOn`, absent = on) darkens all of them the same way
 * (`setLedOn`). Wall strips add a fake light wash (`createLedWashMaterial`): additive quads on the surfaces around the strip with a procedural
 * gradient (storage carcasses get theirs in the shader, `ledGlow.ts`), no real-time light; its opacity follows the ambient level (`ledWashOpacity`). The Render view drops the wash (`userData.ledWash`) and lets a capped
 * emitter on the strip's diffuser face light the room instead (`buildRenderScene`).
 */
import {
  AdditiveBlending,
  DataTexture,
  DoubleSide,
  LinearFilter,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';
import type { ExteriorMode } from '@keyif/scene-engine';
import type { LightingPreset } from '@keyif/scene-schema';
import { writeLampGlow } from './fixtureEmission';

/** The LED strip look: a warm white diffuser that glows (09r-6, unchanged: storage strips look exactly as before). */
export const LED_LOOK = { color: '#fff6e6', emissive: '#ffe0b0', intensity: 2.2, roughness: 0.35 } as const;

/** The LED strip material (owned by its mesh owner; dispose with it). `name` keeps the storage material's name by default. */
export function createLedMaterial(name = 'storage-led'): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: LED_LOOK.color, emissive: LED_LOOK.emissive, emissiveIntensity: LED_LOOK.intensity, roughness: LED_LOOK.roughness, metalness: 0 });
  material.name = name;
  return material;
}

/**
 * The "Gizli LED" switch on one strip material: off = no glow (a plain diffuser), on = `LED_LOOK.intensity`. A uniform only, no recompile.
 * S7-07d: the glow shows only while a bake is applied (`shown`, `useLampGlowShown`); the switch's intensity is recorded in the lamp-glow
 * registry whatever the gate (`fixtureGlowBase`), so the bake and Render still see an on strip as an emitter. Never gainable.
 */
export function setLedOn(material: MeshStandardMaterial, on: boolean, shown: boolean): void {
  writeLampGlow(material, on ? LED_LOOK.intensity : 0, shown, { gainable: false });
}

/**
 * CV3-11 §4.6: the glow of a strip material follows the geometry's vertex colour, so a back-lit niche back (dimmed) shares the strips' draw call.
 * The geometry must carry a `color` attribute.
 */
export function tintLedByVertex(material: MeshStandardMaterial): void {
  material.vertexColors = true;
  material.onBeforeCompile = (shader) => {
    // The colour never tints the surface itself: switched off, a dimmed panel stays as white as a strip.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', '')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n\ttotalEmissiveRadiance *= vColor.rgb;\n#endif');
  };
}

/** `lighting.builtInLedOn`: absent = on. */
export const builtInLedOn = (lighting: { builtInLedOn?: boolean } | undefined): boolean => lighting?.builtInLedOn !== false;

/** Wash opacity by ambient level (spec §4.2): bright day 0.25, evening / dim / night 0.6. */
export const LED_WASH_OPACITY = { day: 0.25, night: 0.6 } as const;

/** The wash opacity for the room's light preset and exterior mode (absent mode = SUN). Pure. */
export function ledWashOpacity(preset: LightingPreset | undefined, mode: ExteriorMode | undefined): number {
  if (mode === 'MOON' || preset === 'WARM_EVENING' || preset === 'DIM') return LED_WASH_OPACITY.night;
  return LED_WASH_OPACITY.day;
}

/** How far the wash reaches from the strip, metres (owner feedback: a softer, wider spread than the first 25 cm). */
export const LED_WASH_REACH = 0.4;
/** Texels of the wash gradient across the strip (v) and along it (u). */
export const LED_WASH_TEXELS = 64;
export const LED_WASH_TEXELS_U = 32;
/** The wash colour (3000 K warm, the LED emissive). */
export const LED_WASH_COLOUR = LED_LOOK.emissive;

let washGradient: DataTexture | null = null;

/**
 * The shared 32 × 64 wash gradient (procedural, cached for the session, never disposed by a material). v: bright at 0 (the strip), falling off
 * smoothly to black at 1. u: full in the middle, fading to black at 0 and 1, so a wash has no hard side edge. Additive: black adds nothing.
 * A DataTexture: no canvas needed, same on phone.
 */
export function ledWashGradient(): DataTexture {
  if (washGradient) return washGradient;
  const data = new Uint8Array(LED_WASH_TEXELS_U * LED_WASH_TEXELS * 4);
  for (let j = 0; j < LED_WASH_TEXELS; j++) {
    const t = j / (LED_WASH_TEXELS - 1);
    const across = (1 - t) * (1 - t) * (1 - t * 0.3);
    for (let i = 0; i < LED_WASH_TEXELS_U; i++) {
      const u = i / (LED_WASH_TEXELS_U - 1);
      const e = Math.min(1, 2.15 * Math.min(u, 1 - u));
      const value = Math.round(255 * across * e * e * (3 - 2 * e));
      data.set([value, value, value, 255], (j * LED_WASH_TEXELS_U + i) * 4);
    }
  }
  const texture = new DataTexture(data, LED_WASH_TEXELS_U, LED_WASH_TEXELS, RGBAFormat, UnsignedByteType);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  washGradient = texture;
  return texture;
}

/**
 * The wash material of one zone (owned by it): additive, no depth write, double-sided, the gradient as map. `userData.base` carries the opacity so
 * the wall fade (`applyAlpha`) scales it instead of overwriting it; `userData.ledWash` tells the Render view to drop the quad.
 */
export function createLedWashMaterial(opacity: number): MeshBasicMaterial {
  const material = new MeshBasicMaterial({
    color: LED_WASH_COLOUR,
    map: ledWashGradient(),
    transparent: true,
    opacity,
    blending: AdditiveBlending,
    depthWrite: false,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    toneMapped: false,
    fog: false,
  });
  material.name = 'wall-led-wash';
  material.userData = { base: opacity, ledWash: true };
  return material;
}

/**
 * S7-07c (architect D13): the wash stands for the strip's light on the wall and is not tone mapped, so it ignores the baked camera's
 * exposure. While the baked camera shows `scale = min(1, share)` of the day level (`bakedOverlayScale`), the wash colour is
 * `LED_WASH_COLOUR · scale` (the opacity stays the fades' own, `userData.base`). A scale that is not a finite number in [0, 1]
 * counts as 1. Known, separate: the wash is drawn on top of a lightmap that already holds the strip's light (double count).
 */
export function setLedWashScale(material: MeshBasicMaterial, scale: number): void {
  const s = Number.isFinite(scale) && scale >= 0 ? Math.min(1, scale) : 1;
  material.color.set(LED_WASH_COLOUR).multiplyScalar(s);
}
