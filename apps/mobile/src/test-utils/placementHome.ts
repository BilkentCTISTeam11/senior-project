import type { HomePlanInput } from '@keyif/scene-engine';
import type { HomeDetail } from '../capture/homeCapture.api';

/**
 * P3-3d commit 4 fixture: ground floor with Salon (s-a, 4 x 3 at the origin) and Mutfak (s-b, 3 x 3 at (4.25, 0.08): 25 cm to its right and 8 cm
 * down, so the shared wall is 25 cm and the doors are 8 cm out of line), an unplaced Depo (s-c, 2 x 2); first floor with Yatak (s-u, 4 x 3).
 */
export const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const door = (id: string, wallIndex: number, offset: number) => ({ id, wallIndex, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset, swing: 'NONE' });

export const space = (id: string, levelId: string, name: string, w: number, d: number, extra: Record<string, unknown> = {}, room: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true, captureManaged: true, scanPose: null,
  room: { id: `r-${id}`, name, invalid: false, ceilingHeight: 2.6, floorPolygon: rect(w, d), openings: [], structures: [], structureOpenings: [], ...room },
  ...extra,
});

export function placementHome(overrides: Partial<Record<string, unknown>> = {}, spaces?: unknown[]): HomeDetail {
  return {
    id: 'h1', name: 'Evim', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
    levels: [{ id: 'l1', name: 'Zemin', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Birinci kat', elevation: 3, sortOrder: 1 }],
    spaces: spaces ?? [
      space('s-a', 'l1', 'Salon', 4, 3, {}, { openings: [door('oa', 1, 1.0)] }),
      space('s-b', 'l1', 'Mutfak', 3, 3, { x: 4.25, z: 0.08 }, { openings: [door('ob', 3, 1.1)] }),
      space('s-c', 'l1', 'Depo', 2, 2, { placed: false }),
      space('s-u', 'l2', 'Yatak', 4, 3),
    ],
    connections: [{ id: 'c-ab', kind: 'DOOR', openingAId: 'oa', openingBId: 'ob', params: null, source: 'CAPTURE', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
    ...overrides,
  } as unknown as HomeDetail;
}
export const planInputOf = (home: HomeDetail) => home as unknown as HomePlanInput;
