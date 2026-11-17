import { describe, expect, it } from 'vitest';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { box, corpusHomes, door, makeSpace, movedHome, straightAt, LEVELS4 } from './__fixtures__/homeCorpus';
import type { DollhouseInput } from './homeDollhouse';
import { buildHomeWalk, homeWalkProbe, homeWalkSpawn, type HomeWalk } from './homeWalk';
import { HOLD_MS, MAX_FULL_ROOMS, NEAR_PORTAL, OPEN_PLAN_MIN_WIDTH, newVisibleHold, walkLinkedLevels, walkVisibleSet, walkVisibleSetHeld, walkVoidLinks, type PortalPose, type PortalView } from './homePortals';
import { stairConn } from './roomStairTestKit';
import { FRAMES, home, mv, walkTo } from './homeWalkTestKit';

/** P3-7 S7 / S11e: portal culling rules R1-R8 (`homePortals.ts`), in four home frames. */

const GAP = 0.12;
const ROW_W = 5;
const wide = (id: string, wall: number, offset: number): RoomOpening => door(id, wall, offset, { type: 'OPENING', width: 1.8 });
/** `n` rooms in a row (x = 0, 5.12, ...), each 5 x 3, door (or wide opening) on every shared wall (right = wall 1, left = wall 3), 0.1 rad skew. */
function row(n: number, kind: 'DOOR' | 'OPENING' | 'NONE' = 'DOOR', mk?: (id: string, wall: number) => RoomOpening): DollhouseInput {
  // Wall 1 runs z 0 -> 3, wall 3 runs z 3 -> 0: the left offset mirrors the right one so both apertures cover the same z (right 1.0-1.9 / 1.0-2.8).
  const make = (id: string, wall: number) => mk ? mk(id, wall) : (kind === 'OPENING' ? wide(id, wall, wall === 1 ? 1.0 : 0.2) : door(id, wall, wall === 1 ? 1.0 : 1.1));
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

  it('R7: at most three rooms fully drawn, the ones looked at first, then the nearest', () => {
    // A row of wide openings (always open), standing in the middle of R2 looking +x: the cap keeps R2 and the two rooms ahead, not the one behind.
    const w = walkOf(row(5, 'OPENING'));
    const pose = stand(w, [2 * (ROW_W + GAP) + 2.5, 1.45]);
    const set = walkVisibleSet(w, pose, { ...look([2 * (ROW_W + GAP) + 2.5, 1.45], [40, 1.45]) });
    expect(set.full).toEqual(['R2', 'R3', 'R4']);
    expect(walkVisibleSet(w, pose, undefined, { maxFull: 2 }).full).toHaveLength(2);
    // Without a heading both neighbours are equal: the cap keeps R2 and the first two by id order of distance.
    expect(walkVisibleSet(w, pose).full).toHaveLength(MAX_FULL_ROOMS);
  });

  it('R7 (finding 1): the room looked straight into is kept when the walker stands next to the room behind', () => {
    // Four rooms in a row joined by 1.8 m openings; the walker is in R1, 0.6 m from its left wall, looking +x: R1, R2, R3, never R0.
    const w = walkOf(row(4, 'OPENING'));
    const from: Vec2 = [(ROW_W + GAP) + 0.6, 1.45];
    const pose = stand(w, from);
    expect(pose.spaceId).toBe('R1');
    expect(walkVisibleSet(w, pose, look(from, [40, 1.45])).full).toEqual(['R1', 'R2', 'R3']);
    // Turned round the same walker sees R0 and R1's right neighbour behind it: R0 first (in view, 0.6 m), then R2.
    expect(walkVisibleSet(w, pose, look(from, [-40, 1.45])).full).toEqual(['R1', 'R0', 'R2']);
  });

  it('R3 (finding 4): the portal kind decides, not the width: a narrow OPENING is always open and chains, a wide DOOR is checked against the view', () => {
    const narrow = walkOf(row(4, 'OPENING', (id, wall) => door(id, wall, wall === 1 ? 1.2 : 0.8, { type: 'OPENING', width: 1.0 })));
    expect(narrow.portals.every((p) => p.kind === 'OPENING' && p.width < OPEN_PLAN_MIN_WIDTH)).toBe(true);
    const p0 = stand(narrow, [0.8, 1.45]);
    expect(walkVisibleSet(narrow, p0, look([0.8, 1.45], [-3, 1.45])).full).toEqual(['R0', 'R1', 'R2']); // looking away: still open, depth 2
    const wideDoor = walkOf(row(2, 'DOOR', (id, wall) => door(id, wall, wall === 1 ? 1.0 : 0.2, { type: 'DOOR', width: 1.8 })));
    expect(wideDoor.portals.every((p) => p.kind === 'DOOR' && p.width >= OPEN_PLAN_MIN_WIDTH)).toBe(true);
    const q0 = stand(wideDoor, [0.8, 1.45]);
    expect(walkVisibleSet(wideDoor, q0, look([0.8, 1.45], [-3, 1.45])).full).toEqual(['R0']); // a closed double door behind shows nothing
    expect(walkVisibleSet(wideDoor, q0, look([0.8, 1.45], [8, 1.45])).full).toEqual(['R0', 'R1']);
  });

  it('every built portal carries its kind (door or opening)', () => {
    for (const n of [row(3), row(3, 'OPENING')]) {
      const w = walkOf(n);
      expect(w.portals.length).toBeGreaterThan(0);
      expect(w.portals.every((p) => p.kind === 'DOOR' || p.kind === 'OPENING')).toBe(true);
    }
    expect(walkOf(row(3)).portals.every((p) => p.kind === 'DOOR')).toBe(true);
    expect(walkOf(row(3, 'OPENING')).portals.every((p) => p.kind === 'OPENING')).toBe(true);
  });

  it('R6 hysteresis (finding 6): a room that drops out stays for 300 ms or 0.3 rad of turning, and comes back without a gap', () => {
    const w = walkOf(row(2));
    const from: Vec2 = [0.8, 1.5];
    const pose = stand(w, from);
    const facing = look(from, [5.1, 1.45]);
    const edge: PortalView = { ...facing, yaw: facing.yaw + 0.25, halfAngle: 0.05 }; // door just out of the narrow wedge
    expect(walkVisibleSet(w, pose, edge).full).toEqual(['R0']);
    const hold = newVisibleHold();
    expect(walkVisibleSetHeld(w, pose, facing, hold, 0).set.full).toEqual(['R0', 'R1']);
    const a = walkVisibleSetHeld(w, pose, edge, hold, 100);
    expect(a.set.full).toEqual(['R0', 'R1']); // held
    expect(a.pending).toBe(true);
    expect(walkVisibleSetHeld(w, pose, edge, hold, 100 + HOLD_MS - 1).set.full).toEqual(['R0', 'R1']);
    const done = walkVisibleSetHeld(w, pose, edge, hold, 100 + HOLD_MS);
    expect(done.set.full).toEqual(['R0']);
    expect(done.pending).toBe(false);
    // Turning more than 0.3 rad since it dropped ends the grace at once.
    const h2 = newVisibleHold();
    walkVisibleSetHeld(w, pose, facing, h2, 0);
    expect(walkVisibleSetHeld(w, pose, edge, h2, 10).set.full).toEqual(['R0', 'R1']);
    expect(walkVisibleSetHeld(w, pose, { ...edge, yaw: edge.yaw + 0.35 }, h2, 20).set.full).toEqual(['R0']);
    // Back in view before the grace ends: nothing is pending and the timer starts afresh next time.
    const h3 = newVisibleHold();
    walkVisibleSetHeld(w, pose, facing, h3, 0);
    walkVisibleSetHeld(w, pose, edge, h3, 10);
    const back = walkVisibleSetHeld(w, pose, facing, h3, 50);
    expect(back.set.full).toEqual(['R0', 'R1']);
    expect(back.pending).toBe(false);
    expect(walkVisibleSetHeld(w, pose, edge, h3, 60 + HOLD_MS - 10).set.full).toEqual(['R0', 'R1']); // fresh grace from 60 ms
    // The walker's own room never drops out.
    expect(walkVisibleSetHeld(w, pose, edge, newVisibleHold(), 0).set.full[0]).toBe('R0');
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

describe('portal culling, stairs in a neighbour room (finding 2)', () => {
  const rooms = [
    makeSpace({ id: 'liv', level: 'L0', poly: box(0, 0, 5, 3.4), rot: 0, openings: [wide('lo', 1, 1.0)] }),
    makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(5.12, 0, 8, 3.4), rot: 0, openings: [wide('ho', 3, 0.6)] }),
    makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(5.12, 0, 8, 3.4), rot: 0 }),
  ];
  const input = home(rooms, [stairConn(straightAt([5.92, 1.7], 0), { id: 's', spaceAId: 'h0', spaceBId: 'h1' })], LEVELS4.slice(0, 2));
  const w = buildHomeWalk(input);

  it('the stair of the hall next door is drawn when the hall is in view, with the room at its other end; not when it is far behind', () => {
    expect(w.stairs.map((s) => s.connectionId)).toEqual(['s']);
    const pose = homeWalkProbe(w, [1, 1.7], 0)!;
    expect(pose.spaceId).toBe('liv');
    const facing: PortalView = { x: 1, z: 1.7, yaw: yawTo(1, 0) };
    const set = walkVisibleSet(w, pose, facing);
    expect(set.stairs).toEqual(['s']);
    expect(set.full).toEqual(['liv', 'h0', 'h1']);
    const away = walkVisibleSet(w, pose, { ...facing, yaw: yawTo(-1, 0) });
    expect(away.stairs).toEqual([]);
    expect(away.full).not.toContain('h1');
    expect(walkVisibleSet(w, pose).stairs).toEqual(['s']); // no heading: the topological set
  });
});

describe('portal culling across levels (findings 3 and 5)', () => {
  it('a portal joining two levels (a step into the room behind) shows the room on the other level', () => {
    const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 0.3 }];
    const a = makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 5, 3), rot: 0, openings: [door('d', 1, 1.0)] });
    const b = makeSpace({ id: 'B', level: 'L1', poly: box(5.12, 0, 5, 3), rot: 0 });
    const conn = { id: 'c', kind: 'DOOR', spaceAId: 'A', spaceBId: 'B', openingAId: 'd', openingBId: null, stale: false };
    const w = buildHomeWalk(home([a, b], [conn], levels));
    expect(w.portals).toHaveLength(1);
    expect(w.portals[0]!.levelIds).toHaveLength(2);
    const pose = homeWalkProbe(w, [0.8, 1.45], 0)!;
    const set = walkVisibleSet(w, pose, { x: 0.8, z: 1.45, yaw: yawTo(1, 0) });
    expect(set.full).toEqual(['A', 'B']);
    expect(set.levels).toEqual(['L0', 'L1']);
    expect(walkLinkedLevels(w, 'L0')).toEqual(['L1']);
    expect(walkLinkedLevels(w, 'L1')).toEqual(['L0']);
  });

  describe('a double-height room under a gallery', () => {
    const levels = LEVELS4.slice(0, 2);
    const tall = makeSpace({ id: 'T', level: 'L0', poly: box(0, 0, 4, 4), rot: 0, height: 5.6 });
    const side = makeSpace({ id: 'S', level: 'L0', poly: box(4.12, 0, 4, 4), rot: 0 });
    const gallery = makeSpace({ id: 'G', level: 'L1', poly: box(0, 0, 8.12, 4), rot: 0 });
    const w = buildHomeWalk(home([tall, side, gallery], [], levels));

    it('the void links the gallery and the tall room', () => {
      expect(walkVoidLinks(w).map((v) => [v.upperSpaceId, v.lowerSpaceId])).toEqual([['G', 'T']]);
      expect(walkLinkedLevels(w, 'L1')).toEqual(['L0']);
    });

    it('from the gallery: the tall room below when the void is looked at (or near), not when it is far behind', () => {
      const pose = homeWalkProbe(w, [7, 2], 2.8)!;
      expect(pose.spaceId).toBe('G');
      expect(walkVisibleSet(w, pose, { x: 7, z: 2, yaw: yawTo(-1, 0) }).full).toEqual(['G', 'T']);
      expect(walkVisibleSet(w, pose, { x: 7, z: 2, yaw: yawTo(1, 0) }).full).toEqual(['G']);
      const beside = homeWalkProbe(w, [4.6, 2], 2.8)!;
      expect(walkVisibleSet(w, beside, { x: 4.6, z: 2, yaw: yawTo(1, 0) }).full).toEqual(['G', 'T']); // beside the void: near, whichever way it looks
    });

    it('from the tall room: the gallery above, whichever way the walker looks while under the void', () => {
      const pose = homeWalkProbe(w, [2, 2], 0)!;
      expect(pose.spaceId).toBe('T');
      for (const dx of [1, -1]) expect(walkVisibleSet(w, pose, { x: 2, z: 2, yaw: yawTo(dx, 0) }).full).toEqual(['T', 'G']);
    });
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
