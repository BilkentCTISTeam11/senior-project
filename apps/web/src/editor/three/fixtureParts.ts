import type { Material, MeshStandardMaterial } from 'three';
import { nameWords } from './glassMaterial';

/** Classify material slots on the source GLB, while metalness, names and emissive maps are still available. */
export type LuminairePart = 'housing' | 'shade' | 'emitter';

const HARDWARE = new Set(['arm', 'arms', 'canopy', 'cable', 'chain', 'wire', 'mount', 'rod', 'pole', 'stand',
  'base', 'support', 'frame', 'holder', 'socket', 'housing', 'body', 'screw', 'metal', 'steel', 'brass', 'bronze',
  'chrome', 'iron', 'aluminium', 'aluminum', 'wood', 'duy', 'kol', 'gövde', 'metallic', 'crystal']);
const EMITTERS = new Set(['bulb', 'bulbs', 'glow', 'glowing', 'emitter', 'emissive', 'emission', 'diffuser',
  'opal', 'opaline', 'glass', 'globe', 'lens', 'ampul', 'cam', 'difüzör']);
const SHADES = new Set(['shade', 'lampshade', 'fabric', 'abajur']);

export function luminairePart(meshName: string, source: unknown, singleChandelier = false): LuminairePart {
  const m = source as Partial<MeshStandardMaterial> | null | undefined;
  const role = m?.userData?.luminairePart;
  if (role === 'housing' || role === 'shade' || role === 'emitter') return role;
  const words = nameWords(meshName + ' ' + (m?.name ?? ''));
  // Never promote a dark arm to a diffuser because the whole product is named Lamp or is temporarily matte.
  const original = m?.userData?.renderOriginal as { metalness?: number } | undefined;
  if ((original?.metalness ?? m?.metalness ?? 0) >= 0.5 || words.some((w) => HARDWARE.has(w))) return 'housing';
  if (words.some((w) => EMITTERS.has(w)) || /^(fixture-)?disc$/i.test(meshName)) return 'emitter';
  if (words.some((w) => SHADES.has(w))) return 'shade';
  // A single textured mesh called "Lamp" is often the entire product, including its arms.
  if (!m?.map && (/^lamp([._-]?\d+)?$/i.test(m?.name ?? '') || /^lamp([._-]?\d+)?$/i.test(meshName))) return 'emitter';
  // A shared emission mask only identifies luminous pixels. It does not prove that a single
  // unlabelled chandelier mesh is all glass, even when the metalness factor is low.
  if (singleChandelier && m?.map && m.emissiveMap) return 'housing';
  if (m?.emissiveMap || (m?.emissive && m.emissive.getHex() !== 0 && (m.emissiveIntensity ?? 0) > 0)) return 'emitter';
  return 'housing';
}

/** A mixed atlas can follow the switch without ever making its hardware shadowless. */
export function hasHousingMask(material: Material): boolean {
  return material.userData.luminairePart === 'housing' && !!(material as MeshStandardMaterial).emissiveMap;
}

/** Only the per-instance copy carries a tag. Never write to the GLTF loader cache. */
export function recordLuminairePart(material: Material, role: LuminairePart, splitAtlas = false): void {
  // The atlas mask located the bulbs. Reapplying its fixed amber colour to the opal glass would
  // hide the selected Kelvin value, while the original housing would still glow when switched off.
  const clone = material as MeshStandardMaterial;
  if (splitAtlas && clone.isMeshStandardMaterial) {
    clone.emissiveMap = null;
    clone.emissive.setRGB(0, 0, 0);
    // Some exporters mark the entire primitive BLEND even for the opaque frame and opal
    // shells. Without depth writes, the hidden filament paints over the nearer white glass.
    // Keep texture alpha for the translucent edge and discard fully transparent texels.
    if (clone.transparent && clone.opacity === 1) {
      clone.depthWrite = true;
      clone.alphaTest = Math.max(clone.alphaTest, 1 / 255);
    }
  }
  material.userData = { ...material.userData, luminairePart: role };
}
