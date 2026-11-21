import { describe, expect, it } from 'vitest';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection } from './homePlan';
import { applyPlacementDraft, placementToHome, rotateAbout, translatePose, type PlacementDraft, type PlacementPose } from './placementDraft';
import { proposeAlignment, type PlacementAlignInput, type PlacementAlignOptions, type PlacementAlignSpace } from './placementAlign';
import { blockDeltaFromProposal, blockDraft, blockMemberPose, rotateBlockAbout, translateBlock, type BlockPose } from './placementBlock';
import { angleDiff, homeSpace, oldSpaces, room as kitRoom, sessionMembers, TRUE_BLOCK } from './placementBlockTestKit';
import { PLACEMENT_DOOR_MATCH, placementDoorSegments } from './placementSnap';
import { sharedWalls } from './sharedWalls';
import { perfBudget } from './testing/perfBudget';

const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];

type Over = Partial<Omit<PlacementAlignSpace, 'room'>> & { room?: Partial<PlacementAlignSpace['room']> };
function space(id: string, over: Over = {}): PlacementAlignSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.5, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...room },
    ...rest,
  };
}
const door = (id: string, wallIndex: number, offset: number, width = 0.9) =>
  ({ id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' }) as PlacementAlignSpace['room']['openings'][number];
const doorLink = (id: string, a: string, oa: string, b: string, ob: string): HomePlanConnection => ({ id, kind: 'DOOR', spaceAId: a, openingAId: oa, spaceBId: b, openingBId: ob, stale: false });

// ───────────────────────── fixture: four pinned home rooms and a block of three ─────────────────────────

/**
 * The home (pinned): P1 5x4 at the origin with a door on its right wall (centre (5, 1.95)), P2 5x4 below it, P3 and P4 4x4 to their left.
 * Block A: N1 4x3 (door on its left wall, facing P1's door), N2 3x3 to its right, N3 4x3 below N1 (next to P2). Gaps 0.11 everywhere.
 * Block B (only in `two`): M1 4x3 below N3 (next to P2) and M2 3x3 to its right.
 */
const HOME_IDS = ['p1', 'p2', 'p3', 'p4'];
const A_IDS = ['n1', 'n2', 'n3'];
const B_IDS = ['m1', 'm2'];
const TRUE_POSES: Record<string, PlacementPose> = {
  p1: { x: 0, z: 0, rotationY: 0 }, p2: { x: 0, z: 4.11, rotationY: 0 }, p3: { x: -4.11, z: 0, rotationY: 0 }, p4: { x: -4.11, z: 4.11, rotationY: 0 },
  n1: { x: 5.11, z: -0.05, rotationY: 0 }, n2: { x: 9.22, z: 0, rotationY: 0 }, n3: { x: 5.11, z: 3.06, rotationY: 0 },
  m1: { x: 5.11, z: 6.17, rotationY: 0 }, m2: { x: 9.22, z: 6.17, rotationY: 0 },
};
const POLYS: Record<string, Vec2[]> = {
  p1: rect(5, 4), p2: rect(5, 4), p3: rect(4, 4), p4: rect(4, 4), n1: rect(4, 3), n2: rect(3, 3), n3: rect(4, 3), m1: rect(4, 3), m2: rect(3, 3),
};
const OPENINGS: Record<string, PlacementAlignSpace['room']['openings']> = {
  p1: [door('pd', 1, 1.5)], // right wall (5,0)-(5,4): centre z = 1.95
  n1: [door('nd', 3, 0.55)], // left wall (0,3)-(0,0): centre local z = 2 -> home 1.95
};

/** A rigid motion of the plane: turn by `theta` about the origin, then shift. */
interface Motion { theta: number; tx: number; tz: number }
const IDENTITY: Motion = { theta: 0, tx: 0, tz: 0 };
const moveBy = (p: PlacementPose, m: Motion): PlacementPose => {
  const [x, z] = rotateY([p.x, p.z], m.theta);
  return { x: x + m.tx, z: z + m.tz, rotationY: p.rotationY + m.theta };
};
const moveBack = (p: PlacementPose, m: Motion): PlacementPose => ({ ...rotateYPose(p.x - m.tx, p.z - m.tz, -m.theta), rotationY: p.rotationY - m.theta });
const rotateYPose = (x: number, z: number, a: number) => {
  const [rx, rz] = rotateY([x, z], a);
  return { x: rx, z: rz };
};

/** The scan error of a block: turned by `phi` about the shared door centre, then shifted by (sx, sz). */
const scanError = (p: PlacementPose, phi: number, sx: number, sz: number): PlacementPose => translatePose(rotateAbout(p, [5, 1.95], phi), sx, sz);

interface Scene { input: PlacementAlignInput; blockIds: string[][] }
function scene(blocks: { ids: string[]; phi: number; sx: number; sz: number }[], frame: Motion = IDENTITY, opts: { reverse?: boolean } = {}): Scene {
  const inBlock = new Map<string, (typeof blocks)[number]>();
  for (const b of blocks) for (const id of b.ids) inBlock.set(id, b);
  const ids = [...HOME_IDS, ...blocks.flatMap((b) => b.ids)];
  let spaces = ids.map((id) => {
    const b = inBlock.get(id);
    const pose = moveBy(b ? scanError(TRUE_POSES[id]!, b.phi, b.sx, b.sz) : TRUE_POSES[id]!, frame);
    return space(id, { ...pose, room: { floorPolygon: POLYS[id]!, openings: OPENINGS[id] ?? [] } });
  });
  if (opts.reverse) spaces = spaces.reverse();
  const connections = blocks.some((b) => b.ids.includes('n1')) ? [doorLink('k', 'p1', 'pd', 'n1', 'nd')] : [];
  return { input: { levels, spaces, connections }, blockIds: blocks.map((b) => b.ids) };
}
const ERR_A = { ids: A_IDS, phi: deg(1.5), sx: -0.08, sz: 0 };
const ERR_B = { ids: B_IDS, phi: deg(-1), sx: 0.05, sz: -0.04 };

const poseOf = (input: PlacementAlignInput, draft: PlacementDraft, id: string): PlacementPose => {
  const s = input.spaces.find((x) => x.id === id)!;
  return draft[id] ?? { x: s.x, z: s.z, rotationY: s.rotationY };
};
const sorted = (a: string[]) => [...a].sort();

/** Pose of `b` seen from `a`'s frame. */
const relative = (a: PlacementPose, b: PlacementPose) => ({ p: rotateY([b.x - a.x, b.z - a.z], -a.rotationY), r: angleDiff(b.rotationY, a.rotationY) });

/** Every member pair keeps its relative pose (<= 1e-6 m, <= 1e-9 rad). */
function expectRigid(input: PlacementAlignInput, draft: PlacementDraft, ids: string[]) {
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const before = relative(poseOf(input, {}, ids[i]!), poseOf(input, {}, ids[j]!));
      const after = relative(poseOf(input, draft, ids[i]!), poseOf(input, draft, ids[j]!));
      expect(Math.hypot(after.p[0] - before.p[0], after.p[1] - before.p[1]), `${ids[i]}-${ids[j]} position`).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(angleDiff(after.r, before.r)), `${ids[i]}-${ids[j]} angle`).toBeLessThanOrEqual(1e-9);
    }
  }
}

/** Wall bodies of the home with the draft laid over it: every pair inside the 0.10 to 0.30 m band, and no crossing. */
function inBand(input: PlacementAlignInput, draft: PlacementDraft) {
  const sw = sharedWalls(applyPlacementDraft(input, draft));
  const crossings = sw.notes.filter((n) => n.kind === 'CROSSING').length;
  const outside = sw.bodies.filter((b) => b.thickness < 0.1 - 1e-9 || b.thickness > 0.3 + 1e-9).length;
  return { crossings, outside, bodies: sw.bodies.length };
}

const doorAlong = (input: PlacementAlignInput, draft: PlacementDraft) => {
  const applied = applyPlacementDraft(input, draft);
  const p1 = applied.spaces.find((s) => s.id === 'p1')!, n1 = applied.spaces.find((s) => s.id === 'n1')!;
  const own = placementDoorSegments(p1.room).get('pd')!, theirs = placementDoorSegments(n1.room).get('nd')!;
  const a = placementToHome(p1, own.a), b = placementToHome(p1, own.b);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const d = [placementToHome(n1, theirs.centre)[0] - placementToHome(p1, own.centre)[0], placementToHome(n1, theirs.centre)[1] - placementToHome(p1, own.centre)[1]];
  return ((b[0] - a[0]) * d[0]! + (b[1] - a[1]) * d[1]!) / len;
};

const opts = (blocks: string[][], extra: Partial<PlacementAlignOptions> = {}): PlacementAlignOptions => ({ pinned: HOME_IDS, rigidGroups: blocks, ...extra });

// ───────────────────────── (a) one block ─────────────────────────

describe('proposeAlignment rigidGroups: one block of three against four pinned rooms', () => {
  const { input } = scene([ERR_A]);
  const result = proposeAlignment(input, {}, opts([A_IDS]));

  it('starts out of the band (a crossing or a flagged wall) and ends inside it with no residual', () => {
    expect(inBand(input, {}).crossings + inBand(input, {}).outside).toBeGreaterThan(0);
    expect(result.before.crossings + result.before.flagged).toBeGreaterThan(0);
    expect(inBand(input, result.draft)).toMatchObject({ crossings: 0, outside: 0 });
    expect(inBand(input, result.draft).bodies).toBeGreaterThanOrEqual(5);
    expect(result.after).toEqual({ crossings: 0, flagged: 0, overlaps: 0 });
    expect(result.residual).toEqual([]);
  });

  it('moves the three members only, none of the pinned rooms, and keeps the members rigid', () => {
    expect(result.moves.map((m) => m.spaceId)).toEqual(A_IDS);
    expect(result.fixedSpaceIds).toEqual(sorted(HOME_IDS));
    for (const id of HOME_IDS) expect(result.draft[id]).toBeUndefined();
    expectRigid(input, result.draft, A_IDS);
    for (const id of A_IDS) expect(result.draft[id]).toBeDefined();
  });

  it('turns the block by at most the limit and keeps the lined-up door matched', () => {
    for (const m of result.moves) expect(Math.abs(m.dRotationDeg)).toBeLessThanOrEqual(3 + 1e-9);
    // all members turn by the same angle
    const turns = A_IDS.map((id) => angleDiff(result.draft[id]!.rotationY, poseOf(input, {}, id).rotationY));
    for (const t of turns) expect(Math.abs(t - turns[0]!)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(doorAlong(input, {}))).toBeLessThanOrEqual(PLACEMENT_DOOR_MATCH);
    expect(Math.abs(doorAlong(input, result.draft))).toBeLessThanOrEqual(PLACEMENT_DOOR_MATCH);
  });

  it('reports one group, not three independent moves: groupId on each move and one entry in `groups`', () => {
    expect(result.moves.every((m) => m.groupId === 'n1')).toBe(true);
    expect(result.groups).toHaveLength(1);
    expect(result.groups![0]).toMatchObject({ groupId: 'n1', spaceIds: A_IDS, fixed: false });
    expect(Math.abs(result.groups![0]!.dRotationDeg)).toBeGreaterThan(0.05);
  });

  it('a second press from the proposal moves nothing', () => {
    const again = proposeAlignment(applyPlacementDraft(input, result.draft), {}, opts([A_IDS]));
    expect(again.moves).toEqual([]);
  });
});

// ───────────────────────── (b) frame independence ─────────────────────────

describe('proposeAlignment rigidGroups: the answer does not depend on the home frame', () => {
  const base = scene([ERR_A]);
  const baseResult = proposeAlignment(base.input, {}, opts([A_IDS]));
  const FRAMES: Motion[] = [
    { theta: deg(90), tx: 0, tz: 0 },
    { theta: deg(30), tx: 12.5, tz: -7 },
    { theta: deg(-75), tx: -40, tz: 33 },
    { theta: deg(137), tx: 3, tz: 250 },
    { theta: deg(180), tx: 0.3, tz: 0.4 },
    { theta: deg(-20), tx: 1000, tz: -1000 },
    { theta: deg(260), tx: -6, tz: 9 },
  ];
  for (const frame of FRAMES) {
    it(`frame turned ${Math.round((frame.theta * 180) / Math.PI)} degrees, shifted (${frame.tx}, ${frame.tz})`, () => {
      const { input } = scene([ERR_A], frame);
      const r = proposeAlignment(input, {}, opts([A_IDS]));
      expect(r.moves.map((m) => m.spaceId)).toEqual(A_IDS);
      for (const id of HOME_IDS) expect(r.draft[id]).toBeUndefined();
      expectRigid(input, r.draft, A_IDS);
      expect(inBand(input, r.draft)).toMatchObject({ crossings: 0, outside: 0 });
      expect(r.residual).toEqual([]);
      for (const id of A_IDS) {
        const back = moveBack(poseOf(input, r.draft, id), frame);
        const want = baseResult.draft[id]!;
        expect(Math.hypot(back.x - want.x, back.z - want.z), `${id} position`).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(angleDiff(back.rotationY, want.rotationY)), `${id} angle`).toBeLessThanOrEqual(1e-5);
      }
    });
  }
});

// ───────────────────────── (c) beyond the limit ─────────────────────────

describe('proposeAlignment rigidGroups: a block that needs more than the limit', () => {
  it('is left alone as LIMIT: nothing half-applied, no member moves', () => {
    // Two rooms against p1 only, with 4.5 degrees of scan error and 1 degree of allowed turn: the wall pair is the group's only
    // constraint (the door stays matched without moving), and the turn that would bring it in is out of range.
    const ids = ['n1', 'n2'];
    const { input } = scene([{ ids, phi: deg(4.5), sx: -0.02, sz: 0 }]);
    const r = proposeAlignment(input, {}, opts([ids], { maxRotationDeg: 1 }));
    expect(r.moves).toEqual([]);
    expect(r.draft).toEqual({});
    expect(r.residual.map((x) => [x.pairKey, x.reason])).toEqual([['n1:3|p1:1', 'LIMIT']]);
    expect(r.groups![0]).toMatchObject({ spaceIds: ids, fixed: false, pivotDx: 0, pivotDz: 0, dRotationDeg: 0 });
    // Without the group the same wall pair is LIMIT as well.
    expect(proposeAlignment(input, {}, { pinned: HOME_IDS, maxRotationDeg: 1 }).residual.map((x) => x.reason)).toContain('LIMIT');
  });

  it('moves all members or none when only part of the walls can be brought in', () => {
    const { input } = scene([{ ids: A_IDS, phi: deg(2.5), sx: -0.08, sz: 0 }]);
    const r = proposeAlignment(input, {}, opts([A_IDS], { maxRotationDeg: 1 }));
    const moved = r.moves.map((m) => m.spaceId);
    expect(moved.length === 0 || moved.length === A_IDS.length).toBe(true);
    expectRigid(input, r.draft, A_IDS);
  });
});

// ───────────────────────── (d) a pinned member ─────────────────────────

describe('proposeAlignment rigidGroups: a group with a pinned member is fixed as a whole', () => {
  it('moves nothing and reports the pairs as BOTH_FIXED', () => {
    const { input } = scene([ERR_A]);
    const r = proposeAlignment(input, {}, { pinned: [...HOME_IDS, 'n2'], rigidGroups: [A_IDS] });
    expect(r.moves).toEqual([]);
    expect(r.draft).toEqual({});
    expect(r.fixedSpaceIds).toEqual(sorted([...HOME_IDS, ...A_IDS]));
    expect(r.residual.length).toBeGreaterThan(0);
    for (const x of r.residual) expect(x.reason).toBe('BOTH_FIXED');
    expect(r.groups![0]).toMatchObject({ spaceIds: A_IDS, fixed: true });
  });

  it('with nobody pinned the anchor of the level is p1 (not a member): the block moves', () => {
    const { input } = scene([ERR_A]);
    const r = proposeAlignment(input, {}, { rigidGroups: [A_IDS] });
    expect(r.fixedSpaceIds).toEqual(['p1']);
    expect(r.groups![0]!.fixed).toBe(false);
  });

  it('the anchor of a level with nobody pinned fixes its group too, when the anchor is a member (the home rooms move instead)', () => {
    const { input } = scene([ERR_A]);
    // n2 is made the largest room of the level: it anchors L0, so the whole block is fixed and p1..p4 give way
    const big: PlacementAlignInput = { ...input, spaces: input.spaces.map((sp) => (sp.id === 'n2' ? { ...sp, room: { ...sp.room, floorPolygon: rect(8, 8) } } : sp)) };
    const r = proposeAlignment(big, {}, { rigidGroups: [A_IDS] });
    expect(r.fixedSpaceIds).toEqual(A_IDS);
    expect(r.groups![0]).toMatchObject({ spaceIds: A_IDS, fixed: true });
    expect(r.moves.length).toBeGreaterThan(0);
    for (const m of r.moves) expect(HOME_IDS).toContain(m.spaceId);
    for (const id of A_IDS) expect(r.draft[id]).toBeUndefined();
  });
});

// ───────────────────────── stairs and levels ─────────────────────────

describe('proposeAlignment rigidGroups: stairs and levels', () => {
  const stair = (id: string, lower: string, upper: string, origin: Vec2): HomePlanConnection =>
    ({
      id, kind: 'STAIR', spaceAId: lower, spaceBId: upper, openingAId: null, openingBId: null, stale: false,
      params: { version: 1, type: 'STRAIGHT', origin, direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 },
    }) as HomePlanConnection;

  it('a member held back for its stair holds the whole group back', () => {
    // As in placementAlign.test: b would move 8 cm toward a stair that starts 5 cm beyond the end of its own stair; c rides with b.
    const a = space('a', { room: { floorPolygon: rect(4, 3) } });
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const c = space('c', { x: 7.14, room: { floorPolygon: rect(3, 3) } });
    const far = space('far', { x: 50, z: 50, room: { floorPolygon: rect(3, 3) } });
    const upB = space('upb', { levelId: 'L1', x: 40, z: 40, room: { floorPolygon: rect(3, 3) } });
    const upFar = space('upf', { levelId: 'L1', x: 60, z: 60, room: { floorPolygon: rect(3, 3) } });
    const own = stair('sb', 'b', 'upb', [4.2, 1.5]);
    const other = stair('sf', 'far', 'upf', [4.2 + 3.25 + 0.05, 1.5]);
    const input: PlacementAlignInput = { levels, spaces: [a, b, c, far, upB, upFar], connections: [own, other] };
    const r = proposeAlignment(input, {}, { pinned: ['a', 'far'], rigidGroups: [['b', 'c']] });
    expect(r.blocked).toEqual([{ spaceId: 'b', connectionId: 'sb' }]);
    expect(r.moves).toEqual([]);
    expect(r.fixedSpaceIds).toEqual(['a', 'b', 'c', 'far', 'upb']); // upb anchors level L1
    expect(r.groups).toEqual([{ groupId: 'b', spaceIds: ['b', 'c'], fixed: true, pivotDx: 0, pivotDz: 0, dRotationDeg: 0 }]);
    // Without the other stair the group moves as one.
    const free = proposeAlignment({ ...input, connections: [own] }, {}, { pinned: ['a', 'far'], rigidGroups: [['b', 'c']] });
    expect(free.moves.map((m) => m.spaceId)).toEqual(['b', 'c']);
    expect(free.blocked).toEqual([]);
  });

  it('a block over two levels moves as one body and is held to the walls of both', () => {
    const { input } = scene([ERR_A]);
    const upper = [
      space('q', { levelId: 'L1', room: { floorPolygon: rect(5, 4) } }),
      space('u', { levelId: 'L1', ...scanError(TRUE_POSES.n1!, ERR_A.phi, ERR_A.sx, ERR_A.sz), room: { floorPolygon: rect(4, 3) } }),
    ];
    const both: PlacementAlignInput = { ...input, spaces: [...input.spaces, ...upper] };
    const ids = [...A_IDS, 'u'];
    const r = proposeAlignment(both, {}, { pinned: [...HOME_IDS, 'q'], rigidGroups: [ids] });
    expect(r.moves.map((m) => m.spaceId)).toEqual(sorted(ids));
    expectRigid(both, r.draft, ids);
    expect(inBand(both, r.draft)).toMatchObject({ crossings: 0, outside: 0 });
    expect(r.residual).toEqual([]);
    expect(r.groups).toHaveLength(1);
  });
});

// ───────────────────────── members that are not plain solved rooms ─────────────────────────

describe('proposeAlignment rigidGroups: levels, balconies and members outside the solve', () => {
  const upperMember = (id: string, over: Over = {}) =>
    space(id, { levelId: 'L1', ...scanError(TRUE_POSES.n1!, ERR_A.phi, ERR_A.sx, ERR_A.sz), room: { floorPolygon: rect(4, 3) }, ...over });
  const withExtra = (extra: PlacementAlignSpace[]): PlacementAlignInput => {
    const { input } = scene([ERR_A]);
    return { ...input, spaces: [...input.spaces, ...extra] };
  };
  const balcony = (id: string, over: Over = {}) => space(id, { ...scanError({ x: 5.11, z: -3.16, rotationY: 0 }, ERR_A.phi, ERR_A.sx, ERR_A.sz), room: { floorPolygon: rect(3, 3) }, ...over });

  it('a member alone on another level is no anchor: the block aligns to the pinned rooms of L0', () => {
    const input = withExtra([upperMember('u')]);
    const ids = [...A_IDS, 'u'];
    const r = proposeAlignment(input, {}, { pinned: HOME_IDS, rigidGroups: [ids] });
    expect(r.groups![0]).toMatchObject({ spaceIds: ids, fixed: false });
    expect(r.moves.map((m) => m.spaceId)).toEqual(sorted(ids));
    expectRigid(input, r.draft, ids);
    expect(inBand(input, r.draft)).toMatchObject({ crossings: 0, outside: 0 });
    expect(r.residual).toEqual([]);
    expect(r.fixedSpaceIds).toEqual(sorted(HOME_IDS));
  });

  it('a balcony (OUTDOOR) and an invalid room in the block are carried along with the same transform', () => {
    const input = withExtra([balcony('bal', { kind: 'OUTDOOR' }), balcony('inv', { room: { floorPolygon: rect(3, 3), invalid: true } })]);
    const ids = ['bal', 'inv', ...A_IDS];
    const r = proposeAlignment(input, {}, { pinned: HOME_IDS, rigidGroups: [ids] });
    expect(r.moves.map((m) => m.spaceId)).toEqual(sorted(ids));
    expect(r.groups![0]).toMatchObject({ groupId: 'bal', spaceIds: sorted(ids), fixed: false });
    expect(r.moves.every((m) => m.groupId === 'bal')).toBe(true);
    expectRigid(input, r.draft, ids);
    expect(inBand(input, r.draft)).toMatchObject({ crossings: 0, outside: 0 });
    // the single block pose comes out (it never could while a member was left behind)
    const members = ids.map((id) => ({ id, pose: poseOf(input, {}, id) }));
    const delta = blockDeltaFromProposal(members, { dx: 0, dz: 0, yaw: 0 }, r.draft);
    expect(delta).not.toBeNull();
    expect(Math.abs(delta!.dRotation)).toBeGreaterThan(1e-4);
  });

  it('a member on a level that `levelIds` leaves out is carried too', () => {
    const input = withExtra([upperMember('u')]);
    const ids = [...A_IDS, 'u'];
    const r = proposeAlignment(input, {}, { pinned: HOME_IDS, rigidGroups: [ids], levelIds: ['L0'] });
    expect(r.moves.map((m) => m.spaceId)).toEqual(sorted(ids));
    expectRigid(input, r.draft, ids);
    expect(r.groups![0]!.spaceIds).toEqual(sorted(ids));
  });

  it('a member that is not placed and not in the draft cannot be carried: the group is fixed and says which member', () => {
    const input = withExtra([balcony('un', { placed: false })]);
    const ids = ['un', ...A_IDS];
    const r = proposeAlignment(input, {}, { pinned: HOME_IDS, rigidGroups: [ids] });
    expect(r.moves).toEqual([]);
    expect(r.draft).toEqual({});
    expect(r.groups![0]).toMatchObject({ spaceIds: sorted(ids), fixed: true, uncarried: ['un'] });
    expect(r.fixedSpaceIds).toEqual(sorted([...HOME_IDS, ...ids]));
    // in the draft it is placed, so it is carried
    const un = balcony('un');
    const drafted = proposeAlignment(input, { un: { x: un.x, z: un.z, rotationY: un.rotationY } }, { pinned: HOME_IDS, rigidGroups: [ids] });
    expect(drafted.groups![0]).toMatchObject({ fixed: false });
    expect(drafted.moves.map((m) => m.spaceId)).toEqual(sorted(ids));
  });

  it('a block whose far member makes the turn too costly never moves a member centroid by more than 1.5 m', () => {
    const farRoom = space('far', { ...scanError({ x: 60, z: 0, rotationY: 0 }, ERR_A.phi, ERR_A.sx, ERR_A.sz), room: { floorPolygon: rect(3, 3) } });
    const input = withExtra([farRoom]);
    const ids = [...A_IDS, 'far'];
    const r = proposeAlignment(input, {}, { pinned: HOME_IDS, rigidGroups: [ids] });
    expect(r.moves.length === 0 || r.moves.length === ids.length).toBe(true);
    expectRigid(input, r.draft, ids);
    for (const m of r.moves) expect(Math.hypot(m.dx, m.dz)).toBeLessThanOrEqual(1.5 + 1e-6);
  });
});

// ───────────────────────── (e) two blocks ─────────────────────────

describe('proposeAlignment rigidGroups: two blocks at once', () => {
  const { input } = scene([ERR_A, ERR_B]);
  const result = proposeAlignment(input, {}, opts([A_IDS, B_IDS]));

  it('keeps both blocks rigid, leaves the home alone and ends in the band', () => {
    expect(result.fixedSpaceIds).toEqual(sorted(HOME_IDS));
    for (const id of HOME_IDS) expect(result.draft[id]).toBeUndefined();
    expect(result.moves.map((m) => m.spaceId)).toEqual(sorted([...A_IDS, ...B_IDS]));
    expectRigid(input, result.draft, A_IDS);
    expectRigid(input, result.draft, B_IDS);
    expect(inBand(input, {}).crossings + inBand(input, {}).outside).toBeGreaterThan(0);
    expect(inBand(input, result.draft)).toMatchObject({ crossings: 0, outside: 0 });
    expect(result.after).toEqual({ crossings: 0, flagged: 0, overlaps: 0 });
    expect(result.residual).toEqual([]);
  });

  it('gives each block its own transform and group id', () => {
    expect(result.groups!.map((g) => [g.groupId, g.spaceIds])).toEqual([['m1', B_IDS], ['n1', A_IDS]]);
    expect(result.moves.filter((m) => B_IDS.includes(m.spaceId)).every((m) => m.groupId === 'm1')).toBe(true);
    expect(result.moves.filter((m) => A_IDS.includes(m.spaceId)).every((m) => m.groupId === 'n1')).toBe(true);
    const a = result.groups!.find((g) => g.groupId === 'n1')!, b = result.groups!.find((g) => g.groupId === 'm1')!;
    expect(Math.abs(a.dRotationDeg - b.dRotationDeg)).toBeGreaterThan(0.05);
  });

  it('a room listed in two groups stays in the first one (the later group loses it)', () => {
    const r = proposeAlignment(input, {}, opts([A_IDS, ['n3', ...B_IDS]]));
    expect(r.groups!.map((g) => g.spaceIds)).toEqual([B_IDS, A_IDS]); // sorted by group id (the smallest member)
    expectRigid(input, r.draft, A_IDS);
    expectRigid(input, r.draft, B_IDS);
  });

  it('a group of one, ids that are not solved rooms and an empty list behave like no group at all', () => {
    const plain = proposeAlignment(input, {}, { pinned: HOME_IDS });
    const withOne = proposeAlignment(input, {}, { pinned: HOME_IDS, rigidGroups: [['n1'], ['ghost', 'n2'], []] });
    expect({ ...withOne, groups: undefined }).toEqual({ ...plain, groups: undefined });
    expect(withOne.moves.every((m) => m.groupId === undefined)).toBe(true);
  });
});

// ───────────────────────── (f) determinism ─────────────────────────

describe('proposeAlignment rigidGroups: deterministic', () => {
  it('gives the same answer twice, with the spaces in reverse order, and with the member lists reordered', () => {
    const { input } = scene([ERR_A, ERR_B]);
    const first = proposeAlignment(input, {}, opts([A_IDS, B_IDS]));
    expect(proposeAlignment(input, {}, opts([A_IDS, B_IDS]))).toEqual(first);
    const reversed = scene([ERR_A, ERR_B], IDENTITY, { reverse: true });
    expect(proposeAlignment(reversed.input, {}, opts([[...A_IDS].reverse(), [...B_IDS].reverse()]))).toEqual(first);
  });
});

// ───────────────────────── (g) cost ─────────────────────────

describe('proposeAlignment rigidGroups: cost', () => {
  /** Rooms of 3 x 3 m on a grid of `cols` columns with 4 to 9 cm scan gaps that vary along each row and column (as in placementAlign.test). */
  function grid(n: number, cols: number): PlacementAlignSpace[] {
    const gx = (k: number) => 0.03 + 0.012 * ((k * 7) % 5);
    const gz = (k: number) => 0.04 + 0.01 * ((k * 3) % 4);
    const out: PlacementAlignSpace[] = [];
    for (let i = 0; i < n; i++) {
      const col = i % cols, row = Math.floor(i / cols);
      let x = col * 3, z = row * 3;
      for (let k = 0; k < col; k++) x += gx(k);
      for (let k = 0; k < row; k++) z += gz(k);
      out.push(space(`g${String(i).padStart(3, '0')}`, { x: x + 0.01 * ((row * 5) % 3), z: z + 0.01 * ((col * 5) % 3), room: { floorPolygon: rect(3, 3) } }));
    }
    return out;
  }

  it('48 rooms: two pinned rows and six blocks of one row each solve in a modest time, every block rigid', () => {
    const spaces = grid(64, 8);
    const pinned = spaces.slice(0, 16).map((s) => s.id);
    const rows = [2, 3, 4, 5, 6, 7].map((r) => spaces.slice(r * 8, r * 8 + 8).map((s) => s.id));
    const input: PlacementAlignInput = { levels, spaces, connections: [] };
    proposeAlignment(input, {}, { pinned, rigidGroups: rows }); // warm-up
    const t0 = performance.now();
    const r = proposeAlignment(input, {}, { pinned, rigidGroups: rows });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(perfBudget(2000));
    expect(r.moves.length).toBe(48);
    for (const ids of rows) expectRigid(input, r.draft, ids);
    expect(r.fixedSpaceIds).toEqual(sorted(pinned));
    // every block ends in the band against its neighbours: what is left over are the pinned rows' own pairs (both ends fixed)
    expect(r.residual.length).toBeGreaterThan(0);
    for (const x of r.residual) {
      expect(x.reason).toBe('BOTH_FIXED');
      expect(pinned).toContain(x.spaceIds[0]);
      expect(pinned).toContain(x.spaceIds[1]);
    }
  });
});

// ───────────────────────── the block pose helper ─────────────────────────

describe('blockDeltaFromProposal: the single pose of the block', () => {
  const ERRORS: BlockPose[] = [
    { ...TRUE_BLOCK, dx: TRUE_BLOCK.dx + 0.07, dz: TRUE_BLOCK.dz - 0.03, yaw: TRUE_BLOCK.yaw + deg(1.2) },
    { ...TRUE_BLOCK, dx: TRUE_BLOCK.dx - 0.05, dz: TRUE_BLOCK.dz + 0.06, yaw: TRUE_BLOCK.yaw - deg(1.4) },
    { ...TRUE_BLOCK, dx: TRUE_BLOCK.dx - 0.06, dz: TRUE_BLOCK.dz + 0.04, yaw: TRUE_BLOCK.yaw - deg(1.8) },
  ];

  for (const [i, start] of ERRORS.entries()) {
    it(`round trip ${i}: applying the delta with placementBlock's own functions gives the proposal's member poses`, () => {
      const members = sessionMembers(TRUE_BLOCK).map((m) => ({ ...m, room: { ...m.room } }));
      // the block as the phone holds it: unplaced members with a session pose; the draft is the block laid at `start`
      // (the kit rooms have no ceiling height, so they would not be drawable and nothing would be solved: give them one)
      const tall = <T extends { room: object }>(s: T): T => ({ ...s, room: { ...s.room, ceilingHeight: 2.5 } });
      const spaces = [
        ...oldSpaces().map((s) => tall({ ...s, levelId: 'L0' })),
        ...members.map((m) => tall(homeSpace(m.id, { x: 0, z: 0, rotationY: 0 }, kitRoom({ floorPolygon: m.room.floorPolygon, openings: m.room.openings }), { placed: false }))),
      ];
      const input = { levels, spaces, connections: [] as HomePlanConnection[] };
      const draft = blockDraft(members, start);
      const r = proposeAlignment(input, draft, { pinned: ['o1', 'o2'], rigidGroups: [members.map((m) => m.id)] });
      // the proposal really moved the block (otherwise the round trip proves nothing)
      expect(r.moves.map((m) => m.spaceId)).toEqual(['n1', 'n2', 'n3']);
      expect(r.groups).toHaveLength(1);
      const delta = blockDeltaFromProposal(members, start, r.draft)!;
      expect(delta).not.toBeNull();
      expect(Math.hypot(delta.dx, delta.dz) + Math.abs(delta.dRotation)).toBeGreaterThan(1e-3);
      const next = translateBlock(rotateBlockAbout(start, [start.dx, start.dz], delta.dRotation), delta.dx, delta.dz);
      for (const m of members) {
        const want = r.draft[m.id]!;
        const got = blockMemberPose(m.pose, next);
        expect(Math.hypot(got.x - want.x, got.z - want.z), `${m.id} position`).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(angleDiff(got.rotationY, want.rotationY)), `${m.id} angle`).toBeLessThanOrEqual(1e-6);
      }
      // the same block pose comes back in `delta.block`, and `blockDraft` of it is the proposal
      expect(Math.hypot(delta.block.dx - next.dx, delta.block.dz - next.dz)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(angleDiff(delta.block.yaw, next.yaw))).toBeLessThanOrEqual(1e-9);
      const redrawn = blockDraft(members, delta.block);
      for (const m of members) expect(Math.hypot(redrawn[m.id]!.x - r.draft[m.id]!.x, redrawn[m.id]!.z - r.draft[m.id]!.z)).toBeLessThanOrEqual(1e-6);
    });
  }

  it('accepts a draft rounded to 1 mm (what the phone stores) and the delta reproduces it within that rounding', () => {
    const members = sessionMembers(TRUE_BLOCK);
    const start = TRUE_BLOCK;
    const target = translateBlock(rotateBlockAbout(start, [start.dx, start.dz], 0.0213), 0.0734, -0.0412);
    const round = (v: number) => Math.round(v * 1000) / 1000;
    const rounded: PlacementDraft = Object.fromEntries(
      Object.entries(blockDraft(members, target)).map(([id, p]) => [id, { x: round(p.x), z: round(p.z), rotationY: round(p.rotationY) }]),
    );
    const delta = blockDeltaFromProposal(members, start, rounded);
    expect(delta).not.toBeNull();
    const next = translateBlock(rotateBlockAbout(start, [start.dx, start.dz], delta!.dRotation), delta!.dx, delta!.dz);
    for (const m of members) {
      const want = rounded[m.id]!, got = blockMemberPose(m.pose, next);
      expect(Math.hypot(got.x - want.x, got.z - want.z), `${m.id} position`).toBeLessThanOrEqual(0.0015);
      expect(Math.abs(angleDiff(got.rotationY, want.rotationY)), `${m.id} angle`).toBeLessThanOrEqual(0.001);
    }
    // and it is the block the exact draft would give, to the rounding
    expect(Math.hypot(next.dx - target.dx, next.dz - target.dz)).toBeLessThanOrEqual(0.0015);
    expect(Math.abs(angleDiff(next.yaw, target.yaw))).toBeLessThanOrEqual(0.001);
  });

  it('is the identity when the proposal does not touch the block, and null for a half-listed or non-rigid block', () => {
    const members = sessionMembers(TRUE_BLOCK);
    const start = TRUE_BLOCK;
    const same = blockDeltaFromProposal(members, start, blockDraft(members, start))!;
    expect(same.dx).toBeCloseTo(0, 9);
    expect(same.dz).toBeCloseTo(0, 9);
    expect(same.dRotation).toBeCloseTo(0, 9);
    expect(blockDeltaFromProposal(members, start, {})).toMatchObject({ dx: 0, dz: 0, dRotation: 0 });
    const full = blockDraft(members, start);
    expect(blockDeltaFromProposal(members, start, { [members[0]!.id]: full[members[0]!.id]! })).toBeNull();
    expect(blockDeltaFromProposal(members, start, { ...full, [members[1]!.id]: { ...full[members[1]!.id]!, x: full[members[1]!.id]!.x + 0.01 } })).toBeNull();
  });
});
