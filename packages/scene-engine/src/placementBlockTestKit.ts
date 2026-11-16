import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanSpace } from './homePlan';
import type { PlacementPose } from './placementDraft';
import type { BlockMember, BlockPose, BlockRoom } from './placementBlock';

/**
 * Shared fixture of the P3-5 block tests: a synthetic two-session home. The old plan (session 1) is two placed rooms O1 and O2 on
 * level L0; the new session (session 2) is three rooms N1, N2, N3 whose TRUE home poses are known; their session-frame poses are
 * those home poses seen through the inverse of `TRUE_BLOCK`. N3 is rotated by a quarter turn. N1's door `nd` faces O1's door `od`
 * exactly 0.11 m across the wall (inner faces 0.11 m apart, centres on the same normal).
 */
export const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
export const door = (id: string, wallIndex: number, offset: number, width = 0.9) =>
  ({ id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' }) as BlockRoom['openings'][number];
export const wallStructure = (id: string, x: number, z: number, width: number, rotationY: number) =>
  ({ id, kind: 'WALL', shape: 'RECT', x, z, width, depth: 0.1, rotationY }) as BlockRoom['structures'][number];
export const structureDoor = (id: string, structureId: string, offset: number, width = 0.9) =>
  ({ id, structureId, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' }) as BlockRoom['structureOpenings'][number];
export const room = (over: Partial<BlockRoom> = {}): BlockRoom => ({ floorPolygon: rect(4, 3), openings: [], structures: [], structureOpenings: [], ...over });

export const LEVELS = [
  { id: 'L0', sortOrder: 0, elevation: 0 },
  { id: 'L1', sortOrder: 1, elevation: 2.8 },
];

export const homeSpace = (id: string, pose: PlacementPose, r: BlockRoom, over: Partial<HomePlanSpace> = {}): HomePlanSpace => ({
  id, levelId: 'L0', kind: 'ROOM', roomType: null, ...pose, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ...r },
  ...over,
});

/** O1: 5 x 4 at the origin, door `od` on its right wall (edge 1, (5,0) to (5,4)), centre (5, 1.95). O2: 5 x 4 below it. */
export const oldSpaces = (): HomePlanSpace[] => [
  homeSpace('o1', { x: 0, z: 0, rotationY: 0 }, room({ floorPolygon: rect(5, 4), openings: [door('od', 1, 1.5)] })),
  homeSpace('o2', { x: 0, z: 4.11, rotationY: 0 }, room({ floorPolygon: rect(5, 4) })),
];

/** The home placement of the new session's rooms when they are placed correctly (single-session truth). */
export const TRUE_HOME: Record<'n1' | 'n2' | 'n3', PlacementPose> = {
  n1: { x: 5.11, z: -0.05, rotationY: 0 },
  n2: { x: 9.22, z: 0, rotationY: 0 },
  n3: { x: 5.11, z: 6.5, rotationY: Math.PI / 2 },
};
export const NEW_ROOMS: Record<'n1' | 'n2' | 'n3', BlockRoom> = {
  // wall 3 runs (0,3) to (0,0): offset 0.55 + 0.45 = 1.0 from the start -> centre at local z = 2, home z = 1.95 = O1's door centre.
  n1: room({ floorPolygon: rect(4, 3), openings: [door('nd', 3, 0.55)] }),
  n2: room({ floorPolygon: rect(3, 3), openings: [door('nd2', 3, 0.5)] }),
  n3: room({ floorPolygon: rect(3, 3) }),
};
/** The session frame's origin as the home frame sees it: dx, dz, yaw (an arbitrary, non-trivial transform). */
export const TRUE_BLOCK: BlockPose = { dx: -3.2, dz: 7.4, yaw: 0.7 };

/** The inverse of the block transform: the session pose that the block turns into `home`. */
export function toSession(home: PlacementPose, block: BlockPose): PlacementPose {
  const [x, z] = rotateY([home.x - block.dx, home.z - block.dz], -block.yaw);
  return { x, z, rotationY: home.rotationY - block.yaw };
}

export function sessionMembers(block: BlockPose = TRUE_BLOCK, level = { id: 'L0', elevation: 0 }): BlockMember[] {
  return (['n1', 'n2', 'n3'] as const).map((id) => ({ id, levelId: level.id, elevation: 0, pose: toSession(TRUE_HOME[id], block), room: NEW_ROOMS[id] }));
}

/** Seeded generator (numerical recipes LCG), so random poses are reproducible. */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
export const angleDiff = (a: number, b: number): number => {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
};
