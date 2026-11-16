import { rotateY } from '@keyif/scene-schema';
import type { HomeDetail } from '../capture/homeCapture.api';
import { rect, space } from './placementHome';

/**
 * P3-5b/5c fixture: the synthetic two-session home of the engine's block tests (packages/scene-engine/src/placementBlockTestKit.ts), as the API
 * sends it. The old plan (session 1) is O1 and O2 on the ground level and O3 on the first floor; the new session (session 2) is N1, N2, N3 whose TRUE
 * home poses are known; their `sessionPose` is that pose seen through the inverse of `TRUE_BLOCK`. N1's door `nd` faces O1's door `od` exactly 0.11 m
 * across the wall, so the door snap of (od, nd) must recover `TRUE_BLOCK`.
 */
export const BLOCK_KEY = '6f1c2a10-1111-4222-8333-444455556666';
export const TRUE_BLOCK = { dx: -3.2, dz: 7.4, yaw: 0.7 };
export const TRUE_HOME = {
  n1: { x: 5.11, z: -0.05, rotationY: 0 },
  n2: { x: 9.22, z: 0, rotationY: 0 },
  n3: { x: 5.11, z: 6.5, rotationY: Math.PI / 2 },
} as const;

type Pose = { x: number; z: number; rotationY: number };
export function toSession(home: Pose, block = TRUE_BLOCK): Pose {
  const [x, z] = rotateY([home.x - block.dx, home.z - block.dz], -block.yaw);
  return { x, z, rotationY: home.rotationY - block.yaw };
}

export const door = (id: string, wallIndex: number, offset: number, width = 0.9, type = 'DOOR') =>
  ({ id, wallIndex, type, width, height: 2.05, sillHeight: 0, offset, swing: 'NONE' });

const unplaced = (id: string, name: string, w: number, d: number, home: Pose, room: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  space(id, 'l1', name, w, d, { placed: false, x: 0, z: 0, rotationY: 0, sessionPose: { key: BLOCK_KEY, ...toSession(home) }, ...extra }, room);

export interface BlockHomeOptions {
  /** The block holds one room whose door is on an interior wall (two door-snap candidates). */
  structureBlock?: boolean;
  connections?: unknown[];
}

export function blockHome(options: BlockHomeOptions = {}): HomeDetail {
  const members = options.structureBlock
    ? [unplaced('n1', 'Yeni salon', 4, 3, TRUE_HOME.n1, {
      structures: [{ id: 'nw', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2.4, depth: 0.1, rotationY: Math.PI / 2 }],
      structureOpenings: [{ id: 'nd', structureId: 'nw', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.75, swing: 'NONE' }],
    })]
    : [
      unplaced('n1', 'Yeni salon', 4, 3, TRUE_HOME.n1, { openings: [door('nd', 3, 0.55), door('nw1', 0, 0.3, 1.2, 'WINDOW')] }),
      unplaced('n2', 'Yeni mutfak', 3, 3, TRUE_HOME.n2, { openings: [door('nd2', 3, 0.5)] }),
      unplaced('n3', 'Yeni oda', 3, 3, TRUE_HOME.n3),
    ];
  return {
    id: 'h1', name: 'Evim', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
    levels: [{ id: 'l1', name: 'Zemin', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Birinci kat', elevation: 3, sortOrder: 1 }],
    spaces: [
      space('o1', 'l1', 'Salon', 5, 4, {}, { openings: [door('od', 1, 1.5)] }),
      space('o2', 'l1', 'Mutfak', 5, 4, { z: 4.11 }, { openings: [door('ow', 1, 1.0, 1.5)] }),
      space('o3', 'l2', 'Yatak', 4, 3, {}, { openings: [door('o3d', 1, 1.0)] }),
      ...members,
    ],
    connections: options.connections ?? [],
  } as unknown as HomeDetail;
}
export { rect };
