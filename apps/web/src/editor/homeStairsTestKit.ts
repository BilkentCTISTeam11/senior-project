import type { Vec2 } from '@keyif/scene-schema';
import type { HomeDetail, HomeSpaceView } from '../rooms/homes.api';

/** P3-6i test builders: a two-level home with one straight stair between spaces `a` (L0) and `b` (L1). Not shipped. */
export const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

/** 14 risers of 0.2 m on a 2.8 m rise, from [1, 1.5] in the 4 x 3 lower room, heading +x. */
export const STRAIGHT = { version: 1, type: 'STRAIGHT', origin: [1, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as const;

export function homeSpace(id: string, levelId: string, over: Partial<Omit<HomeSpaceView, 'room'>> & { polygon?: Vec2[]; ceilingHeight?: number } = {}): HomeSpaceView {
  const { polygon, ceilingHeight, ...rest } = over;
  return {
    id, kind: 'ROOM', levelId, roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, ceilingHeight: ceilingHeight ?? 2.6, floorPolygon: polygon ?? rect(4, 3), invalid: false, openings: [], structureOpenings: [], structures: [] },
    ...rest,
  };
}

export function testHome(over: { params?: unknown; lower?: Vec2[]; upper?: Vec2[]; updatedAt?: string } = {}): HomeDetail {
  return {
    id: 'h1', name: 'Home', customName: null, createdAt: '2026-11-10T00:00:00.000Z', updatedAt: over.updatedAt ?? '2026-11-10T00:00:00.000Z',
    levels: [
      { id: 'L0', name: 'Zemin', elevation: 0, sortOrder: 0 },
      { id: 'L1', name: '1. kat', elevation: 2.8, sortOrder: 1 },
    ],
    spaces: [
      homeSpace('a', 'L0', { kind: 'STAIR_HALL', ...(over.lower ? { polygon: over.lower } : {}) }),
      homeSpace('b', 'L1', { kind: 'STAIR_HALL', polygon: over.upper ?? rect(3, 3) }),
    ],
    connections: [
      { id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, params: (over.params ?? STRAIGHT) as Record<string, unknown>, source: 'USER', stale: false },
    ],
  };
}
