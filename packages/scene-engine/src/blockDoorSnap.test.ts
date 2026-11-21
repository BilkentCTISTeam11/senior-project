import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import {
  BLOCK_DOOR_AMBIGUOUS_AREA,
  blockDoorResidual,
  blockDoorSnap,
  DOOR_MATCH,
  WIDTH_MISMATCH,
  type BlockDoorSnapInput,
} from './blockDoorSnap';
import { blockDraft, blockMemberPose, rotateBlockAbout, translateBlock, type BlockMember, type BlockPose } from './placementBlock';
import { PLACEMENT_ALIGN_BAND_MIN } from './placementAlign';
import { placementToHome } from './placementDraft';
import { polygonIntersectionArea } from './stairOverlap';
import {
  angleDiff, door, homeSpace, lcg, LEVELS, oldSpaces, rect, room, sessionMembers, structureDoor, TRUE_BLOCK, TRUE_HOME, wallStructure,
} from './placementBlockTestKit';

const deg = (d: number) => (d * Math.PI) / 180;
const input = (over: Partial<BlockDoorSnapInput> = {}): BlockDoorSnapInput => ({
  levels: LEVELS, placed: oldSpaces(), oldSpaceId: 'o1', oldDoorId: 'od', members: sessionMembers(), newSpaceId: 'n1', newDoorId: 'nd', ...over,
});
const polyOf = (m: BlockMember, block: BlockPose): Vec2[] => m.room.floorPolygon.map((p) => placementToHome(blockMemberPose(m.pose, block), p));
const O1: Vec2[] = rect(5, 4);
const overlapWithO1 = (m: BlockMember, block: BlockPose) => polygonIntersectionArea(polyOf(m, block), O1);

describe('constants moved from the phone (D13)', () => {
  it('keep the phone values', () => {
    expect(DOOR_MATCH).toEqual({ level: 0.5, parallel: 0.9, centre: 0.6, tangential: 0.35, stairNearest: 1 });
    expect(WIDTH_MISMATCH).toBe(0.15);
  });
});

describe('blockDoorSnap: an exact door pair', () => {
  it('lands the block on the truth: door centres 0.11 m apart across the wall, walls parallel (1e-9)', () => {
    const r = blockDoorSnap(input());
    expect(r.reason).toBe('OK');
    expect(r.candidates).toHaveLength(1);
    const block = r.block!;
    expect(block.dx).toBeCloseTo(TRUE_BLOCK.dx, 9);
    expect(block.dz).toBeCloseTo(TRUE_BLOCK.dz, 9);
    expect(Math.abs(angleDiff(block.yaw, TRUE_BLOCK.yaw))).toBeLessThan(1e-9);
    const members = sessionMembers();
    const draft = blockDraft(members, block);
    for (const id of ['n1', 'n2', 'n3'] as const) {
      expect(draft[id]!.x).toBeCloseTo(TRUE_HOME[id].x, 9);
      expect(draft[id]!.z).toBeCloseTo(TRUE_HOME[id].z, 9);
      expect(Math.abs(angleDiff(draft[id]!.rotationY, TRUE_HOME[id].rotationY))).toBeLessThan(1e-9);
    }
    expect(r.widthDelta).toBeCloseTo(0, 12);
    expect(r.offsetAlong).toBeCloseTo(0, 9);
    expect(r.gapAcross).toBeCloseTo(PLACEMENT_ALIGN_BAND_MIN, 9);
    expect(PLACEMENT_ALIGN_BAND_MIN).toBe(0.11);
    // independent geometric check
    const res = blockDoorResidual(input(), block)!;
    expect(res.along).toBeCloseTo(0, 9);
    expect(res.across).toBeCloseTo(0.11, 9);
    expect(res.angleDeg).toBeLessThan(1e-6);
    expect(res.widthDelta).toBeCloseTo(0, 12);
  });

  it('recovers the truth whatever the session frame is (random true block poses)', () => {
    const rnd = lcg(42);
    for (let i = 0; i < 40; i++) {
      const truth: BlockPose = { dx: (rnd() - 0.5) * 30, dz: (rnd() - 0.5) * 30, yaw: (rnd() - 0.5) * 2 * Math.PI };
      const r = blockDoorSnap(input({ members: sessionMembers(truth) }));
      expect(r.reason).toBe('OK');
      expect(r.block!.dx).toBeCloseTo(truth.dx, 8);
      expect(r.block!.dz).toBeCloseTo(truth.dz, 8);
      expect(Math.abs(angleDiff(r.block!.yaw, truth.yaw))).toBeLessThan(1e-9);
    }
  });

  it('rejects the wrong-way candidate: the new room goes to the other side of the old wall, never into the old room', () => {
    const members = sessionMembers();
    const n1 = members[0]!;
    const r = blockDoorSnap(input());
    expect(overlapWithO1(n1, r.block!)).toBeLessThan(1e-9);
    // the 180 degree alternative (the new room turned half a turn about the door centre) is the one that sits inside the old room
    const wrong = rotateBlockAbout(r.block!, [5.11, 1.95], Math.PI);
    expect(overlapWithO1(n1, wrong)).toBeGreaterThan(5);
    expect(r.candidates.map((c) => c.block)).not.toContainEqual(wrong);
    const home = blockMemberPose(n1.pose, r.block!);
    const centroid = placementToHome(home, [2, 1.5]);
    expect(centroid[0]).toBeGreaterThan(5.11); // beyond the old right wall
  });
});

describe('blockDoorSnap: gates', () => {
  const withNewDoor = (width: number): BlockMember[] =>
    sessionMembers().map((m) => (m.id === 'n1' ? { ...m, room: room({ floorPolygon: rect(4, 3), openings: [door('nd', 3, 0.55, width)] }) } : m));

  it('a width mismatch above 0.15 m gives no snap; one within it snaps and reports the difference', () => {
    const bad = blockDoorSnap(input({ members: withNewDoor(1.2) }));
    expect(bad.reason).toBe('WIDTH');
    expect(bad.block).toBeNull();
    expect(bad.candidates).toEqual([]);
    expect(bad.widthDelta).toBeCloseTo(0.3, 9);
    const ok = blockDoorSnap(input({ members: withNewDoor(1.04) }));
    expect(ok.reason).toBe('OK');
    expect(ok.widthDelta).toBeCloseTo(0.14, 9);
  });

  it('a level mismatch gives no snap (floor heights: level elevation + space elevation, within 0.5 m)', () => {
    const upstairs = sessionMembers().map((m) => ({ ...m, levelId: 'L1' }));
    const r = blockDoorSnap(input({ members: upstairs }));
    expect(r.reason).toBe('LEVEL');
    expect(r.block).toBeNull();
    const lifted = (e: number) => sessionMembers().map((m) => ({ ...m, elevation: e }));
    expect(blockDoorSnap(input({ members: lifted(0.4) })).reason).toBe('OK');
    expect(blockDoorSnap(input({ members: lifted(0.6) })).reason).toBe('LEVEL');
    // the old room's own floor offset counts as well
    const oldRaised = oldSpaces().map((s) => (s.id === 'o1' ? { ...s, elevation: 0.7 } : s));
    expect(blockDoorSnap(input({ placed: oldRaised })).reason).toBe('LEVEL');
  });

  it('unknown spaces or doors, an invalid or degenerate room give NO_MATCH', () => {
    expect(blockDoorSnap(input({ oldDoorId: 'nope' })).reason).toBe('NO_MATCH');
    expect(blockDoorSnap(input({ newDoorId: 'nope' })).reason).toBe('NO_MATCH');
    expect(blockDoorSnap(input({ oldSpaceId: 'zzz' })).reason).toBe('NO_MATCH');
    expect(blockDoorSnap(input({ newSpaceId: 'zzz' })).reason).toBe('NO_MATCH');
    const flat = sessionMembers().map((m) => (m.id === 'n1' ? { ...m, room: { ...m.room, floorPolygon: [[0, 0], [4, 0]] as Vec2[] } } : m));
    expect(blockDoorSnap(input({ members: flat })).reason).toBe('NO_MATCH');
    const invalid = sessionMembers().map((m) => (m.id === 'n1' ? { ...m, room: { ...m.room, invalid: true } } : m));
    expect(blockDoorSnap(input({ members: invalid })).reason).toBe('NO_MATCH');
    const unplacedOld = oldSpaces().map((s) => (s.id === 'o1' ? { ...s, placed: false } : s));
    expect(blockDoorSnap(input({ placed: unplacedOld })).reason).toBe('NO_MATCH');
  });

  it('a clockwise polygon resolves the same sides (the inward normal follows the winding)', () => {
    const cw = oldSpaces().map((s) => (s.id === 'o1'
      ? { ...s, room: { ...s.room, floorPolygon: [[0, 0], [0, 4], [5, 4], [5, 0]] as Vec2[], openings: [door('od', 2, 1.5)] } }
      : s)); // edge 2 is (5,4)->(5,0): same wall, other direction; offset 1.5 + 0.45 from z=4 -> z=2.05 ... centre z = 4 - 1.95 = 2.05
    const r = blockDoorSnap(input({ placed: cw }));
    expect(r.reason).toBe('OK');
    expect(overlapWithO1(sessionMembers()[0]!, r.block!)).toBeLessThan(1e-9);
    expect(r.offsetAlong).toBeCloseTo(0, 9);
    // the old door centre is now at z = 2.05 (0.1 m lower than the counter-clockwise fixture): n1 follows it
    const home = blockMemberPose(sessionMembers()[0]!.pose, r.block!);
    expect(home.x).toBeCloseTo(TRUE_HOME.n1.x, 9);
    expect(home.z).toBeCloseTo(TRUE_HOME.n1.z + 0.1, 9);
  });
});

describe('blockDoorSnap: structure openings have no side', () => {
  const only = (room1: ReturnType<typeof room>): BlockMember[] => [{ id: 'n1', levelId: 'L0', elevation: 0, pose: { x: 1.5, z: -2, rotationY: 0.4 }, room: room1 }];

  it('a new structure opening gives two candidates (a half turn apart), ordered by the least overlap with the old rooms', () => {
    // wall at local x = 1 of a 4 x 3 room, door in its middle at (1, 1.5): one half turn puts 3 m of the room beyond the old wall, the other 1 m
    const n = room({ floorPolygon: rect(4, 3), structures: [wallStructure('nw', 1, 1.5, 2.4, Math.PI / 2)], structureOpenings: [structureDoor('nd', 'nw', 0.75)] });
    const members = only(n);
    const r = blockDoorSnap(input({ members }));
    expect(r.reason).toBe('OK');
    expect(r.candidates).toHaveLength(2);
    const [first, second] = r.candidates;
    expect(first!.overlap).toBeCloseTo(0.89 * 3, 9);
    expect(second!.overlap).toBeCloseTo(2.89 * 3, 9);
    expect(r.block).toEqual(first!.block);
    expect(Math.abs(angleDiff(first!.block.yaw - second!.block.yaw, Math.PI))).toBeLessThan(1e-9);
    for (const c of r.candidates) {
      // the door centre is on the same normal, 0.11 m across
      const centre = placementToHome(blockMemberPose(members[0]!.pose, c.block), [1, 1.5]);
      expect(centre[0]).toBeCloseTo(5.11, 9);
      expect(centre[1]).toBeCloseTo(1.95, 9);
      expect(c.offsetAlong).toBeCloseTo(0, 9);
      expect(c.gapAcross).toBeCloseTo(0.11, 9);
    }
  });

  it('two candidates with the same overlap are AMBIGUOUS: the caller asks, the first is still offered', () => {
    const n = room({ floorPolygon: rect(4, 3), structures: [wallStructure('nw', 2, 1.5, 2.4, Math.PI / 2)], structureOpenings: [structureDoor('nd', 'nw', 0.75)] });
    const r = blockDoorSnap(input({ members: only(n) }));
    expect(r.reason).toBe('AMBIGUOUS');
    expect(r.candidates).toHaveLength(2);
    expect(Math.abs(r.candidates[0]!.overlap - r.candidates[1]!.overlap)).toBeLessThanOrEqual(BLOCK_DOOR_AMBIGUOUS_AREA);
    expect(r.block).toEqual(r.candidates[0]!.block);
  });

  it('an old structure opening with a new edge door: the new room may go to either side of the old wall, least overlap first', () => {
    const o1s = homeSpace('o1', { x: 0, z: 0, rotationY: 0 }, room({
      floorPolygon: rect(5, 4), structures: [wallStructure('ow', 3.5, 2, 2.4, Math.PI / 2)], structureOpenings: [structureDoor('od', 'ow', 0.75)],
    }));
    const placed = [o1s, ...oldSpaces().filter((s) => s.id !== 'o1')];
    const r = blockDoorSnap(input({ placed, members: sessionMembers().filter((m) => m.id === 'n1') })); // n1 alone: the ranking sums the whole block
    expect(r.reason).toBe('OK');
    expect(r.candidates).toHaveLength(2);
    expect(r.candidates[0]!.overlap).toBeCloseTo(1.39 * 3, 9); // the room goes right of the old wall: 1.39 m of it inside the old room
    expect(r.candidates[1]!.overlap).toBeCloseTo(3.39 * 3, 9);
    expect(Math.abs(angleDiff(r.candidates[0]!.block.yaw - r.candidates[1]!.block.yaw, Math.PI))).toBeLessThan(1e-9);
  });
});

describe('blockDoorSnap: determinism and the residual', () => {
  it('does not depend on the order of the members or of the placed rooms, and repeats exactly', () => {
    const a = blockDoorSnap(input());
    const b = blockDoorSnap(input({ members: [...sessionMembers()].reverse(), placed: [...oldSpaces()].reverse() }));
    expect(b).toEqual(a);
    expect(blockDoorSnap(input())).toEqual(a);
    const n = room({ floorPolygon: rect(4, 3), structures: [wallStructure('nw', 1, 1.5, 2.4, Math.PI / 2)], structureOpenings: [structureDoor('nd', 'nw', 0.75)] });
    const s = blockDoorSnap(input({ members: [{ id: 'n1', levelId: 'L0', elevation: 0, pose: { x: 1.5, z: -2, rotationY: 0.4 }, room: n }] }));
    expect(blockDoorSnap(input({ members: [{ id: 'n1', levelId: 'L0', elevation: 0, pose: { x: 1.5, z: -2, rotationY: 0.4 }, room: n }] }))).toEqual(s);
  });

  it('blockDoorResidual measures a block pose that was moved after the snap (a refinement or a hand nudge)', () => {
    const snapped = blockDoorSnap(input()).block!;
    // 2 cm along the old wall (z), a 3 degree turn about the new room's origin
    const members = sessionMembers();
    const origin: Vec2 = [blockMemberPose(members[0]!.pose, snapped).x, blockMemberPose(members[0]!.pose, snapped).z];
    const moved = rotateBlockAbout(translateBlock(snapped, 0, 0.02), origin, deg(3));
    const res = blockDoorResidual(input(), moved)!;
    expect(res.angleDeg).toBeCloseTo(3, 6);
    expect(Math.hypot(res.along, res.across - 0.11)).toBeLessThanOrEqual(DOOR_MATCH.tangential);
    expect(res.along).not.toBeCloseTo(0, 3);
    expect(blockDoorResidual(input({ newDoorId: 'nope' }), snapped)).toBeNull();
  });

  it('keeps the session frame out of it: a different true block pose gives the same home placement', () => {
    const t2: BlockPose = { dx: 11.5, dz: -4.25, yaw: -2.2 };
    const a = blockDraft(sessionMembers(), blockDoorSnap(input()).block!);
    const b = blockDraft(sessionMembers(t2), blockDoorSnap(input({ members: sessionMembers(t2) })).block!);
    for (const id of ['n1', 'n2', 'n3'] as const) {
      expect(a[id]!.x).toBeCloseTo(b[id]!.x, 8);
      expect(a[id]!.z).toBeCloseTo(b[id]!.z, 8);
      expect(Math.abs(angleDiff(a[id]!.rotationY, b[id]!.rotationY))).toBeLessThan(1e-8);
    }
  });
});

describe('blockDoorSnap: a scan that is a little off inside the session', () => {
  it('the anchor lands exactly on the door pair; a member 4 m away is off by the session error only, within DOOR_MATCH.tangential', () => {
    // Noise model, fixed before running: the anchor n1 (the member with the door) has a session pose that is 2 cm off in x and 3 degrees
    // off in rotation against the others. The snap trusts the door pair, so n1 lands exactly and n2 (4.11 m from n1's origin) inherits
    // the error: at most 0.02 + 4.11 x sin(3 degrees) = 0.235 m.
    const members = sessionMembers().map((m) => (m.id === 'n1'
      ? { ...m, pose: { ...m.pose, x: m.pose.x + 0.02, rotationY: m.pose.rotationY + deg(3) } }
      : m));
    const r = blockDoorSnap(input({ members }));
    expect(r.reason).toBe('OK');
    const n1 = blockMemberPose(members[0]!.pose, r.block!);
    expect(n1.x).toBeCloseTo(TRUE_HOME.n1.x, 9);
    expect(n1.z).toBeCloseTo(TRUE_HOME.n1.z, 9);
    const res = blockDoorResidual(input({ members }), r.block!)!;
    expect(Math.hypot(res.along, res.across - 0.11)).toBeLessThan(1e-9);
    const draft = blockDraft(members, r.block!);
    const off = Math.hypot(draft.n2!.x - TRUE_HOME.n2.x, draft.n2!.z - TRUE_HOME.n2.z);
    expect(off).toBeLessThanOrEqual(0.02 + 4.11 * Math.sin(deg(3)) + 1e-9);
    expect(off).toBeLessThanOrEqual(DOOR_MATCH.tangential);
  });
});
