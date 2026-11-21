import { describe, expect, it } from 'vitest';
import { buildHomeWalk, homeWalkSpawn, type DollhouseInput, type HomeWalk, type WalkPose } from '@keyif/scene-engine';
import evim from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { walkTick } from './walkTick';
import { walkArrival } from './walkFacing';

const yawOf = (look: readonly [number, number]) => Math.atan2(-look[0], -look[1]);
/** Holds W for `seconds` along the arrival's facing (the e2e does this with the real keys). */
function holdW(walk: HomeWalk, start: WalkPose, look: readonly [number, number], seconds: number) {
  let pose = start;
  let velocity: [number, number] = [0, 0];
  const levels: (string | null)[] = [pose.levelId];
  for (let i = 0; i < seconds * 30; i++) {
    const r = walkTick(walk, pose, yawOf(look), { forward: 1, strafe: 0, run: false }, velocity, 1 / 30);
    pose = r.pose;
    velocity = r.velocity;
    levels.push(pose.levelId);
  }
  return { pose, levels };
}

// Inline builders (a test kit of the engine package is not in this project's file list): axis-aligned rooms at their own origin, rotation 0.
const LEVELS = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
const box = (x0: number, z0: number, w: number, d: number): [number, number][] => [[x0, z0], [x0 + w, z0], [x0 + w, z0 + d], [x0, z0 + d]];
const door = (id: string, wallIndex: number, offset: number, width = 0.9) => ({ id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' });
const makeSpace = (o: { id: string; level: string; kind?: string; x0: number; z0: number; w: number; d: number; openings?: unknown[] }) => ({
  id: o.id, levelId: o.level, kind: o.kind ?? 'ROOM', roomType: null, x: o.x0, z: o.z0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${o.id}`, name: o.id, floorPolygon: box(0, 0, o.w, o.d), ceilingHeight: 2.6, openings: o.openings ?? [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
});
const home = (spaces: unknown[], connections: unknown[], levels = LEVELS): DollhouseInput => ({ levels, spaces, connections }) as unknown as DollhouseInput;
const stairConn = (params: unknown, over: Record<string, unknown>) => ({ kind: 'STAIR', openingAId: null, openingBId: null, stale: false, params, ...over });
const straightAt = (origin: [number, number], direction = 0) => ({ version: 1, type: 'STRAIGHT', origin, direction, width: 1, riserCount: 14, treadDepth: 0.25 });

// The e2e home: an 8 x 4 m stair hall with a straight stair at (1, 2) going +x, a bedroom above it, a salon beside the hall.
const villa = (): DollhouseInput =>
  home(
    [
      makeSpace({ id: 'hall', level: 'L0', kind: 'STAIR_HALL', x0: 0, z0: 0, w: 8, d: 4 }),
      makeSpace({ id: 'salon', level: 'L0', x0: 8.2, z0: 0, w: 6, d: 4 }),
      makeSpace({ id: 'upper', level: 'L1', x0: 0, z0: 0, w: 8, d: 4 }),
    ],
    [stairConn(straightAt([1, 2], 0), { id: 's', spaceAId: 'hall', spaceBId: 'upper' })],
    LEVELS,
  );

describe('walkArrival', () => {
  it('a room with a stair start: the walker stands before the foot, looking up the flight, and holding W climbs to the upper level', () => {
    const walk = buildHomeWalk(villa());
    const spawn = homeWalkSpawn(walk, { spaceId: 'hall' })!;
    const a = walkArrival(walk, 'hall', spawn);
    expect(a.pose.spaceId).toBe('hall');
    expect(a.pose.stairId).toBeNull();
    const flight = walk.stairs[0]!.pieces[0]!.flight!;
    expect(a.look[0] * flight.dir[0] + a.look[1] * flight.dir[1]).toBeGreaterThan(0.95); // along the flight
    const { pose, levels } = holdW(walk, a.pose, a.look, 12);
    expect(levels).toContain(walk.levels.find((l) => l.elevation > 1)!.id);
    expect(pose.levelId).toBe(walk.levels.find((l) => l.elevation > 1)!.id);
  });

  it('a room without a stair: faces its widest portal (the door to the next room), not a corner', () => {
    const walk = buildHomeWalk(
      home(
        [
          makeSpace({ id: 'a', level: 'L0', x0: 0, z0: 0, w: 4, d: 3, openings: [door('dA', 1, 1.0, 1.2)] }),
          makeSpace({ id: 'b', level: 'L0', x0: 4.2, z0: 0, w: 4, d: 3 }),
        ],
        [{ id: 'c', kind: 'DOOR', spaceAId: 'a', spaceBId: 'b', openingAId: 'dA', openingBId: null, stale: false, params: null }],
        LEVELS.slice(0, 1),
      ),
    );
    const portal = walk.portals.find((p) => p.spaceAId === 'a' || p.spaceBId === 'a');
    expect(portal, 'the door is a portal').toBeDefined();
    const spawn = homeWalkSpawn(walk, { spaceId: 'a' })!;
    const a = walkArrival(walk, 'a', { ...spawn, look: [-1, 0] }); // the engine's look points at the opposite wall
    const to: [number, number] = [portal!.centre[0] - a.pose.x, portal!.centre[1] - a.pose.z];
    expect((a.look[0] * to[0] + a.look[1] * to[1]) / Math.hypot(to[0], to[1])).toBeGreaterThan(0.99);
  });

  it('a room with neither: faces the longest open direction (a long thin room: along its length) and never a corner', () => {
    const walk = buildHomeWalk(home([makeSpace({ id: 'r', level: 'L0', x0: 0, z0: 0, w: 10, d: 2 })], [], LEVELS.slice(0, 1)));
    const spawn = homeWalkSpawn(walk, { spaceId: 'r' })!;
    const a = walkArrival(walk, 'r', { ...spawn, look: [0, 1] }); // the engine's look points at the 1 m wall
    expect(Math.abs(a.look[0])).toBeGreaterThan(0.9);
    expect(Math.hypot(a.look[0], a.look[1])).toBeCloseTo(1, 6);
  });

  it('the Evim stair hall: the arrival is a valid pose in the hall and the facing is a unit vector', () => {
    const walk = buildHomeWalk(evim as unknown as DollhouseInput);
    const hall = walk.stairs[0]!.lowerSpaceId;
    const spawn = homeWalkSpawn(walk, { spaceId: hall })!;
    const a = walkArrival(walk, hall, spawn);
    expect(a.pose.spaceId).toBe(hall);
    expect(Math.hypot(a.look[0], a.look[1])).toBeCloseTo(1, 6);
  });

  it('is deterministic and never throws when the room is unknown', () => {
    const walk = buildHomeWalk(villa());
    const spawn = homeWalkSpawn(walk, { spaceId: 'salon' })!;
    expect(walkArrival(walk, 'nope', spawn)).toEqual({ pose: expect.objectContaining({ x: spawn.x, z: spawn.z }), look: spawn.look });
    expect(walkArrival(walk, 'salon', spawn)).toEqual(walkArrival(walk, 'salon', spawn));
  });
});
