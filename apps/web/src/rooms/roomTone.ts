/** Shared by the 2D home plan (Tailwind classes) and the 3D dollhouse (hex colours): one tone per room kind. */
export type RoomTone = 'outdoor' | 'corridor' | 'other' | 'wet' | 'living';

export function roomTone(room: { kind: string; roomType: string | null }): RoomTone {
  if (room.kind === 'OUTDOOR' || room.roomType === 'OUTDOOR') return 'outdoor';
  if (room.kind === 'CORRIDOR' || room.kind === 'STAIR_HALL' || room.roomType === 'HALLWAY') return 'corridor';
  if (room.kind === 'OTHER') return 'other';
  if (['BATHROOM', 'WC', 'LAUNDRY', 'KITCHEN'].includes(room.roomType ?? '')) return 'wet';
  return 'living';
}

/** Plan fills (Tailwind, from styles.css tokens). */
export const TONE_FILL: Record<RoomTone, string> = {
  outdoor: 'fill-emerald-100/50',
  corridor: 'fill-ink-100',
  other: 'fill-ink-50',
  wet: 'fill-copper-100',
  living: 'fill-emerald-100',
};

/** The same tokens as hex for three.js materials (styles.css: emerald-100, ink-100, ink-50, copper-100). */
export const TONE_HEX: Record<RoomTone, string> = {
  outdoor: '#e9f0e8',
  corridor: '#ece7df',
  other: '#f7f4ef',
  wet: '#f0ddc8',
  living: '#e2ebe1',
};
