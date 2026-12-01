/**
 * CV3-09r-6 — the open-state interior light of a storage item, with no real-time light per item:
 *  - interior lift: while a module is open its carcass material (shell, shelves, dividers) gets a soft emissive term of its own
 *    colour (or grain map), stronger for dark finishes, so an open dark wardrobe is not a black hole. Emissive ignores the baked
 *    cavity occlusion, so the lift brightens exactly the shaded inside. The Render view drops it (`interiorLift`): its tracer
 *    lights the cavity itself.
 *  - LED strips (option `interior.led`): the `LED_STRIP` parts draw in one warm emissive material (one draw per module), and the
 *    lift is raised by `INTERIOR_LIFT.led` while the option is on.
 */
import { MeshStandardMaterial } from 'three';

/** Emissive intensity of the lift: `min` for a white carcass, `max` for a black one; `led` is added with the LED option on. */
export const INTERIOR_LIFT = { min: 0.05, max: 0.22, led: 0.12 } as const;

/** The LED strip look: a warm white diffuser that glows. */
export const LED_LOOK = { color: '#fff6e6', emissive: '#ffe0b0', intensity: 2.2, roughness: 0.35 } as const;

/** The lift for a carcass of this luminance (0..1). */
export function interiorLiftIntensity(luminance: number, led: boolean): number {
  const lum = Math.min(1, Math.max(0, luminance));
  return INTERIOR_LIFT.min + (INTERIOR_LIFT.max - INTERIOR_LIFT.min) * (1 - lum) + (led ? INTERIOR_LIFT.led : 0);
}

/** Turns a (fresh, unshared) carcass material into the open-state one: emissive of its own colour, tagged for the Render view. */
export function applyInteriorLift(material: MeshStandardMaterial, luminance: number, led: boolean): MeshStandardMaterial {
  if (material.map) {
    material.emissive.set('#ffffff');
    material.emissiveMap = material.map;
  } else material.emissive.copy(material.color);
  material.emissiveIntensity = interiorLiftIntensity(luminance, led);
  (material.userData as Record<string, unknown>).interiorLift = true;
  return material;
}

/** The LED strip material (owned by the item; dispose with it). */
export function createLedMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: LED_LOOK.color, emissive: LED_LOOK.emissive, emissiveIntensity: LED_LOOK.intensity, roughness: LED_LOOK.roughness, metalness: 0 });
  material.name = 'storage-led';
  return material;
}
