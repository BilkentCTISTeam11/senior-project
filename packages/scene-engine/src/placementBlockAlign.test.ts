import { describe, expect, it } from 'vitest';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import { homePlan, type HomePlanInput } from './homePlan';
import type { PlacementAlignInput, PlacementAlignSpace } from './placementAlign';
import {
  blockDraft,
  blockMemberPose,
  blockPoseFromMember,
  blockStartPose,
  rotateBlockAbout,
  sessionBlocks,
  translateBlock,
  type BlockMember,
  type BlockPose,
  type BlockSpaceLike,
} from './placementBlock';
import { proposeBlockAlignment } from './placementBlockAlign';
import { applyPlacementDraft, placementCommit, createPlacementHistory, type PlacementDraft, type PlacementPose } from './placementDraft';
import { angleDiff } from './placementBlockTestKit';
import { sharedWalls } from './sharedWalls';
import { perfBudget } from './testing/perfBudget';

const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];

type Over = Partial<Omit<PlacementAlignSpace, 'room'>> & { room?: Partial<PlacementAlignSpace['room']> };
type ClientSpace = PlacementAlignSpace & Pick<BlockSpaceLike, 'sessionPose'>;
function space(id: string, over: Over = {}): ClientSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.5, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...room },
    ...rest,
  };
}
const door = (id: string, wallIndex: number, offset: number, width = 0.9) =>
  ({ id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' }) as PlacementAlignSpace['room']['openings'][number];

// ───────────────────────── the home (as the server sends it) ─────────────────────────

/**
 * Four placed home rooms and a capture block of three, as in placementAlignRigid.test.ts, but the block is built the way the clients get it:
 * the members are UNPLACED (`placed: false`, pose 0) with a `sessionPose`; `sessionBlocks` finds the block, `blockStartPose` + `blockDraft`
 * start it beside the placed bounds (web `blockStartDraft`, phone `enter`), and the user's drag commits `blockDraft(members, pose)`.
 * Gaps are 0.11 m everywhere in the truth.
 */
const HOME_IDS = ['p1', 'p2', 'p3', 'p4'];
const A_IDS = ['n1', 'n2', 'n3'];
const TRUE_HOME: Record<string, PlacementPose> = {
  p1: { x: 0, z: 0, rotationY: 0 }, p2: { x: 0, z: 4.11, rotationY: 0 }, p3: { x: -4.11, z: 0, rotationY: 0 }, p4: { x: -4.11, z: 4.11, rotationY: 0 },
  n1: { x: 5.11, z: -0.05, rotationY: 0 }, n2: { x: 9.22, z: 0, rotationY: 0 }, n3: { x: 5.11, z: 3.06, rotationY: 0 },
  // a balcony east of n2 (OUTDOOR: carried, never constrained)
  bal: { x: 12.3, z: 0, rotationY: 0 },
};
const POLYS: Record<string, Vec2[]> = {
  p1: rect(5, 4), p2: rect(5, 4), p3: rect(4, 4), p4: rect(4, 4), n1: rect(4, 3), n2: rect(3, 3), n3: rect(4, 3), bal: rect(2, 3),
};
const OPENINGS: Record<string, PlacementAlignSpace['room']['openings']> = {
  p1: [door('pd', 1, 1.5)],
  n1: [door('nd', 3, 0.55)],
};
const SESSION_KEY = 'session-2';
/** The session frame in the home frame (arbitrary, non-trivial). */
const TRUE_BLOCK: BlockPose = { dx: -3.2, dz: 7.4, yaw: 0.7 };
const toSession = (home: PlacementPose, b: BlockPose): PlacementPose => {
  const [x, z] = rotateY([home.x - b.dx, home.z - b.dz], -b.yaw);
  return { x, z, rotationY: home.rotationY - b.yaw };
};

/** A rigid motion of the whole home plane (the home frame of the case). */
interface Motion { theta: number; tx: number; tz: number }
const IDENTITY: Motion = { theta: 0, tx: 0, tz: 0 };
const moveBy = (p: PlacementPose, m: Motion): PlacementPose => {
  const [x, z] = rotateY([p.x, p.z], m.theta);
  return { x: x + m.tx, z: z + m.tz, rotationY: p.rotationY + m.theta };
};
const framed = (b: BlockPose, m: Motion): BlockPose => {
  const [x, z] = rotateY([b.dx, b.dz], m.theta);
  return { dx: x + m.tx, dz: z + m.tz, yaw: b.yaw + m.theta };
};

interface Opts {
  /** Block member ids, in the order they are listed. */
  ids?: string[];
  frame?: Motion;
  /** Member -> level id (default L0). */
  levelOf?: Record<string, string>;
  reverse?: boolean;
  /** Leave the old rooms out of the home. */
  noHome?: boolean;
}
interface Case {
  input: PlacementAlignInput;
  members: BlockMember[];
  /** The block pose that puts every member at its true place, in the frame of the case. */
  truth: BlockPose;
  /** The shared door centre (home frame of the case): the pivot of the scan error. */
  doorCentre: Vec2;
  frame: Motion;
}

function makeCase(o: Opts = {}): Case {
  const ids = o.ids ?? A_IDS;
  const frame = o.frame ?? IDENTITY;
  const spaces: ClientSpace[] = [];
  if (!o.noHome) {
    for (const id of HOME_IDS) spaces.push(space(id, { ...moveBy(TRUE_HOME[id]!, frame), room: { floorPolygon: POLYS[id]!, openings: OPENINGS[id] ?? [] } }));
  }
  for (const id of ids) {
    const s = toSession(TRUE_HOME[id]!, TRUE_BLOCK);
    spaces.push(space(id, {
      placed: false, x: 0, z: 0, rotationY: 0, // what the server sends for an unplaced room
      levelId: o.levelOf?.[id] ?? 'L0',
      ...(id === 'bal' ? { kind: 'OUTDOOR' } : {}),
      room: { floorPolygon: POLYS[id]!, openings: OPENINGS[id] ?? [] },
      sessionPose: { key: SESSION_KEY, x: s.x, z: s.z, rotationY: s.rotationY },
    }));
  }
  const ordered = o.reverse ? spaces.reverse() : spaces;
  const members = sessionBlocks(ordered as unknown as BlockSpaceLike[]).find((b) => b.key === SESSION_KEY)!.members;
  return {
    input: { levels, spaces: ordered, connections: [] },
    members,
    truth: framed(TRUE_BLOCK, frame),
    doorCentre: [rotateY([5, 1.95], frame.theta)[0] + frame.tx, rotateY([5, 1.95], frame.theta)[1] + frame.tz],
    frame,
  };
}

/** Web `blockStartDraft`: the block beside the placed bounds of its levels. */
function startDraft(c: Case): PlacementDraft {
  const levelIds = [...new Set(c.members.map((m) => m.levelId))];
  return blockDraft(c.members, blockStartPose(levelIds.map((id) => homePlan(c.input as unknown as HomePlanInput, id).bounds), c.members));
}
/** Web `blockPoseOfDraft`. */
const poseOfDraft = (members: readonly BlockMember[], draft: PlacementDraft): BlockPose => {
  const m = members.find((x) => draft[x.id])!;
  return blockPoseFromMember(m.pose, draft[m.id]!);
};
/** The scan error of a block: turned by `phi` about the shared door centre, then shifted. */
const offBy = (c: Case, phi: number, sx: number, sz: number): BlockPose => {
  const [x, z] = rotateY([sx, sz], c.frame.theta); // the shift is in the axes of the case's home frame
  return translateBlock(rotateBlockAbout(c.truth, c.doorCentre, phi), x, z);
};

/**
 * What the client holds when the user presses the button: the history with the start draft and the user's drag committed (one step, `{...present, ...blockDraft}`),
 * its `present` as `draft`, and the block pose read back from it.
 */
function clientState(c: Case, userBlock: BlockPose) {
  let history = createPlacementHistory(startDraft(c), c.input.spaces);
  history = placementCommit(history, { ...history.present, ...blockDraft(c.members, userBlock) }, { at: 1 });
  const draft = history.present;
  return { draft, block: poseOfDraft(c.members, draft) };
}

const poseAfter = (c: Case, id: string, block: BlockPose) => blockMemberPose(c.members.find((m) => m.id === id)!.pose, block);
const near = (a: PlacementPose, b: PlacementPose, tol = 0.0015) => Math.hypot(a.x - b.x, a.z - b.z) <= tol && Math.abs(angleDiff(a.rotationY, b.rotationY)) <= 0.001;
const inBand = (c: Case, draft: PlacementDraft) => {
  const sw = sharedWalls(applyPlacementDraft(c.input, draft));
  return { crossings: sw.notes.filter((n) => n.kind === 'CROSSING').length, outside: sw.bodies.filter((b) => b.thickness < 0.1 - 1e-9 || b.thickness > 0.3 + 1e-9).length, bodies: sw.bodies.length };
};

/** The standard user error: about 1 degree and 5 cm off the truth. */
const ERR = { phi: deg(1.2), sx: -0.05, sz: 0.03 };

// ───────────────────────── (a) the UI path ─────────────────────────

describe('proposeBlockAlignment: the block the clients hold (members unplaced, only in the draft)', () => {
  const c = makeCase();
  const { draft, block } = clientState(c, offBy(c, ERR.phi, ERR.sx, ERR.sz));
  const r = proposeBlockAlignment(c.input, draft, block, c.members);

  it('the members are unplaced in the input, and only in the draft (the trap this guards against)', () => {
    for (const m of c.members) expect(c.input.spaces.find((s) => s.id === m.id)!.placed).toBe(false);
    for (const m of c.members) expect(draft[m.id]).toBeDefined();
  });

  it('moves the block: not fixed, nothing uncarried, a non-zero delta', () => {
    expect(r.kind).toBe('MOVED');
    if (r.kind !== 'MOVED') return;
    expect(r.summary.moves.map((m) => m.spaceId)).toEqual(A_IDS);
    expect(r.summary.fixedSpaceIds).toEqual(['p1', 'p2']);
    expect(r.summary.move.groupId).toBe('n1');
    expect(Math.hypot(r.delta.dx, r.delta.dz) + Math.abs(r.delta.dRotation)).toBeGreaterThan(0.01);
    expect(Math.abs(r.delta.dRotation)).toBeGreaterThan(deg(0.1));
    expect(r.block.yaw).toBeCloseTo(block.yaw + r.delta.dRotation, 9);
  });

  it('the new block pose reproduces the engine proposal within 1.5 mm for every member, and the old rooms do not change', () => {
    if (r.kind !== 'MOVED') throw new Error('not moved');
    expect(Object.keys(r.proposed).sort()).toEqual(A_IDS);
    for (const id of A_IDS) expect(near(poseAfter(c, id, r.block), r.proposed[id]!), id).toBe(true);
    const after = blockDraft(c.members, r.block);
    const applied = applyPlacementDraft(c.input, after);
    for (const id of HOME_IDS) {
      const was = c.input.spaces.find((s) => s.id === id)!, now = applied.spaces.find((s) => s.id === id)!;
      expect([now.x, now.z, now.rotationY]).toEqual([was.x, was.z, was.rotationY]);
    }
    expect(Object.keys(r.proposed).some((id) => HOME_IDS.includes(id))).toBe(false);
  });

  it('keeps the members rigid: the block pose is the only freedom (members stay at their session poses seen through it)', () => {
    if (r.kind !== 'MOVED') throw new Error('not moved');
    const before = blockDraft(c.members, block), after = blockDraft(c.members, r.block);
    const rel = (d: PlacementDraft, a: string, b: string) => {
      const [x, z] = rotateY([d[b]!.x - d[a]!.x, d[b]!.z - d[a]!.z], -d[a]!.rotationY);
      return [x, z, angleDiff(d[b]!.rotationY, d[a]!.rotationY)];
    };
    for (const [a, b] of [['n1', 'n2'], ['n1', 'n3'], ['n2', 'n3']] as const) {
      const p = rel(before, a, b), q = rel(after, a, b);
      expect(Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(p[2]! - q[2]!)).toBeLessThanOrEqual(1e-9);
    }
  });

  it('ends in the band without a crossing, with fewer or equal block warnings, and the summary says what the card needs', () => {
    if (r.kind !== 'MOVED') throw new Error('not moved');
    expect(inBand(c, blockDraft(c.members, r.block))).toMatchObject({ crossings: 0, outside: 0 });
    expect(inBand(c, blockDraft(c.members, r.block)).bodies).toBeGreaterThanOrEqual(5);
    expect(r.summary.before.crossings + r.summary.before.flagged).toBeGreaterThan(0);
    expect(r.summary.after).toEqual({ crossings: 0, flagged: 0, overlaps: 0 });
    expect(r.summary.residual).toEqual([]);
    expect(r.summary.blocked).toEqual([]);
    expect(Math.abs(r.summary.move.dRotationDeg)).toBeGreaterThan(0.1);
    expect(Math.abs(r.summary.move.dRotationDeg)).toBeLessThanOrEqual(3 + 1e-9);
    for (const m of r.summary.moves) expect(typeof m.big).toBe('boolean');
  });

  it('a second press from the new pose finds it aligned', () => {
    if (r.kind !== 'MOVED') throw new Error('not moved');
    const again = proposeBlockAlignment(c.input, blockDraft(c.members, r.block), r.block, c.members);
    expect(again).toMatchObject({ kind: 'NONE', reason: 'ALREADY_ALIGNED' });
    expect(again.kind === 'NONE' && again.summary?.moves).toEqual([]);
  });

  it('does not depend on what the draft holds for the members: an empty draft works, the block pose is the source', () => {
    const fromEmpty = proposeBlockAlignment(c.input, {}, block, c.members);
    expect(fromEmpty.kind).toBe('MOVED');
    if (fromEmpty.kind !== 'MOVED' || r.kind !== 'MOVED') return;
    expect(fromEmpty.block.dx).toBeCloseTo(r.block.dx, 9);
    expect(fromEmpty.block.dz).toBeCloseTo(r.block.dz, 9);
    expect(fromEmpty.block.yaw).toBeCloseTo(r.block.yaw, 9);
    // a draft that is stale for the members changes nothing either
    const stale = proposeBlockAlignment(c.input, { ...draft, n1: { x: 50, z: 50, rotationY: 1 } }, block, c.members);
    expect(stale).toMatchObject({ kind: 'MOVED', block: r.block });
  });

  it('keeps a draft entry of a non-member where it is (never moves it)', () => {
    const held = { x: 0.02, z: -0.01, rotationY: 0.001 };
    const res = proposeBlockAlignment(c.input, { ...draft, p3: held }, block, c.members);
    expect(res.kind).toBe('MOVED');
    if (res.kind === 'MOVED') expect(Object.keys(res.proposed)).toEqual(A_IDS);
  });

  it('is deterministic: the same call twice, and the input and member order reversed', () => {
    expect(proposeBlockAlignment(c.input, draft, block, c.members)).toEqual(r);
    const rev = makeCase({ reverse: true });
    const again = proposeBlockAlignment(rev.input, draft, block, [...rev.members].reverse());
    expect(again.kind).toBe('MOVED');
    if (again.kind !== 'MOVED' || r.kind !== 'MOVED') return;
    expect(Math.hypot(again.block.dx - r.block.dx, again.block.dz - r.block.dz)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(angleDiff(again.block.yaw, r.block.yaw))).toBeLessThanOrEqual(1e-9);
  });

  it('finishes within the interactive budget', () => {
    const t0 = performance.now();
    proposeBlockAlignment(c.input, draft, block, c.members);
    expect(performance.now() - t0).toBeLessThan(perfBudget(1500));
  });
});

// ───────────────────────── (b) rotated home frames ─────────────────────────

describe('proposeBlockAlignment: the answer does not depend on the home frame', () => {
  const base = makeCase();
  const baseState = clientState(base, offBy(base, ERR.phi, ERR.sx, ERR.sz));
  const baseR = proposeBlockAlignment(base.input, baseState.draft, baseState.block, base.members);
  const FRAMES: Motion[] = [
    { theta: deg(90), tx: 0, tz: 0 },
    { theta: deg(30), tx: 12.5, tz: -7 },
    { theta: deg(-75), tx: -40, tz: 33 },
    { theta: deg(137), tx: 3, tz: 250 },
    { theta: deg(180), tx: 0.3, tz: 0.4 },
    { theta: deg(-20), tx: 1000, tz: -1000 },
    { theta: deg(260), tx: -6, tz: 9 },
  ];
  it('the base case moves', () => expect(baseR.kind).toBe('MOVED'));
  for (const frame of FRAMES) {
    it(`frame turned ${Math.round((frame.theta * 180) / Math.PI)} degrees, shifted (${frame.tx}, ${frame.tz})`, () => {
      const c = makeCase({ frame });
      const { draft, block } = clientState(c, offBy(c, ERR.phi, ERR.sx, ERR.sz));
      const r = proposeBlockAlignment(c.input, draft, block, c.members);
      expect(r.kind).toBe('MOVED');
      if (r.kind !== 'MOVED' || baseR.kind !== 'MOVED') return;
      expect(r.summary.moves.map((m) => m.spaceId)).toEqual(A_IDS);
      expect(r.summary.fixedSpaceIds).toEqual(['p1', 'p2']);
      for (const id of A_IDS) expect(near(poseAfter(c, id, r.block), r.proposed[id]!), id).toBe(true);
      expect(inBand(c, blockDraft(c.members, r.block))).toMatchObject({ crossings: 0, outside: 0 });
      // the same motion as in the base frame, carried into this frame (to the 1e-4 / 1e-5 of the frame test of the engine)
      for (const id of A_IDS) {
        const want = moveBy(poseAfter(base, id, baseR.block), frame), got = poseAfter(c, id, r.block);
        expect(Math.hypot(got.x - want.x, got.z - want.z), `${id} position`).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(angleDiff(got.rotationY, want.rotationY)), `${id} angle`).toBeLessThanOrEqual(1e-5);
      }
    });
  }
});

// ───────────────────────── (c) two levels, a balcony, one room ─────────────────────────

describe('proposeBlockAlignment: block shapes', () => {
  it('a block over two levels aligns to the pinned rooms of its other level (no anchor on the level it is alone on)', () => {
    const c = makeCase({ levelOf: { n3: 'L1' } });
    const { draft, block } = clientState(c, offBy(c, ERR.phi, ERR.sx, ERR.sz));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    expect(r.kind).toBe('MOVED');
    if (r.kind !== 'MOVED') return;
    expect(r.summary.moves.map((m) => m.spaceId)).toEqual(A_IDS); // n3 on L1 moves with the others
    expect(r.summary.fixedSpaceIds).toEqual(['p1']);
    for (const id of A_IDS) expect(near(poseAfter(c, id, r.block), r.proposed[id]!), id).toBe(true);
    expect(Math.abs(r.delta.dRotation)).toBeGreaterThan(deg(0.1));
  });

  it('a block with a balcony member carries the balcony with the same rigid motion', () => {
    const ids = [...A_IDS, 'bal'];
    const c = makeCase({ ids });
    const { draft, block } = clientState(c, offBy(c, ERR.phi, ERR.sx, ERR.sz));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    expect(r.kind).toBe('MOVED');
    if (r.kind !== 'MOVED') return;
    expect(r.summary.moves.map((m) => m.spaceId)).toEqual(['bal', ...A_IDS]);
    expect(Object.keys(r.proposed).sort()).toEqual(['bal', ...A_IDS].sort());
    for (const id of ids) expect(near(poseAfter(c, id, r.block), r.proposed[id]!), id).toBe(true);
    // the balcony turns like the rooms: relative pose to n2 kept
    const rel = (b: BlockPose) => {
      const a = poseAfter(c, 'n2', b), d = poseAfter(c, 'bal', b);
      const [x, z] = rotateY([d.x - a.x, d.z - a.z], -a.rotationY);
      return [x, z];
    };
    expect(Math.hypot(rel(block)[0]! - rel(r.block)[0]!, rel(block)[1]! - rel(r.block)[1]!)).toBeLessThanOrEqual(1e-9);
  });

  it('a block of one room aligns alone against the home', () => {
    const c = makeCase({ ids: ['n1'] });
    const { draft, block } = clientState(c, offBy(c, deg(0.8), -0.03, 0.02));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    expect(r.kind).toBe('MOVED');
    if (r.kind !== 'MOVED') return;
    expect(near(poseAfter(c, 'n1', r.block), r.proposed.n1!)).toBe(true);
    expect(r.summary.fixedSpaceIds).toEqual(['p1']);
  });
});

// ───────────────────────── (d) nothing to move ─────────────────────────

describe('proposeBlockAlignment: nothing is proposed', () => {
  it('a block at the place the UI starts it (1 m beside the placed bounds) has no shared wall or door with the home', () => {
    const c = makeCase();
    const draft = startDraft(c);
    const r = proposeBlockAlignment(c.input, draft, poseOfDraft(c.members, draft), c.members);
    expect(r).toMatchObject({ kind: 'NONE', reason: 'NOTHING_TO_ALIGN' });
  });

  it('a home with no placed room on the block levels has nothing to line up with', () => {
    const c = makeCase({ noHome: true });
    const r = proposeBlockAlignment(c.input, startDraft(c), blockStartPoseOf(c), c.members);
    expect(r).toMatchObject({ kind: 'NONE', reason: 'NOTHING_TO_ALIGN' });
  });

  it('a block already in the band is ALREADY_ALIGNED and keeps its summary (no moves)', () => {
    const c = makeCase();
    const { draft, block } = clientState(c, offBy(c, ERR.phi, ERR.sx, ERR.sz));
    const first = proposeBlockAlignment(c.input, draft, block, c.members);
    if (first.kind !== 'MOVED') throw new Error('not moved');
    const r = proposeBlockAlignment(c.input, blockDraft(c.members, first.block), first.block, c.members);
    expect(r).toMatchObject({ kind: 'NONE', reason: 'ALREADY_ALIGNED' });
    expect(r.kind === 'NONE' && r.summary).toMatchObject({ moves: [], big: false, residual: [], before: { crossings: 0, flagged: 0 }, after: { crossings: 0, flagged: 0 } });
  });

  it('a block that needs more than the turn limit is LIMIT and is never half applied', () => {
    const c = makeCase({ ids: ['n1', 'n2'] });
    const { draft, block } = clientState(c, offBy(c, deg(4.5), -0.02, 0));
    const r = proposeBlockAlignment(c.input, draft, block, c.members, { maxRotationDeg: 1 });
    expect(r).toMatchObject({ kind: 'NONE', reason: 'LIMIT' });
    expect(r.kind === 'NONE' && r.summary?.residual.map((x) => x.reason)).toContain('LIMIT');
  });

  it('members that are not in the home are NO_MEMBERS', () => {
    const c = makeCase();
    expect(proposeBlockAlignment(c.input, {}, { dx: 0, dz: 0, yaw: 0 }, [{ id: 'ghost', pose: { x: 0, z: 0, rotationY: 0 } }])).toEqual({ kind: 'NONE', reason: 'NO_MEMBERS' });
    expect(proposeBlockAlignment(c.input, {}, { dx: 0, dz: 0, yaw: 0 }, [])).toEqual({ kind: 'NONE', reason: 'NO_MEMBERS' });
    // a block pose that is not a number cannot place the members: no usable block
    expect(proposeBlockAlignment(c.input, {}, { dx: Number.NaN, dz: 0, yaw: 0 }, c.members)).toEqual({ kind: 'NONE', reason: 'NO_MEMBERS' });
  });
});

const blockStartPoseOf = (c: Case) => poseOfDraft(c.members, startDraft(c));

describe('proposeBlockAlignment: residuals when nothing moves', () => {
  it('a block 40 cm off a wall is not "nothing to do": ALREADY_ALIGNED keeps the THICK residual lines and the counts', () => {
    const c = makeCase();
    const { draft, block } = clientState(c, offBy(c, 0, 0.29, 0));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    expect(r).toMatchObject({ kind: 'NONE', reason: 'ALREADY_ALIGNED' });
    if (r.kind !== 'NONE' || !r.summary) throw new Error('no summary');
    expect(r.summary.residual.map((x) => x.reason)).toContain('THICK');
    expect(r.summary.residual.every((x) => x.spaceIds.some((id) => A_IDS.includes(id)))).toBe(true);
    expect(r.summary.before).toEqual(r.summary.after);
    expect(r.summary.moves).toEqual([]);
  });

  it('a block dropped inside old rooms is OVERLAPS (not "already aligned"), with the NESTED residuals and the overlap count', () => {
    const c = makeCase();
    const { draft, block } = clientState(c, offBy(c, 0, -6, 0.5));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    expect(r).toMatchObject({ kind: 'NONE', reason: 'OVERLAPS' });
    if (r.kind !== 'NONE' || !r.summary) throw new Error('no summary');
    expect(r.summary.residual.map((x) => x.reason)).toContain('NESTED');
    expect(r.summary.after.overlaps).toBeGreaterThan(0);
    expect(r.summary.after.crossings).toBeGreaterThan(0);
  });

  it('a room dropped on two old rooms with no wall or door pair is OVERLAPS (not "no shared wall or door") and keeps the count 2', () => {
    const c = makeCase({ ids: ['n2'] });
    const { draft, block } = clientState(c, offBy(c, 0, -14, 2.5));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    expect(r).toMatchObject({ kind: 'NONE', reason: 'OVERLAPS' });
    if (r.kind !== 'NONE' || !r.summary) throw new Error('no summary');
    expect(r.summary.after.overlaps).toBe(2);
    expect(r.summary.residual.map((x) => x.reason)).toEqual(['NESTED', 'NESTED']);
  });
});

describe('proposeBlockAlignment: fixedSpaceIds lists only the old rooms that share a pair with the block', () => {
  it('a block far from most of the home lists only the rooms it overlaps', () => {
    const c = makeCase({ ids: ['n2'] });
    const { draft, block } = clientState(c, offBy(c, 0, -14, 2.5));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    if (r.kind !== 'NONE' || !r.summary) throw new Error('no summary');
    const hit = new Set(r.summary.residual.flatMap((x) => x.spaceIds).filter((id) => HOME_IDS.includes(id)));
    expect(r.summary.fixedSpaceIds).toEqual([...hit].sort());
    expect(r.summary.fixedSpaceIds.length).toBeLessThan(HOME_IDS.length);
  });

  it('the placed block lists the rooms next to it, not the whole home', () => {
    const c = makeCase();
    const { draft, block } = clientState(c, offBy(c, ERR.phi, ERR.sx, ERR.sz));
    const r = proposeBlockAlignment(c.input, draft, block, c.members);
    if (r.kind !== 'MOVED') throw new Error('not moved');
    expect(r.summary.fixedSpaceIds).toEqual(['p1', 'p2']);
  });
});
