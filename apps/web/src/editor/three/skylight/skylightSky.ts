import type { CeilingExposure } from '@keyif/scene-engine';

/** The card's height above the ceiling plane (spec §4.4.1). */
export const SKY_CARD_HEIGHT = 3;
/** Metres the card extends past the room bounds on every side: rays through a 3 m opening reach far at a grazing angle. */
export const SKY_CARD_MARGIN = 25;

/**
 * Whether the throwaway sky card is drawn (spec §4.4.1): the room has a skylight, its exposure is not COVERED (a room with a room above sees no sky), and
 * the camera is below the ceiling plane. In TOP_3D / dollhouse the ceiling fades and the camera is above it, so a card at ceiling + 3 m would sit in
 * front of the camera: `cameraBelowCeiling` is the shell's own hysteresis-aware `ceilingVisible` result.
 */
export function skyCardVisible(input: { openings: number; exposure: CeilingExposure | null; cameraBelowCeiling: boolean; cameraNearRoom: boolean }): boolean {
  return input.openings > 0 && input.exposure !== 'COVERED' && input.cameraBelowCeiling && input.cameraNearRoom;
}

/** How far (m) outside the room's plan bounds the camera may be and still see the card: a low orbit camera outside the house would see a floating disc. */
export const SKY_CARD_CAMERA_MARGIN = 1;
export function cameraNearRoom(cam: { x: number; z: number }, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, margin = SKY_CARD_CAMERA_MARGIN): boolean {
  return cam.x >= bounds.minX - margin && cam.x <= bounds.maxX + margin && cam.z >= bounds.minZ - margin && cam.z <= bounds.maxZ + margin;
}

/** Colours of the radial gradient: zenith at the centre, the scene background at the rim (so the card's edge melts into it). MOON darkens it. */
export function skyGradient(moon: boolean, background: string): { zenith: string; mid: string; rim: string } {
  return moon ? { zenith: '#050b1c', mid: '#0d1a38', rim: background } : { zenith: '#4f9ae6', mid: '#9ccaf3', rim: background };
}
