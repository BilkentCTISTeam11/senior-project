import { designOf, effectiveRoom, type DesignRoom } from '@keyif/scene-engine';
import type { CeilingFrame, DesignZone, RoomDocument } from '@keyif/scene-schema';

/** CV3-11 test room: 5 × 4 m, a door on wall 0, a tall window on wall 1, optionally the cove frame with a lip. */
export const LIP: CeilingFrame = { width: 0.3, elevation: 0.12, profile: [{ run: 0, drop: 0.12 }, { run: 0.2, drop: 0.12 }, { run: 0.1, drop: 0.12, thickness: 0.03 }] };
/** GENEL-28: a step, a 15 cm gap 15 cm above it, a step, and a lip: a place for a line between the steps and one on the lip. */
export const STEPS: CeilingFrame = {
  width: 0.65,
  elevation: 0.2,
  profile: [{ run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0, drop: 0.05 }, { run: 0.15, drop: 0.05 }, { run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0.1, drop: 0.2, thickness: 0.03 }],
};
export const lineRoom = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', type: 'DOOR', wallIndex: 0, offset: 3.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' },
    { id: 'win', type: 'WINDOW', wallIndex: 1, offset: 1, width: 1.5, height: 1.8, sillHeight: 0.9, swing: 'NONE' },
  ] as RoomDocument['openings'],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  ...over,
});

export const ZONES = {
  cove: { id: 'cove', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } },
  between: { id: 'between', kind: 'LIGHT_LINE', type: 'COVE', gap: 1, host: { kind: 'FRAME' } },
  gap: { id: 'gap', kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'w2', from: 0.5, to: 2.5, edge: 'CEILING' } },
  slot: { id: 'slot', kind: 'LIGHT_LINE', type: 'SLOT', host: { kind: 'CEILING', a: [1, 1], b: [3, 1] } },
  washer: { id: 'washer', kind: 'LIGHT_LINE', type: 'WASHER', host: { kind: 'WALL', wallId: 'w3', from: 0.5, to: 2.5, edge: 'CEILING' } },
} as const;

/** The effective room with `zones`, and its design. */
export function lit(zones: readonly unknown[], room: RoomDocument = lineRoom()) {
  const effective = effectiveRoom(room, { designZones: zones as DesignZone[] }) as DesignRoom;
  return { room: effective, design: designOf(effective) };
}
