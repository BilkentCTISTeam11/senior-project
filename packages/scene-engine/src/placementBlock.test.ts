import { describe, expect, it } from 'vitest';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection, HomePlanInput } from './homePlan';
import { nestedPairs, type NestedPair } from './nestedPairs';
import {
  applyPlacementDraft,
  createPlacementHistory,
  placementCommit,
  placementStairRewrites,
  placementToHome,
  placementUndo,
  rotateAbout,
  type PlacementPose,
} from './placementDraft';
import {
  BLOCK_IDENTITY,
  blockCentre,
  blockCrossings,
  blockDraft,
  blockMemberPose,
  blockOverlapPairs,
  blockPoseFromMember,
  blockStartPose,
  rotateBlockAbout,
  sessionBlocks,
  translateBlock,
  type BlockPose,
  type BlockSpaceLike,
} from './placementBlock';
import { sharedWalls, type SharedWalls } from './sharedWalls';
import {
  angleDiff, homeSpace, lcg, LEVELS, NEW_ROOMS, oldSpaces, rect, room, sessionMembers, TRUE_BLOCK, TRUE_HOME, toSession,
} from './placementBlockTestKit';

const deg = (d: number) => (d * Math.PI) / 180;
const IDS = ['n1', 'n2', 'n3'] as const;
const dist = (a: PlacementPose, b: PlacementPose) => Math.hypot(a.x - b.x, a.z - b.z);

/** Random block poses, reproducible. */
function randomBlocks(n: number, seed: number): BlockPose[] {
  const r = lcg(seed);
  return Array.from({ length: n }, () => ({ dx: (r() - 0.5) * 40, dz: (r() - 0.5) * 40, yaw: (r() - 0.5) * 2 * Math.PI }));
}
const randomPose = (r: () => number): PlacementPose => ({ x: (r() - 0.5) * 20, z: (r() - 0.5) * 20, rotationY: (r() - 0.5) * 2 * Math.PI });

describe('synthetic two-session home: sessionBlocks', () => {
  const live = (id: string, key: string | null, placed = false): BlockSpaceLike => ({
    id, levelId: 'L0', elevation: 0, placed, room: room(),
    sessionPose: key === null ? null : { key, x: 1, z: 2, rotationY: 0.3 },
  });

  it('groups the unplaced spaces of one session key, ignores placed rows and rows without a pose, sorts by key and id', () => {
    const blocks = sessionBlocks([
      live('z-old', null, true),
      live('b2', 'S2'), live('a2', 'S2'),
      live('c9', 'S9'),
      live('stale', 'S2', true), // placed by hand: left the block even if the key is still there
      live('manual', null, false), // unplaced capture room without a session pose: no block
    ]);
    expect(blocks.map((b) => b.key)).toEqual(['S2', 'S9']);
    expect(blocks[0]!.members.map((m) => m.id)).toEqual(['a2', 'b2']);
    expect(blocks[1]!.members.map((m) => m.id)).toEqual(['c9']); // one space is a valid block
    expect(blocks[0]!.members[0]!.pose).toEqual({ x: 1, z: 2, rotationY: 0.3 });
  });

  it('is independent of the input order', () => {
    const rows = [live('c', 'S2'), live('a', 'S2'), live('b', 'S1')];
    expect(sessionBlocks(rows)).toEqual(sessionBlocks([...rows].reverse()));
  });

  it('skips a non-finite session pose', () => {
    const bad: BlockSpaceLike = { ...live('x', 'S2'), sessionPose: { key: 'S2', x: Number.NaN, z: 0, rotationY: 0 } };
    expect(sessionBlocks([bad])).toEqual([]);
  });
});

describe('block transform', () => {
  it('identity leaves every pose unchanged', () => {
    const members = sessionMembers();
    const draft = blockDraft(members, BLOCK_IDENTITY);
    for (const m of members) expect(draft[m.id]).toEqual(m.pose);
  });

  it('the true block pose turns the session poses into the single-session home poses (1e-9)', () => {
    const draft = blockDraft(sessionMembers(), TRUE_BLOCK);
    for (const id of IDS) {
      expect(draft[id]!.x).toBeCloseTo(TRUE_HOME[id].x, 9);
      expect(draft[id]!.z).toBeCloseTo(TRUE_HOME[id].z, 9);
      expect(Math.abs(angleDiff(draft[id]!.rotationY, TRUE_HOME[id].rotationY))).toBeLessThan(1e-9);
    }
  });

  it('round trip: the block pose recovered from any one member equals the one applied (1e-9)', () => {
    const r = lcg(7);
    for (const block of randomBlocks(40, 11)) {
      const session = randomPose(r);
      const home = blockMemberPose(session, block);
      const back = blockPoseFromMember(session, home);
      expect(back.dx).toBeCloseTo(block.dx, 9);
      expect(back.dz).toBeCloseTo(block.dz, 9);
      expect(Math.abs(angleDiff(back.yaw, block.yaw))).toBeLessThan(1e-9);
    }
  });

  it('the inverse keeps the yaw in (-pi, pi]', () => {
    const back = blockPoseFromMember({ x: 1, z: 1, rotationY: 0 }, { x: 0, z: 0, rotationY: 7 });
    expect(back.yaw).toBeGreaterThan(-Math.PI);
    expect(back.yaw).toBeLessThanOrEqual(Math.PI);
    expect(Math.abs(angleDiff(back.yaw, 7))).toBeLessThan(1e-12);
  });

  it('agrees with applyResumeGroup on random poses', () => {
    // Re-stated from apps/mobile/src/capture/homePlacement.ts `applyResumeGroup` (dy and levelElevation left out: planar block):
    //   const [x, z] = rotateY([placement.x, placement.z], group.yaw);
    //   return { ...placement, x: round(x + group.dx), z: round(z + group.dz), rotationY: placement.rotationY + group.yaw };
    //   with round = (v) => Math.round(v * 1000) / 1000.
    const round = (v: number) => Math.round(v * 1000) / 1000;
    const applyResumeGroup = (p: PlacementPose, g: BlockPose): PlacementPose => {
      const [x, z] = rotateY([p.x, p.z], g.yaw);
      return { x: round(x + g.dx), z: round(z + g.dz), rotationY: p.rotationY + g.yaw };
    };
    const r = lcg(99);
    for (const block of randomBlocks(200, 5)) {
      const p = randomPose(r);
      const theirs = applyResumeGroup(p, block);
      const ours = blockMemberPose(p, block);
      expect(Math.abs(ours.x - theirs.x)).toBeLessThanOrEqual(5e-4 + 1e-12); // theirs is rounded to 1 mm
      expect(Math.abs(ours.z - theirs.z)).toBeLessThanOrEqual(5e-4 + 1e-12);
      expect(ours.rotationY).toBe(theirs.rotationY); // the same sum, not normalised
      // and unrounded they are the same formula to machine precision
      const [ux, uz] = rotateY([p.x, p.z], block.yaw);
      expect(ours.x).toBeCloseTo(ux + block.dx, 12);
      expect(ours.z).toBeCloseTo(uz + block.dz, 12);
    }
  });

  it('keeps the members mutually aligned under any block pose: distances and relative yaw (1e-9)', () => {
    const members = sessionMembers();
    for (const block of randomBlocks(60, 21)) {
      const draft = blockDraft(members, block);
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const a = members[i]!, b = members[j]!;
          expect(Math.abs(dist(draft[a.id]!, draft[b.id]!) - dist(a.pose, b.pose))).toBeLessThan(1e-9);
          const before = angleDiff(b.pose.rotationY, a.pose.rotationY);
          const after = angleDiff(draft[b.id]!.rotationY, draft[a.id]!.rotationY);
          expect(Math.abs(angleDiff(after, before))).toBeLessThan(1e-9);
        }
      }
      // a polygon vertex of one member relative to another's origin is preserved too (the whole shape moves rigidly)
      const a = members[0]!, c = members[2]!;
      const rel = (pa: PlacementPose, pc: PlacementPose): Vec2 => {
        const v = placementToHome(pc, [3, 3]);
        return rotateY([v[0] - pa.x, v[1] - pa.z], -pa.rotationY);
      };
      const r0 = rel(a.pose, c.pose), r1 = rel(draft[a.id]!, draft[c.id]!);
      expect(Math.abs(r0[0] - r1[0])).toBeLessThan(1e-9);
      expect(Math.abs(r0[1] - r1[1])).toBeLessThan(1e-9);
    }
  });

  it('rotateBlockAbout is the same as turning every member about the pivot (rotateAbout), and composes', () => {
    const members = sessionMembers();
    const pivot: Vec2 = [3.3, -1.7];
    for (const block of randomBlocks(30, 3)) {
      for (const delta of [deg(90), deg(-37.5), deg(1), 2.9]) {
        const turned = blockDraft(members, rotateBlockAbout(block, pivot, delta));
        const before = blockDraft(members, block);
        for (const m of members) {
          const expected = rotateAbout(before[m.id]!, pivot, delta);
          expect(turned[m.id]!.x).toBeCloseTo(expected.x, 9);
          expect(turned[m.id]!.z).toBeCloseTo(expected.z, 9);
          expect(Math.abs(angleDiff(turned[m.id]!.rotationY, expected.rotationY))).toBeLessThan(1e-9);
        }
      }
    }
    // two quarter turns about one pivot = a half turn
    const q = rotateBlockAbout(rotateBlockAbout(TRUE_BLOCK, pivot, Math.PI / 2), pivot, Math.PI / 2);
    const h = rotateBlockAbout(TRUE_BLOCK, pivot, Math.PI);
    expect(q.dx).toBeCloseTo(h.dx, 9);
    expect(q.dz).toBeCloseTo(h.dz, 9);
    expect(Math.abs(angleDiff(q.yaw, h.yaw))).toBeLessThan(1e-9);
  });

  it('translateBlock moves every member by the same home-frame step and leaves the yaw', () => {
    const members = sessionMembers();
    const before = blockDraft(members, TRUE_BLOCK);
    const moved = blockDraft(members, translateBlock(TRUE_BLOCK, 0.25, -1.5));
    for (const m of members) {
      expect(moved[m.id]!.x - before[m.id]!.x).toBeCloseTo(0.25, 12);
      expect(moved[m.id]!.z - before[m.id]!.z).toBeCloseTo(-1.5, 12);
      expect(moved[m.id]!.rotationY).toBe(before[m.id]!.rotationY);
    }
  });

  it('blockCentre is the centre of the members home bounds, null without a polygon', () => {
    const members = sessionMembers();
    const c = blockCentre(members, TRUE_BLOCK)!;
    const pts = members.flatMap((m) => m.room.floorPolygon.map((p) => placementToHome(blockMemberPose(m.pose, TRUE_BLOCK), p)));
    const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
    expect(c[0]).toBeCloseTo((Math.min(...xs) + Math.max(...xs)) / 2, 9);
    expect(c[1]).toBeCloseTo((Math.min(...zs) + Math.max(...zs)) / 2, 9);
    expect(blockCentre([], TRUE_BLOCK)).toBeNull();
  });
});

describe('block with the P3-3d draft model', () => {
  const home = (): HomePlanInput => ({
    levels: LEVELS,
    spaces: [
      ...oldSpaces(),
      ...IDS.map((id) => homeSpace(id, { x: 0, z: 0, rotationY: 0 }, NEW_ROOMS[id], { placed: false })),
    ],
    connections: [],
  });

  it('applyPlacementDraft places every member at its block pose and leaves the old rooms', () => {
    const input = home();
    const applied = applyPlacementDraft(input, blockDraft(sessionMembers(), TRUE_BLOCK));
    for (const id of IDS) {
      const s = applied.spaces.find((x) => x.id === id)!;
      expect(s.placed).toBe(true);
      expect(s.x).toBeCloseTo(TRUE_HOME[id].x, 9);
      expect(s.z).toBeCloseTo(TRUE_HOME[id].z, 9);
    }
    expect(applied.spaces.filter((s) => s.id.startsWith('o'))).toEqual(input.spaces.filter((s) => s.id.startsWith('o')));
  });

  it('a block move of N members is ONE undo step through placementCommit', () => {
    const input = home();
    const members = sessionMembers();
    let h = createPlacementHistory({}, input.spaces);
    h = placementCommit(h, blockDraft(members, TRUE_BLOCK), { at: 1000 });
    expect(h.past).toHaveLength(1);
    h = placementCommit(h, blockDraft(members, rotateBlockAbout(TRUE_BLOCK, [0, 0], deg(90))), { at: 5000 });
    expect(h.past).toHaveLength(2);
    expect(Object.keys(h.present).sort()).toEqual([...IDS]);
    h = placementUndo(h);
    expect(h.present).toEqual(blockDraft(members, TRUE_BLOCK)); // all three members back at once
    h = placementUndo(h);
    expect(h.present).toEqual({});
  });

  it('placementStairRewrites with a null-params stair is a no-op under a block draft', () => {
    const input = home();
    const stair: HomePlanConnection = { id: 'st', kind: 'STAIR', spaceAId: 'n1', spaceBId: 'n2', openingAId: null, openingBId: null, stale: false, params: null };
    const r = placementStairRewrites(input.spaces, blockDraft(sessionMembers(), TRUE_BLOCK), [stair]);
    expect(r).toEqual({ rewrites: [], invalid: [], unreadable: [] });
  });
});

describe('block start pose', () => {
  const bounds = { minX: 0, minZ: 0, maxX: 5, maxZ: 8.11 };
  const cornerOf = (members: ReturnType<typeof sessionMembers>, block: BlockPose): Vec2 => {
    const pts = members.flatMap((m) => m.room.floorPolygon.map((p) => placementToHome(blockMemberPose(m.pose, block), p)));
    return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))];
  };

  it('starts 1 m to the right of the placed bounds, top aligned with them, yaw 0', () => {
    const members = sessionMembers();
    const start = blockStartPose(bounds, members);
    expect(start.yaw).toBe(0);
    const [x, z] = cornerOf(members, start);
    expect(x).toBeCloseTo(6, 9);
    expect(z).toBeCloseTo(0, 9);
  });

  it('without placed rooms the block starts at the origin', () => {
    const members = sessionMembers();
    const [x, z] = cornerOf(members, blockStartPose(null, members));
    expect(x).toBeCloseTo(0, 9);
    expect(z).toBeCloseTo(0, 9);
  });

  it('merges the bounds of several levels', () => {
    const members = sessionMembers();
    const start = blockStartPose([bounds, null, { minX: -2, minZ: -4, maxX: 9, maxZ: 1 }], members);
    const [x, z] = cornerOf(members, start);
    expect(x).toBeCloseTo(10, 9);
    expect(z).toBeCloseTo(-4, 9);
  });

  it('keeps the members mutual layout and is deterministic', () => {
    const members = sessionMembers();
    expect(blockStartPose(bounds, members)).toEqual(blockStartPose(bounds, [...members].reverse()));
  });
});

describe('overlap marks count only pairs with exactly one member in the block', () => {
  const pair = (a: string, b: string): NestedPair => ({ aId: a, bId: b, share: 0.5 });
  const members = new Set(['n1', 'n2']);

  it('blockOverlapPairs drops old-old and member-member pairs', () => {
    const pairs = [pair('o1', 'o2'), pair('n1', 'o1'), pair('n1', 'n2'), pair('o2', 'n2'), pair('n3', 'o1')];
    expect(blockOverlapPairs(pairs, members).map((p) => `${p.aId}|${p.bId}`)).toEqual(['n1|o1', 'o2|n2']);
  });

  it('works on the real nested pairs of a placed block (a scan own nested pair is not a placement error)', () => {
    // n2 sits inside n1 (a scan's own nested pair) and n1 also overlaps old room o1.
    const input: HomePlanInput = {
      levels: LEVELS,
      spaces: [...oldSpaces(), homeSpace('n1', { x: 0, z: 0, rotationY: 0 }, NEW_ROOMS.n1, { placed: false }), homeSpace('n2', { x: 0, z: 0, rotationY: 0 }, NEW_ROOMS.n2, { placed: false })],
      connections: [],
    };
    const draft = blockDraft([{ id: 'n1', pose: { x: 3, z: 0.2, rotationY: 0 } }, { id: 'n2', pose: { x: 4, z: 0.2, rotationY: 0 } }], BLOCK_IDENTITY);
    const all = nestedPairs(applyPlacementDraft(input, draft));
    const keys = (ps: NestedPair[]) => ps.map((p) => [p.aId, p.bId].sort().join('|')).sort();
    expect(keys(all)).toEqual(['n1|n2', 'n1|o1', 'n2|o1']);
    expect(keys(blockOverlapPairs(all, new Set(['n1', 'n2'])))).toEqual(['n1|o1', 'n2|o1']);
  });

  it('blockCrossings counts distinct crossing pairs with exactly one member, null when the shared pass failed', () => {
    const note = (kind: 'CROSSING' | 'THICK_HINT', a: string, b: string) =>
      ({ kind, a: { spaceId: a, wallIndex: 0 }, b: { spaceId: b, wallIndex: 1 }, distance: 0, overlap: 1, placementFlag: true, thickHint: false });
    const shared = {
      notes: [
        note('CROSSING', 'o1', 'n1'),
        note('CROSSING', 'n1', 'o1'), // the same pair from the other wall: counted once
        note('CROSSING', 'n1', 'n2'), // inside the block
        note('CROSSING', 'o1', 'o2'), // old rooms only
        note('THICK_HINT', 'o2', 'n2'), // not a crossing
        note('CROSSING', 'n2', 'o2'),
      ],
    } as Pick<SharedWalls, 'notes'>;
    expect(blockCrossings(shared, members)).toBe(2);
    expect(blockCrossings(null, members)).toBeNull();
    expect(blockCrossings({ notes: [] }, members)).toBe(0);
  });

  it('blockCrossings on a real sharedWalls pass: only the block-to-old crossing is reported', () => {
    // n1 is 2 cm from o1's right wall (inner faces 0.02 m apart: a crossing); n1 and n2 also face each other 0.02 m apart (inside the block).
    const level = LEVELS[0]!;
    const mk = (id: string, pose: PlacementPose, r: ReturnType<typeof room>, placed = true) => ({
      ...homeSpace(id, pose, r, { placed }), room: { ...homeSpace(id, pose, r).room, ceilingHeight: 2.5, raisedAreas: [] },
    });
    const o1 = mk('o1', { x: 0, z: 0, rotationY: 0 }, room({ floorPolygon: rect(5, 4) }));
    const n1 = mk('n1', { x: 5.02, z: 0, rotationY: 0 }, room({ floorPolygon: rect(3, 4) }));
    const n2 = mk('n2', { x: 8.04, z: 0, rotationY: 0 }, room({ floorPolygon: rect(3, 4) }));
    const shared = sharedWalls({ levels: [level], spaces: [o1, n1, n2], connections: [] } as never);
    const all = shared.notes.filter((n) => n.kind === 'CROSSING').map((n) => [n.a.spaceId, n.b.spaceId].sort().join('|')).sort();
    expect(all).toEqual(['n1|n2', 'n1|o1']);
    expect(blockCrossings(shared, new Set(['n1', 'n2']))).toBe(1);
  });
});

describe('noise on the anchor of a placement', () => {
  it('a 5 cm / 0.5 degree error on the anchor member moves the anchor 5 cm and any other member by at most 5 cm + lever x 0.5 degrees', () => {
    // Noise model, fixed before running: the user (or a door snap) places the anchor member n1 with an error of exactly 5 cm in a
    // fixed direction (0.6, 0.8) and 0.5 degrees of rotation. The other members follow rigidly, so they inherit that error plus the
    // lever arm of the rotation error about the anchor origin.
    const members = sessionMembers();
    const anchor = members[0]!;
    const noisy: PlacementPose = { x: TRUE_HOME.n1.x + 0.05 * 0.6, z: TRUE_HOME.n1.z + 0.05 * 0.8, rotationY: TRUE_HOME.n1.rotationY + deg(0.5) };
    const block = blockPoseFromMember(anchor.pose, noisy);
    const draft = blockDraft(members, block);
    expect(dist(draft.n1!, TRUE_HOME.n1)).toBeLessThanOrEqual(0.06);
    for (const m of members) {
      const lever = Math.hypot(m.pose.x - anchor.pose.x, m.pose.z - anchor.pose.z);
      expect(dist(draft[m.id]!, TRUE_HOME[m.id as 'n1'])).toBeLessThanOrEqual(0.05 + lever * deg(0.5) + 1e-9);
      expect(Math.abs(angleDiff(draft[m.id]!.rotationY, TRUE_HOME[m.id as 'n1'].rotationY))).toBeCloseTo(deg(0.5), 9);
    }
    // and the true anchor pose recovers the truth exactly
    const exact = blockPoseFromMember(anchor.pose, TRUE_HOME.n1);
    for (const m of members) expect(dist(blockDraft(members, exact)[m.id]!, TRUE_HOME[m.id as 'n1'])).toBeLessThan(1e-9);
  });

  it('toSession is the inverse of the block transform (the fixture is consistent)', () => {
    const p = { x: 4, z: -2, rotationY: 1 };
    const back = blockMemberPose(toSession(p, TRUE_BLOCK), TRUE_BLOCK);
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.z).toBeCloseTo(p.z, 9);
    expect(Math.abs(angleDiff(back.rotationY, p.rotationY))).toBeLessThan(1e-9);
  });
});
