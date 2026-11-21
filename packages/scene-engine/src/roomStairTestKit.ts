import { createHash } from 'node:crypto';
import type { Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import type { HomePlanConnection } from './homePlan';

/** Test builders shared by the P3-6i room-stair specs (not exported from the package index). */
export const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

export const LEVELS = [
  { id: 'L0', sortOrder: 0, elevation: 0 },
  { id: 'L1', sortOrder: 1, elevation: 2.8 },
  { id: 'L2', sortOrder: 2, elevation: 5.6 },
];

export function space(
  id: string,
  levelId: string,
  over: Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> } = {},
): DollhouseSpace {
  const { room, ...rest } = over;
  return {
    id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: {
      id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [],
      structures: [], raisedAreas: [], invalid: false, ...room,
    },
    ...rest,
  };
}

export const stairConn = (params: unknown, over: Partial<HomePlanConnection> = {}): HomePlanConnection =>
  ({ id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params, ...over }) as HomePlanConnection;

export const homeOf = (spaces: DollhouseSpace[], connections: HomePlanConnection[] = [], levels = LEVELS): DollhouseInput =>
  ({ levels, spaces, connections }) as DollhouseInput;

/** Straight stair: 14 risers of 0.2 m on a 2.8 m rise, starts at [1, 1.5] in a 4 x 3 room. */
export const STRAIGHT = { version: 1, type: 'STRAIGHT', origin: [1, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as const;
/** U stair with an open well, turned inner balusters and a stairwell guard (the seed's U preset shape, v2). */
export const U_STAIR = {
  version: 2, type: 'U', origin: [0.3, 0.6], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27,
  turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.1,
  landing: { kind: 'LANDING' }, well: { mode: 'OPEN' },
  railings: { inner: { kind: 'BALUSTER', height: 0.9, style: 'TURNED' }, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'TURNED' }, edgeHeight: 1.1 },
} as const;

export const meshHash = (...ms: (MeshData | undefined)[]): string => {
  const h = createHash('sha1');
  for (const m of ms) {
    if (!m) { h.update('none'); continue; }
    h.update(Buffer.from(m.positions.buffer, m.positions.byteOffset, m.positions.byteLength));
    h.update(Buffer.from(m.normals.buffer, m.normals.byteOffset, m.normals.byteLength));
    h.update(Buffer.from(m.indices.buffer, m.indices.byteOffset, m.indices.byteLength));
  }
  return h.digest('hex');
};

export const meshAreaXZ = (m: MeshData): number => {
  let a = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const p = (k: number) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 2]!] as const;
    const [a0, b0, c0] = [p(0), p(1), p(2)];
    a += Math.abs((b0[0] - a0[0]) * (c0[1] - a0[1]) - (b0[1] - a0[1]) * (c0[0] - a0[0])) / 2;
  }
  return a;
};

export const meshBox = (m: MeshData) => {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < m.positions.length; i += 3) {
    x0 = Math.min(x0, m.positions[i]!); x1 = Math.max(x1, m.positions[i]!);
    y0 = Math.min(y0, m.positions[i + 1]!); y1 = Math.max(y1, m.positions[i + 1]!);
    z0 = Math.min(z0, m.positions[i + 2]!); z1 = Math.max(z1, m.positions[i + 2]!);
  }
  return { x0, x1, y0, y1, z0, z1 };
};
