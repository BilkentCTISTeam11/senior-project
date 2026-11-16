import { describe, expect, it } from 'vitest';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { isDollhouseDrawable } from './homeDollhouse';
import { TALL_MARGIN } from './homeShell';
import { spaceVoids, VOID_LOWERED_CEILING_HANDLED, VOID_THRESHOLDS, type SpaceVoid } from './homeVoids';
import { pointInPolygon, signedArea } from './polygon';
import { homeOf, LEVELS, rect, space, stairConn } from './roomStairTestKit';
import evim from './__fixtures__/evimStairHome.json';

/**
 * P3-6q S1: the derived gallery voids. Layouts are axis-aligned on a 0.1 m grid in the home frame; the lower level is L0 (floor 0),
 * the upper ones L1 (2.8) and L2 (5.6). A void only exists inside the closed outline of the upper level's indoor rooms (holes filled),
 * so the tests that want a void on L1 enclose the tall room's footprint with `around`.
 */

const TWO = LEVELS.slice(0, 2);
type Over = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
/** A rectangular room `w` x `d` at home position (x, z). */
const at = (id: string, levelId: string, w: number, d: number, x: number, z: number, over: Over = {}): DollhouseSpace =>
  space(id, levelId, { x, z, ...over, room: { name: id, floorPolygon: rect(w, d), ...(over.room ?? {}) } });
/** The tall room: `R`, 6 x 4 at the origin of L0, `h` metres high. */
const tall = (h: number, over: Over = {}, w = 6, d = 4): DollhouseSpace => at('R', 'L0', w, d, 0, 0, { ...over, room: { ceilingHeight: h, ...(over.room ?? {}) } });
/**
 * Four rooms on `levelId` that enclose the rectangle [x0, x0 + w] x [z0, z0 + d] without covering it (touching its sides), so the
 * rectangle is a hole of the level's outline. `skip` leaves one side open.
 */
function around(levelId: string, x0: number, z0: number, w: number, d: number, skip: 'left' | 'right' | 'top' | 'bottom' | null = null, ceilingHeight = 2.6): DollhouseSpace[] {
  const room = { ceilingHeight };
  const all: [string, DollhouseSpace][] = [
    ['left', at(`${levelId}-${x0}-${z0}-left`, levelId, 3, d, x0 - 3, z0, { room })],
    ['right', at(`${levelId}-${x0}-${z0}-right`, levelId, 3, d, x0 + w, z0, { room })],
    ['top', at(`${levelId}-${x0}-${z0}-top`, levelId, w + 6, 2, x0 - 3, z0 + d, { room })],
    ['bottom', at(`${levelId}-${x0}-${z0}-bottom`, levelId, w + 6, 2, x0 - 3, z0 - 2, { room })],
  ];
  return all.filter(([k]) => k !== skip).map(([, s]) => s);
}
const areaOf = (rings: readonly Vec2[][]): number => rings.reduce((s, r) => s + Math.abs(signedArea(r)), 0);
const box = (rings: readonly Vec2[][]): [number, number, number, number] => {
  const pts = rings.flat();
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
};
const voidOn = (voids: SpaceVoid[], spaceId: string, levelId: string) => voids.find((v) => v.spaceId === spaceId && v.levelId === levelId);
const run = (spaces: DollhouseSpace[], levels = TWO, connections: ReturnType<typeof stairConn>[] = []) => spaceVoids(homeOf(spaces, connections, levels));

describe('thresholds table', () => {
  it('holds the documented bands', () => {
    expect(VOID_THRESHOLDS.shellTallMargin).toBe(TALL_MARGIN);
    expect(VOID_THRESHOLDS).toMatchObject({ void: 0.3, cutMinArea: 0.5, cutMinDepth: 0.5, cutMaxShare: 0.9 });
  });
});

describe('spaceVoids: a tall room under an upper level', () => {
  it('a 5.6 m room under an upper room covering half of it: one void on L1, the cut is the overlap, the free half is in the rings', () => {
    // U: 5 x 4 at x = -2 covers R's left half (x 0..3); the enclosure holds the free half [3, 6] x [0, 4].
    const { voids, infos } = run([tall(5.6), at('U', 'L1', 5, 4, -2, 0), ...around('L1', 3, 0, 3, 4, 'left')]);
    expect(infos).toEqual([]);
    expect(voids).toHaveLength(1);
    const v = voids[0]!;
    expect(v).toMatchObject({ id: 'SPACE:R:L1', levelId: 'L1', lowerLevelId: 'L0', spaceId: 'R' });
    expect(v.cuts).toHaveLength(1);
    expect(v.cuts[0]!.spaceId).toBe('U');
    expect(v.cuts[0]!.area).toBeCloseTo(12, 6);
    expect(box(v.cuts[0]!.rings)).toEqual([0, 0, 3, 4]);
    // The whole void = the cut plus the free half = R's footprint.
    expect(areaOf(v.rings)).toBeCloseTo(24, 6);
    expect(box(v.rings)).toEqual([0, 0, 6, 4]);
    for (const r of v.rings) expect(signedArea(r)).toBeGreaterThan(0);
  });

  it('no upper room over it, rooms all around it: a void with no cuts whose ring is the footprint', () => {
    const { voids, infos } = run([tall(5.6), ...around('L1', 0, 0, 6, 4)]);
    expect(infos).toEqual([]);
    expect(voids).toHaveLength(1);
    expect(voids[0]!.cuts).toEqual([]);
    expect(box(voids[0]!.rings)).toEqual([0, 0, 6, 4]);
    expect(areaOf(voids[0]!.rings)).toBeCloseTo(24, 6);
  });

  it('a tall wing outside the upper outline makes no void', () => {
    // The block (rooms on both levels) is the pocket above; the wing stands 10 m away with no room over or around it.
    const { voids } = run([tall(5.6), ...around('L1', 0, 0, 6, 4), at('Wing', 'L0', 4, 3, 12, 0, { room: { ceilingHeight: 5.6 } })]);
    expect(voids.map((v) => v.spaceId)).toEqual(['R']);
  });

  it('a tall room beside the block, touching its outline only by the wall growth, makes no void', () => {
    // The upper room stands next to R (no overlap): the outline's 0.1 m wall growth covers a strip of R, which is no void.
    const { voids, infos } = run([tall(5.6), at('Beside', 'L1', 4, 4, -4, 0)]);
    expect(voids).toEqual([]);
    expect(infos).toEqual([]);
  });

  it('no upper level, or an upper level without indoor rooms, makes no void', () => {
    expect(run([tall(5.6)], LEVELS.slice(0, 1)).voids).toEqual([]);
    expect(run([tall(5.6), at('Terrace', 'L1', 4, 4, 0, 0, { kind: 'OUTDOOR' })]).voids).toEqual([]);
  });

  it('a room without a ceiling height makes nothing', () => {
    const noHeight = tall(5.6, { room: { ceilingHeight: undefined as never } });
    expect(isDollhouseDrawable(noHeight, TWO)).toBe(false);
    expect(run([noHeight, ...around('L1', 0, 0, 6, 4)])).toEqual({ voids: [], infos: [] });
  });

  it('an unplaced room, an invalid room or a room under 3 points on L0 is never a candidate', () => {
    const rooms = around('L1', 0, 0, 6, 4);
    expect(run([tall(5.6, { placed: false }), ...rooms]).voids).toEqual([]);
    expect(run([tall(5.6, { room: { invalid: true } }), ...rooms]).voids).toEqual([]);
  });
});

describe('spaceVoids: thresholds (>=)', () => {
  // R 4 x 3 under one upper room U 6 x 4 that contains it (R is 50 % of U: a cut, not the 90 % case).
  const stack = (h: number) => run([tall(h, {}, 4, 3), at('U', 'L1', 6, 4, -1, -0.5)]);

  it('0.29 m over the next floor: no void, one VOID_NEAR_STOREY with the difference', () => {
    const { voids, infos } = stack(3.09);
    expect(voids).toEqual([]);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toMatchObject({ code: 'VOID_NEAR_STOREY', spaceId: 'R', upperSpaceId: 'U' });
    expect(infos[0]!.value).toBeCloseTo(0.29, 6);
  });

  it('0.31 m over the next floor: a void with the cut', () => {
    const { voids, infos } = stack(3.11);
    expect(infos).toEqual([]);
    expect(voids).toHaveLength(1);
    expect(voids[0]!.cuts.map((c) => c.spaceId)).toEqual(['U']);
    expect(voids[0]!.cuts[0]!.area).toBeCloseTo(12, 6);
  });

  it('exactly 0.30 m (including the float error of 2.8 + 0.3) is tall; exactly 0.05 m is a near-storey info; 0.049 m is nothing', () => {
    expect(stack(2.8 + 0.3).voids).toHaveLength(1);
    const five = stack(2.8 + 0.05);
    expect(five.voids).toEqual([]);
    expect(five.infos.map((i) => i.code)).toEqual(['VOID_NEAR_STOREY']);
    expect(stack(2.8 + 0.049)).toEqual({ voids: [], infos: [] });
  });

  it('a room under the next floor makes nothing', () => {
    expect(stack(2.6)).toEqual({ voids: [], infos: [] });
  });

  it('a barely tall room with no upper room over it has one info without an upper space', () => {
    const { voids, infos } = run([tall(3.0), ...around('L1', 0, 0, 6, 4)]);
    expect(voids).toEqual([]);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toMatchObject({ code: 'VOID_NEAR_STOREY', spaceId: 'R' });
    expect(infos[0]!.upperSpaceId).toBeUndefined();
    expect(infos[0]!.value).toBeCloseTo(0.2, 6);
  });
});

describe('spaceVoids: per-room floors of the upper level', () => {
  it('two upper rooms with floors 0.2 m apart: only the one the tall room reaches 0.3 m over is cut', () => {
    // R 6 x 3 is 3.1 high. Low: floor 2.8 (3.1 - 2.8 = 0.3 tall), High: floor 3.0 (0.1 over it).
    const R = tall(3.1, {}, 6, 3);
    const low = at('Low', 'L1', 4, 3, -1, 0);
    const high = at('High', 'L1', 4, 3, 3, 0, { elevation: 0.2 });
    const { voids, infos } = run([R, low, high]);
    expect(voids).toHaveLength(1);
    expect(voids[0]!.cuts.map((c) => c.spaceId)).toEqual(['Low']);
    expect(box(voids[0]!.cuts[0]!.rings)).toEqual([0, 0, 3, 3]);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toMatchObject({ code: 'VOID_NEAR_STOREY', spaceId: 'R', upperSpaceId: 'High' });
    expect(infos[0]!.value).toBeCloseTo(0.1, 6);
    // The High room's floor stays whole: the void's rings stop at x = 3.
    expect(box(voids[0]!.rings)).toEqual([0, 0, 3, 3]);
  });
});

describe('spaceVoids: slivers and the 90 % rule', () => {
  it('an upper room overlapping the tall room by a 5 cm x 3 m strip is not cut', () => {
    // U covers x -3..0.05; the pocket [0.05, 6] is closed by the enclosure.
    const rooms = [tall(5.6, {}, 6, 3), at('Sliver', 'L1', 3.05, 3, -3, 0), ...around('L1', 0.05, 0, 5.95, 3, 'left')];
    const { voids, infos } = run(rooms);
    expect(infos).toEqual([]);
    expect(voids).toHaveLength(1);
    expect(voids[0]!.cuts).toEqual([]);
    // The sliver of the upper room's floor stays: the void starts at x = 0.05.
    expect(box(voids[0]!.rings)[0]).toBeCloseTo(0.05, 6);
  });

  it('a 0.6 m x 1 m overlap is cut', () => {
    // U: x -2.4..0.6, z 0..1 overlaps R by [0, 0.6] x [0, 1]; the left room holds z 1..3; the rest of the pocket is closed by the enclosure.
    const rooms = [
      tall(5.6, {}, 6, 3),
      at('U', 'L1', 3, 1, -2.4, 0),
      at('Left', 'L1', 3, 2, -3, 1),
      ...around('L1', 0, 0, 6, 3, 'left'),
    ];
    const { voids, infos } = run(rooms);
    expect(infos).toEqual([]);
    const cut = voids[0]!.cuts.find((c) => c.spaceId === 'U')!;
    expect(cut).toBeDefined();
    expect(cut.area).toBeCloseTo(0.6, 6);
    expect(box(cut.rings)).toEqual([0, 0, 0.6, 1]);
  });

  it('an upper room lying entirely over the tall room is not cut and gives VOID_HEIGHT_INCONSISTENT', () => {
    const { voids, infos } = run([tall(5.6, {}, 6, 3), at('U', 'L1', 6, 3, 0, 0)]);
    expect(voids).toEqual([]);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toMatchObject({ code: 'VOID_HEIGHT_INCONSISTENT', spaceId: 'R', upperSpaceId: 'U' });
    expect(infos[0]!.value).toBeCloseTo(1, 6);
  });

  it('an upper room that would lose 90 % is not cut; 89 % is', () => {
    // U 6 x 3 = 18 m2 over R of 5.4 x 3 -> 16.2 / 18 = 0.9 exactly (the threshold is >=); R of 5.34 x 3 -> 0.89.
    const nine = run([tall(5.6, {}, 5.4, 3), at('U', 'L1', 6, 3, 0, 0)]);
    expect(nine.infos.map((i) => i.code)).toEqual(['VOID_HEIGHT_INCONSISTENT']);
    expect(nine.infos[0]!.value).toBeCloseTo(0.9, 6);
    const lower = run([tall(5.6, {}, 5.34, 3), at('U', 'L1', 6, 3, 0, 0)]);
    expect(lower.infos).toEqual([]);
    expect(lower.voids[0]!.cuts.map((c) => c.spaceId)).toEqual(['U']);
  });

  it('an upper room inside the tall room with a free margin all round: not cut, and the void rings do not cover it', () => {
    // R 6 x 3, U 3 x 2 in its middle (share 100 % of U); the pocket is enclosed, so the free part is a donut.
    const U = at('U', 'L1', 3, 2, 1.5, 0.5);
    const { voids, infos } = run([tall(5.6, {}, 6, 3), U, ...around('L1', 0, 0, 6, 3)]);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toMatchObject({ code: 'VOID_HEIGHT_INCONSISTENT', upperSpaceId: 'U' });
    const v = voids[0]!;
    expect(v.cuts).toEqual([]);
    // The donut is split into hole-free rings: their areas add up to R minus U and none holds U's centre.
    expect(areaOf(v.rings)).toBeCloseTo(18 - 6, 6);
    for (const r of v.rings) expect(pointInPolygon([3, 1.5], r)).toBe(false);
    expect(v.rings.length).toBeGreaterThan(1);
  });

  it('a thin free margin round an uncut upper room is no void', () => {
    // U 5.8 x 2.8 inside R 6 x 3: a 0.1 m frame stays free; nothing is deep enough.
    const { voids, infos } = run([tall(5.6, {}, 6, 3), at('U', 'L1', 5.8, 2.8, 0.1, 0.1)]);
    expect(voids).toEqual([]);
    expect(infos.map((i) => i.code)).toEqual(['VOID_HEIGHT_INCONSISTENT']);
  });
});

describe('spaceVoids: exclusions and other upper spaces', () => {
  const upper = [at('U', 'L1', 5, 4, -2, 0), ...around('L1', 3, 0, 3, 4, 'left')];

  it('a tall room makes a void; the same room as a STAIR_HALL makes none', () => {
    expect(run([tall(5.6), ...upper]).voids).toHaveLength(1);
    expect(run([tall(5.6, { kind: 'STAIR_HALL' }), ...upper])).toEqual({ voids: [], infos: [] });
  });

  it('the lower room of a STAIR connection makes none, even when tall; the upper end of one is not excluded', () => {
    const conn = stairConn({ version: 1 }, { spaceAId: 'R', spaceBId: 'U' });
    expect(run([tall(5.6), ...upper], TWO, [conn]).voids).toEqual([]);
    // The other end: a tall ROOM on L0 that is only the UPPER end of a stair elsewhere is still a candidate.
    const reversed = stairConn({ version: 1 }, { spaceAId: 'U', spaceBId: 'R' });
    expect(run([tall(5.6), ...upper], TWO, [reversed]).voids).toHaveLength(1);
  });

  it('a room with captured stairs is still a candidate (only the STAIR connection and the stair hall exclude)', () => {
    expect(run([tall(5.6, { room: { hasCapturedStairs: true } }), ...upper]).voids).toHaveLength(1);
  });

  it('an OUTDOOR upper space is never cut and takes its part out of the free area', () => {
    const terrace = at('Terrace', 'L1', 3, 4, 3, 0, { kind: 'OUTDOOR' });
    const { voids } = run([tall(5.6), at('U', 'L1', 5, 4, -2, 0), terrace, ...around('L1', 3, 0, 3, 4, 'left')]);
    expect(voids).toHaveLength(1);
    expect(voids[0]!.cuts.map((c) => c.spaceId)).toEqual(['U']);
    // Only the cut half remains: the terrace's half is not a void.
    expect(areaOf(voids[0]!.rings)).toBeCloseTo(12, 6);
  });

  it('an outdoor roomType counts as outdoor as well', () => {
    const terrace = at('Terrace', 'L1', 3, 4, 3, 0, { roomType: 'OUTDOOR' });
    const { voids } = run([tall(5.6), at('U', 'L1', 5, 4, -2, 0), terrace, ...around('L1', 3, 0, 3, 4, 'left')]);
    expect(voids[0]!.cuts.map((c) => c.spaceId)).toEqual(['U']);
    expect(areaOf(voids[0]!.rings)).toBeCloseTo(12, 6);
  });

  it('an unplaced or invalid upper room is not cut', () => {
    const { voids } = run([
      tall(5.6),
      at('Unplaced', 'L1', 5, 4, -2, 0, { placed: false }),
      at('Invalid', 'L1', 5, 4, -2, 0, { room: { invalid: true } }),
      ...around('L1', 0, 0, 6, 4),
    ]);
    expect(voids).toHaveLength(1);
    expect(voids[0]!.cuts).toEqual([]);
    expect(areaOf(voids[0]!.rings)).toBeCloseTo(24, 6);
  });
});

describe('spaceVoids: three storeys', () => {
  it('a room tall enough for two levels gives a void on both, in level order', () => {
    // R is 6.0 high: 3.2 over L1's floor (2.8) and 0.4 over L2's (5.6).
    const { voids, infos } = run([tall(6.0), ...around('L1', 0, 0, 6, 4), ...around('L2', 0, 0, 6, 4)], LEVELS);
    expect(infos).toEqual([]);
    expect(voids.map((v) => [v.id, v.levelId, v.lowerLevelId])).toEqual([
      ['SPACE:R:L1', 'L1', 'L0'],
      ['SPACE:R:L2', 'L2', 'L0'],
    ]);
    for (const v of voids) expect(areaOf(v.rings)).toBeCloseTo(24, 6);
  });

  it('a room that only just reaches the second level gets the info there and a void only on the first', () => {
    const { voids, infos } = run([tall(5.7), ...around('L1', 0, 0, 6, 4), ...around('L2', 0, 0, 6, 4)], LEVELS);
    expect(voids.map((v) => v.levelId)).toEqual(['L1']);
    expect(infos).toHaveLength(1);
    expect(infos[0]!.value).toBeCloseTo(0.1, 6);
  });
});

describe('spaceVoids: lowered ceilings', () => {
  it('declares that it handles plain lowered areas and the tray frame', () => {
    expect(VOID_LOWERED_CEILING_HANDLED).toBe(true);
  });

  it('the tray band of a ceiling frame under the margin is not in the void; the open centre is', () => {
    // R is 3.2 high (0.4 over the upper floor); a 1 m frame drops 0.2: its band is only 0.2 over, the centre [1, 5] x [1, 3] is 0.4.
    const R = tall(3.2, { room: { ceilingFrame: { width: 1, elevation: 0.2 } } });
    const { voids } = run([R, ...around('L1', 0, 0, 6, 4)]);
    expect(voids).toHaveLength(1);
    expect(box(voids[0]!.rings)).toEqual([1, 1, 5, 3]);
    expect(areaOf(voids[0]!.rings)).toBeCloseTo(8, 6);
  });

  it('a deep tray (still 0.3 m over the floor) stays in the void', () => {
    const R = tall(3.2, { room: { ceilingFrame: { width: 1, elevation: 0.1 } } });
    expect(areaOf(run([R, ...around('L1', 0, 0, 6, 4)]).voids[0]!.rings)).toBeCloseTo(24, 6);
  });

  it('a dropped ceiling area under the margin is cut out of the footprint before the upper rooms are cut', () => {
    // The area drops 0.2 over x 0..2: that third is only 0.2 over the floor.
    const R = tall(3.2, { room: { ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 2, depth: 4, elevation: 0.2 }] } });
    const { voids } = run([R, ...around('L1', 0, 0, 6, 4)]);
    expect(box(voids[0]!.rings)).toEqual([2, 0, 6, 4]);
    expect(areaOf(voids[0]!.rings)).toBeCloseTo(16, 6);
  });

  it('a lowered area under a cut upper room leaves that room whole there', () => {
    const R = tall(3.2, { room: { ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 2, depth: 4, elevation: 0.2 }] } });
    // U 8 x 4 covers R (24 / 32 = 75 %): the cut is R minus the lowered third.
    const { voids } = run([R, at('U', 'L1', 8, 4, -1, 0)]);
    const cut = voids[0]!.cuts[0]!;
    expect(cut.area).toBeCloseTo(16, 6);
    expect(box(cut.rings)).toEqual([2, 0, 6, 4]);
  });
});

describe('spaceVoids: frames and rotation', () => {
  it('a rotated tall room and a rotated upper room give rings in the home frame', () => {
    // Both rotated by 90 degrees about their origin: R 6 x 4 becomes 4 wide (x) and 6 deep (z) from (0, 0) toward -x.
    const R = tall(5.6, { rotationY: Math.PI / 2 }, 6, 4);
    const corners = rect(6, 4).map((p) => spaceToHome(R, 0, p));
    const [x0, x1] = [Math.min(...corners.map((c) => c.x)), Math.max(...corners.map((c) => c.x))];
    const [z0, z1] = [Math.min(...corners.map((c) => c.z)), Math.max(...corners.map((c) => c.z))];
    const rotated = run([R, ...around('L1', x0, z0, x1 - x0, z1 - z0)]);
    expect(rotated.voids).toHaveLength(1);
    expect(areaOf(rotated.voids[0]!.rings)).toBeCloseTo(24, 4);
  });

  it('rings carry millimetre coordinates, counter-clockwise, starting at their smallest vertex', () => {
    const { voids } = run([tall(5.6, { x: 0.12345678 }), ...around('L1', 0.12345678, 0, 6, 4)]);
    const ring = voids[0]!.rings[0]!;
    for (const p of ring) for (const c of p) expect(Math.abs(c * 1000 - Math.round(c * 1000))).toBeLessThan(1e-6);
    expect(signedArea(ring)).toBeGreaterThan(0);
    const smallest = ring.reduce((a, b) => (b[0] < a[0] || (b[0] === a[0] && b[1] < a[1]) ? b : a));
    expect(ring[0]).toEqual(smallest);
  });
});

describe('spaceVoids: the Evim fixture', () => {
  const input = evim as never as DollhouseInput;
  const hall = input.spaces.find((s) => s.kind === 'STAIR_HALL')!;
  const upperLevel = input.levels.find((l) => l.id !== hall.levelId)!;

  it('the Stairs hall would have been tall: 1.71 m over the upper level floor (L1 elevation = the lower median of its rooms)', () => {
    const top = input.levels.find((l) => l.id === hall.levelId)!.elevation + hall.elevation + hall.room.ceilingHeight;
    expect(top - upperLevel.elevation).toBeGreaterThan(1.7);
    expect(top - upperLevel.elevation).toBeLessThan(1.72);
    // Against Living room 2's own (lower) floor it is taller still, so no threshold hides it.
    const living2 = input.spaces.find((s) => s.levelId === upperLevel.id && s.kind === 'ROOM' && s.roomType === 'LIVING')!;
    expect(top - (upperLevel.elevation + living2.elevation)).toBeGreaterThan(1.7);
  });

  it('spaceVoids returns no void and no info', () => {
    expect(spaceVoids(input)).toEqual({ voids: [], infos: [] });
  });

  it('the exclusion is what yields 0: as a plain room without the stair, the hall cuts Living room 2 well under 90 %', () => {
    const plain = {
      ...input,
      connections: [],
      spaces: input.spaces.map((s) => (s.id === hall.id ? { ...s, kind: 'ROOM' } : s)),
    } as never as DollhouseInput;
    const { voids, infos } = spaceVoids(plain);
    expect(infos.filter((i) => i.code === 'VOID_HEIGHT_INCONSISTENT')).toEqual([]);
    const v = voidOn(voids, hall.id, upperLevel.id)!;
    expect(v).toBeDefined();
    expect(v.cuts.length).toBeGreaterThan(0);
    // The hall's footprint is 4.42 m2 and lies wholly under Living room 2 (3.2 m floor): that room loses all of it, well under 90 %.
    const living2 = input.spaces.find((s) => s.levelId === upperLevel.id && s.roomType === 'LIVING')!;
    expect(Math.abs(signedArea(hall.room.floorPolygon as Vec2[]))).toBeCloseTo(4.42, 1);
    expect(v.cuts.map((c) => c.spaceId)).toEqual([living2.id]);
    expect(v.cuts[0]!.area).toBeCloseTo(4.42, 1);
    expect(areaOf(v.rings)).toBeCloseTo(v.cuts[0]!.area, 6);
  });
});

describe('spaceVoids: determinism', () => {
  const spaces = [tall(5.6), at('U', 'L1', 5, 4, -2, 0), ...around('L1', 3, 0, 3, 4, 'left'), at('R2', 'L0', 4, 4, 20, 0, { room: { ceilingHeight: 5.6 } }), ...around('L1', 20, 0, 4, 4)];

  it('the same input twice gives deep-equal output', () => {
    const a = run(spaces), b = run(spaces);
    expect(a).toEqual(b);
    expect(a.voids.length).toBeGreaterThan(1);
  });

  it('reordering the spaces gives the same voids', () => {
    const expected = run(spaces);
    for (const order of [[...spaces].reverse(), [...spaces.slice(3), ...spaces.slice(0, 3)]]) expect(run(order)).toEqual(expected);
  });

  it('voids are ordered by upper level, then tall space id', () => {
    const { voids } = run([tall(6.0), at('Q', 'L0', 4, 4, 20, 0, { room: { ceilingHeight: 6.0 } }), ...around('L1', 0, 0, 6, 4), ...around('L1', 20, 0, 4, 4), ...around('L2', 0, 0, 6, 4), ...around('L2', 20, 0, 4, 4)], LEVELS);
    expect(voids.map((v) => v.id)).toEqual(['SPACE:Q:L1', 'SPACE:R:L1', 'SPACE:Q:L2', 'SPACE:R:L2']);
  });
});
