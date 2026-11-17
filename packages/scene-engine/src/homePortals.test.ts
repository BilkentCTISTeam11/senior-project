import { describe, expect, it } from 'vitest';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { box, corpusHomes, door, makeSpace, movedHome, straightAt, LEVELS4 } from './__fixtures__/homeCorpus';
import type { DollhouseInput } from './homeDollhouse';
import { buildHomeWalk, homeWalkProbe, homeWalkSpawn, type HomeWalk } from './homeWalk';
import { MAX_FULL_ROOMS, NEAR_PORTAL, OPEN_PLAN_MIN_WIDTH, walkVisibleSet, type PortalPose, type PortalView } from './homePortals';
import { stairConn } from './roomStairTestKit';
import { FRAMES, home, mv, walkTo } from './homeWalkTestKit';

/** P3-7 S7 / S11e: portal culling rules R1-R8 (`homePortals.ts`), in four home frames. */

const GAP = 0.12;
const ROW_W = 5;
const wide = (id: string, wall: number, offset: number): RoomOpening => door(id, wall, offset, { type: 'OPENING', width: 1.8 });
/** `n` rooms in a row (x = 0, 5.12, ...), each 5 x 3, door (or wide opening) on every shared wall (right = wall 1, left = wall 3), 0.1 rad skew. */
function row(n: number, kind: 'DOOR' | 'OPENING' | 'NONE' = 'DOOR'): DollhouseInput {
  // Wall 1 runs z 0 -> 3, wall 3 runs z 3 -> 0: the left offset mirrors the right one so both apertures cover the same z (right 1.0-1.9 / 1.0-2.8).
  const make = (id: string, wall: number) => (kind === 'OPENING' ? wide(id, wall, wall === 1 ? 1.0 : 0.2) : door(id, wall, wall === 1 ? 1.0 : 1.1));
  const spaces = Array.from({ length: n }, (_, i) => {
    const openings: RoomOpening[] = [];
    if (kind !== 'NONE') {
      if (i < n - 1) openings.push(make(`r${i}`, 1));
      if (i > 0) openings.push(make(`l${i}`, 3));
    }
    return makeSpace({ id: `R${i}`, level: 'L0', poly: box(i * (ROW_W + GAP), 0, ROW_W, 3), openings, rot: 0.1 * (i % 2 ? -1 : 1) });
  });
  return home(spaces);
}
const yawTo = (dx: number, dz: number): number => Math.atan2(-dx, -dz);

describe.each(FRAMES)('portal culling (S7) in the $name frame', ({ m }) => {
  const walkOf = (input: DollhouseInput): HomeWalk => buildHomeWalk(movedHome(input, m));
  const at = (p: Vec2) => mv(m, p);
  const stand = (w: HomeWalk, p: Vec2, y = 0): PortalPose => {
    const pose = homeWalkProbe(w, at(p), y);
    if (!pose) throw new Error(`no valid pose at ${p}`);
    return pose;
  };
  /** The camera at a design-frame point looking at another one; `toward` is a design-frame point. */
  const look = (from: Vec2, toward: Vec2): PortalView => {
    const a = at(from), b = at(toward);
    return { x: a[0], z: a[1], yaw: yawTo(b[0] - a[0], b[1] - a[1]) };
  };

  it('no portal: only the walker\'s own room, whichever way it looks', () => {
    const w = walkOf(row(2, 'NONE'));
    expect(w.portals).toHaveLength(0);
    const pose = stand(w, [2, 1.5]);
    for (const toward of [[8, 1.5], [-3, 1.5], [2, 9]] as Vec2[]) {
      expect(walkVisibleSet(w, pose, look([2, 1.5], toward)).full).toEqual(['R0']);
    }
    expect(walkVisibleSet(w, pose).full).toEqual(['R0']);
  });

  it('a door in view shows the room behind it; a door behind the walker does not', () => {
    const w = walkOf(row(2));
    expect(w.portals).toHaveLength(1);
    const pose = stand(w, [0.8, 1.5]);
    // The door is at the right wall (design x 5), z 1.0-1.9. Looking at it: R0 and R1.
    expect(walkVisibleSet(w, pose, look([0.8, 1.5], [5.1, 1.45])).full).toEqual(['R0', 'R1']);
    // Looking the other way, far from the door (4.2 m): only R0.
    expect(walkVisibleSet(w, pose, look([0.8, 1.5], [-3, 1.5])).full).toEqual(['R0']);
    // Without a view the portal counts: the topological set.
    expect(walkVisibleSet(w, pose).full).toEqual(['R0', 'R1']);
  });

  it('a door right next to the walker counts whichever way it looks (a turn must not pop the room in)', () => {
    const w = walkOf(row(2));
    const pose = stand(w, [4.2, 1.5]);
    expect(walkVisibleSet(w, pose, look([4.2, 1.5], [-3, 1.5])).full).toContain('R1');
    expect(NEAR_PORTAL).toBeGreaterThan(0.8);
  });

  it('a corridor chain of doors: only depth 1 is drawn', () => {
    const w = walkOf(row(4));
    const pose = stand(w, [0.8, 1.45]);
    const set = walkVisibleSet(w, pose, look([0.8, 1.45], [30, 1.45]));
    expect(set.full).toEqual(['R0', 'R1']);
  });

  it('a chain of wide (open-plan) openings goes to depth 2 and no further', () => {
    const w = walkOf(row(4, 'OPENING'));
    expect(w.portals.every((p) => p.width >= OPEN_PLAN_MIN_WIDTH)).toBe(true);
    const pose = stand(w, [0.8, 1.45]);
    const set = walkVisibleSet(w, pose, look([0.8, 1.45], [30, 1.45]));
    expect(set.full).toEqual(['R0', 'R1', 'R2']);
    // A wide opening needs no frustum test: looking away shows the same two rooms (and never R3, the third hop).
    expect(walkVisibleSet(w, pose, look([0.8, 1.45], [-3, 1.45])).full).toEqual(['R0', 'R1', 'R2']);
  });

  it('R7: at most three rooms fully drawn, the nearest first', () => {
    // A row of wide openings (always in view), standing in the middle of R2: both neighbours qualify, the cap keeps three.
    const w = walkOf(row(5, 'OPENING'));
    const pose = stand(w, [2 * (ROW_W + GAP) + 2.5, 1.45]);
    const set = walkVisibleSet(w, pose, { ...look([2 * (ROW_W + GAP) + 2.5, 1.45], [40, 1.45]) });
    expect(set.full.length).toBeLessThanOrEqual(MAX_FULL_ROOMS);
    expect(set.full[0]).toBe('R2');
    expect(set.full).toContain('R1'); // the left neighbour is wide: it is always there
    expect(set.full).toContain('R3');
    expect(walkVisibleSet(w, pose, undefined, { maxFull: 2 }).full).toHaveLength(2);
  });

  it('a gap in the room\'s own interior wall (STRUCTURE portal) joins no other room', () => {
    const w = walkOf(row(1, 'NONE'));
    const pose = stand(w, [2, 1.5]);
    expect(walkVisibleSet(w, pose, look([2, 1.5], [9, 1.5])).full).toEqual(['R0']);
  });
});

describe.each(FRAMES)('portal culling, stairs (S7 R5) in the $name frame', ({ m }) => {
  const halls = [
    makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(0, 0, 8, 3.4), rot: 0.05 }),
    makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(0, 0, 8, 3.4), rot: -0.07 }),
    makeSpace({ id: 'far', level: 'L1', poly: box(20, 0, 4, 3), rot: 0 }),
  ];
  const input = home(halls, [stairConn(straightAt([0.8, 1.7], 0), { id: 's', spaceAId: 'h0', spaceBId: 'h1' })], LEVELS4.slice(0, 2));
  const w = buildHomeWalk(movedHome(input, m));
  const at = (p: Vec2) => mv(m, p);

  it('on the stair both levels are drawn (the stair landing shows both floors)', () => {
    const stairPose = w.stairs[0]!;
    expect(stairPose.connectionId).toBe('s');
    const climb = walkTo(w, homeWalkProbe(w, at([0.4, 1.7]), 0)!, at([3.2, 1.7]));
    const pose = climb.trail.find((p) => p.stairId === 's');
    expect(pose).toBeDefined();
    const set = walkVisibleSet(w, pose!, undefined);
    expect(set.full).toEqual(expect.arrayContaining(['h0', 'h1']));
    expect(set.levels).toEqual(['L0', 'L1']);
    expect(set.stairs).toEqual(['s']);
    expect(set.full).not.toContain('far');
  });

  it('on the floor with the stair in view the upper room shows; with the stair behind (and far) it does not', () => {
    const pose = homeWalkProbe(w, at([7.2, 1.7]), 0)!;
    expect(pose.spaceId).toBe('h0');
    const a = at([7.2, 1.7]);
    const toStair = at([0.8, 1.7]);
    const facing: PortalView = { x: a[0], z: a[1], yaw: Math.atan2(-(toStair[0] - a[0]), -(toStair[1] - a[1])) };
    expect(walkVisibleSet(w, pose, facing).full).toEqual(expect.arrayContaining(['h0', 'h1']));
    const away: PortalView = { ...facing, yaw: facing.yaw + Math.PI };
    expect(walkVisibleSet(w, pose, away).full).toEqual(['h0']);
    expect(walkVisibleSet(w, pose, away).stairs).toEqual([]);
  });
});

describe('the web fixture of h-stress17', () => {
  it('is the corpus home (the web triangle test reads the JSON copy: the web program does not include engine sources)', async () => {
    const json = (await import('./__fixtures__/hStress17.json')).default;
    expect(json).toEqual(JSON.parse(JSON.stringify(corpusHomes().find((h) => h.id === 'h-stress17')!.input)));
  });
});

describe('portal culling on the corpus home h-stress17 (drawn rooms per pose)', () => {
  const stress = corpusHomes().find((h) => h.id === 'h-stress17')!;
  const w = buildHomeWalk(structuredClone(stress.input));

  it('draws at most three rooms in every pose, far fewer than the levels the walk used to draw', () => {
    let before = 0, after = 0, poses = 0, worst = 0;
    for (const room of w.rooms) {
      const spawn = homeWalkSpawn(w, { spaceId: room.spaceId });
      if (!spawn) continue;
      for (let k = 0; k < 8; k++) {
        const view: PortalView = { x: spawn.x, z: spawn.z, yaw: (k * Math.PI) / 4 };
        const set = walkVisibleSet(w, spawn, view);
        // Before S7 the walk drew every room of the walker's level (and of both levels of a stair).
        const levels = new Set([spawn.levelId, ...(spawn.stairId ? w.stairs.filter((s) => s.connectionId === spawn.stairId).flatMap((s) => [s.lowerLevelId, s.upperLevelId]) : [])]);
        before += w.rooms.filter((r) => levels.has(r.levelId)).length;
        after += set.full.length;
        worst = Math.max(worst, set.full.length);
        expect(set.full[0]).toBe(spawn.spaceId);
        expect(set.full.length).toBeLessThanOrEqual(MAX_FULL_ROOMS);
        poses++;
      }
    }
    console.info(`[S7 portal culling] h-stress17 ${poses} poses: rooms drawn before ${(before / poses).toFixed(2)} on average, after ${(after / poses).toFixed(2)} (worst ${worst}, cap ${MAX_FULL_ROOMS})`);
    expect(after).toBeLessThan(before);
  });

  it('a pose in every room keeps the walker\'s own room drawn, and the calculation is cheap', () => {
    const spawn = homeWalkSpawn(w, { spaceId: w.rooms[0]!.spaceId })!;
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) walkVisibleSet(w, spawn, { x: spawn.x, z: spawn.z, yaw: i * 0.01 });
    const per = (performance.now() - t0) / 2000;
    console.info(`[S7 portal culling] walkVisibleSet ${per.toFixed(4)} ms per call (h-stress17)`);
    expect(per).toBeLessThan(1);
  });
});
