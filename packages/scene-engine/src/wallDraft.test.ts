import vm from 'node:vm';
import { type Vec2 } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import { mmOf, parseLength } from './length';
import { ensureCounterClockwise, isCounterClockwise, validatePolygon, wallsOf } from './polygon';
import * as draft from './wallDraft';
import { headingTo, setWallLength, sharpCorners, type DraftNear, type DraftPoint, type DraftPointOptions, type WallLengthResult } from './wallDraft';
import { remapWallSpans, resizeRectangleKeepingVertices } from './wallSpans';

/** docs/tasks/pro/PRO-V2-14-mm-input.md, D4 to D6 and section 6. */
const mmPoint = ([x, z]: Vec2): Vec2 => [mmOf(x), mmOf(z)];
const there = <T>(answer: T | null): T => {
  if (answer === null) throw new Error('no answer');
  return answer;
};
const cornerFrom = (...args: Parameters<typeof draft.cornerFrom>): Vec2 => there(draft.cornerFrom(...args));
const resolvePoint = (...args: Parameters<typeof draft.resolvePoint>): DraftPoint => there(draft.resolvePoint(...args));
/** A test timeout does not stop a loop that never ends; this does. */
const atOnce = (f: () => void) => vm.runInNewContext('f()', { f }, { timeout: 2_000 }) as void;
const isOnGrid = ([x, z]: Vec2) => x === mmOf(x) / 1000 && z === mmOf(z) / 1000;
const lengthMm = (a: Vec2, b: Vec2) => {
  const [p, q] = [mmPoint(a), mmPoint(b)];
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
};
/** The same numbers on every run. */
const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};
const turned = (points: Vec2[], degrees: number, at: Vec2 = [5, 5]): Vec2[] => {
  const a = (degrees * Math.PI) / 180;
  return points.map(([x, z]) => [mmOf(at[0] + x * Math.cos(a) - z * Math.sin(a)) / 1000, mmOf(at[1] + x * Math.sin(a) + z * Math.cos(a)) / 1000]);
};
const outlineOf = (r: WallLengthResult): Vec2[] => {
  if (!r.ok) throw new Error(`${r.reason} ${r.wallIndex}`);
  return r.outline;
};
/** How far each corner is from a right angle, in degrees. */
const offSquare = (outline: Vec2[]) =>
  wallsOf(outline).map((w, i, all) => {
    const n = all[(i + 1) % all.length]!;
    return Math.abs((Math.asin(Math.max(-1, Math.min(1, w.dir[0] * n.dir[0] + w.dir[1] * n.dir[1]))) * 180) / Math.PI);
  });

describe('cornerFrom', () => {
  it('0 degrees is to the right, 90 is up on the sheet, where the stored z falls', () => {
    expect(cornerFrom([1, 2], 3.85, 0)).toEqual([4.85, 2]);
    expect(cornerFrom([1, 2], 1.5, 90)).toEqual([1, 0.5]);
    expect(cornerFrom([1, 2], 3.85, 180)).toEqual([-2.85, 2]);
    expect(cornerFrom([1, 2], 3.85, 270)).toEqual([1, 5.85]);
    expect(cornerFrom([1, 2], 3.85, -90)).toEqual([1, 5.85]);
    expect(cornerFrom([1, 2], 3.85, 450)).toEqual([1, -1.85]);
    expect(cornerFrom([1, 2], 1, 45)).toEqual([1.707, 1.293]);
    expect(cornerFrom([1, 2], 1.0005, 0)[1]).toBe(2); // a length between two millimetres does not leave the direction
    expect(Object.is(cornerFrom([1, 0], 1, 180)[0], 0)).toBe(true);
  });

  it('a wall along the grid has every whole millimetre from 100 to 30,000 exactly, from the text to the outline', () => {
    const start: Vec2 = [1.234, 5.678];
    const square: Vec2[] = [start, [2.234, 5.678], [2.234, 6.678], [1.234, 6.678]];
    for (let mm = 100; mm <= 30_000; mm++) {
      const typed = parseLength(String(mm), 'mm');
      if (!typed.ok || typed.metres !== mm / 1000) throw new Error(`text ${mm}`);
      for (const [angle, at] of [[0, [1234 + mm, 5678]], [90, [1234, 5678 - mm]], [180, [1234 - mm, 5678]], [270, [1234, 5678 + mm]]] as const) {
        const end = cornerFrom(start, typed.metres, angle);
        if (end[0] !== at[0] / 1000 || end[1] !== at[1] / 1000) throw new Error(`${angle} ${mm}: ${end}`);
      }
      const outline = outlineOf(setWallLength(square, 0, typed.metres, { keep: 'walls' }));
      if (outline[1]![0] !== (1234 + mm) / 1000 || outline[2]![0] !== (1234 + mm) / 1000) throw new Error(`outline ${mm}`);
    }
    expect(outlineOf(setWallLength(square, 0, 3.85, { keep: 'walls' }))).toEqual([start, [5.084, 5.678], [5.084, 6.678], [1.234, 6.678]]);
  });

  it('a slanted wall is at most 0.5 mm off, so its label shows the typed number; its end lies within 1 mm', () => {
    const next = random(14);
    for (let i = 0; i < 20_000; i++) {
      const start: Vec2 = [Math.floor(next() * 12_000) / 1000, Math.floor(next() * 9_000) / 1000];
      const mm = i % 4 === 0 ? 100 : 100 + Math.floor(next() * 9_900);
      const angle = next() * 360;
      const end = cornerFrom(start, mm / 1000, angle);
      const a = (angle * Math.PI) / 180;
      const off = Math.hypot((end[0] - start[0]) * 1000 - mm * Math.cos(a), (end[1] - start[1]) * 1000 + mm * Math.sin(a));
      const got = lengthMm(start, end);
      const turnedBy = Math.abs(((((headingTo(start, end)! - angle) % 360) + 540) % 360) - 180);
      if (!isOnGrid(end) || Math.abs(got - mm) > 0.5 || Math.round(got) !== mm || off > 1 + 1e-6 || turnedBy > 0.6) throw new Error(`${start} ${mm} ${angle}: ${end} ${got} ${off} ${turnedBy}`);
    }
  });
});

describe('numbers that are no place', () => {
  it('get no answer, and at once', () => atOnce(() => {
    for (const bad of [Number.NaN, Infinity, -Infinity, 1e14, 1e306]) {
      expect(draft.cornerFrom([0, 0], bad, 0)).toBeNull();
      expect(draft.cornerFrom([0, 0], bad, 30)).toBeNull();
      expect(draft.cornerFrom([bad, 0], 1, 30)).toBeNull();
      for (const ortho of [true, false])
        for (const snap of [true, false]) {
          const options = { ortho, snap, radius: 0.1 };
          expect(draft.resolvePoint([[0, 0]], [bad, 0], options)).toBeNull();
          expect(draft.resolvePoint([], [1, bad], options)).toBeNull();
          expect(draft.resolvePoint([[0, 0], [bad, 1]], [1, 1], options)).toBeNull();
        }
    }
    for (const angle of [Number.NaN, Infinity]) {
      expect(draft.cornerFrom([0, 0], 1, angle)).toBeNull();
      expect(draft.resolvePoint([[0, 0]], [1, 0], { ortho: false, snap: true, radius: 0.1, angle })).toBeNull();
    }
    // From `near` they are left out.
    const near = (): DraftNear => ({ points: [{ at: [Number.NaN, 1], kind: 'end' }], lines: [[[Infinity, 0], [1, 1]], [[1.02, 0.31], [1.02, 0.31]]] });
    for (const ortho of [true, false]) expect(draft.resolvePoint([[0, 0]], [1.02, 0.31], { ortho, snap: true, radius: 0.05, near })).toMatchObject({ snap: 'grid' });
  }));
});

describe('headingTo', () => {
  it('reads the angle as cornerFrom takes it; ortho takes the nearest of four, a typed angle wins', () => {
    expect(headingTo([1, 1], [2, 1])).toBe(0);
    expect(headingTo([1, 1], [1, 0])).toBe(90);
    expect(headingTo([1, 1], [0, 1])).toBe(180);
    expect(headingTo([1, 1], [1, 2])).toBe(270);
    expect(headingTo([1, 1], [2, 0])).toBeCloseTo(45, 9);
    expect(headingTo([1, 1], [2, 0.5], { ortho: true })).toBe(0);
    expect(headingTo([1, 1], [1.4, 0], { ortho: true })).toBe(90);
    expect(headingTo([1, 1], [2, 0.5], { ortho: true, angle: 30 })).toBe(30);
    expect(headingTo([1, 1], [1, 1])).toBeNull();
    expect(headingTo([1, 1], [1, 1], { angle: 30 })).toBe(30);
  });
});

describe('setWallLength', () => {
  const rectangle: Vec2[] = [[2, 1], [6, 1], [6, 4], [2, 4]];
  // The first wall is 4 m, the inner corner stands at (2, 2).
  const lShape: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];

  it.each([0, 1, 2, 3])('a rectangle stays one, wall %i, in both windings; the editor keeps the minimum corner as the resize by width and depth does', (wall) => {
    for (const outline of [rectangle, [...rectangle].reverse()]) {
      const [w, d] = wallsOf(outline)[wall]!.dir[0] !== 0 ? [3.855, 3] : [4, 3.855];
      expect(outlineOf(setWallLength(outline, wall, 3.855, { keep: 'minCorner' }))).toEqual(resizeRectangleKeepingVertices(outline, w, d).map(([x, z]) => [mmOf(x) / 1000, mmOf(z) / 1000]));
    }
  });

  it('on the sheet the walls that did not change stay; the outline may grow to the left, up and below 0', () => {
    expect(outlineOf(setWallLength(rectangle, 2, 7, { keep: 'walls' }))).toEqual([[-1, 1], [6, 1], [6, 4], [-1, 4]]);
    expect(outlineOf(setWallLength(rectangle, 3, 5, { keep: 'walls' }))).toEqual([[2, -1], [6, -1], [6, 4], [2, 4]]);
    expect(outlineOf(setWallLength(rectangle, 2, 7, { keep: 'minCorner' }))).toEqual([[2, 1], [9, 1], [9, 4], [2, 4]]);
    expect(outlineOf(setWallLength(rectangle, 3, 5, { keep: 'minCorner' }))).toEqual([[2, 1], [6, 1], [6, 6], [2, 6]]);
  });

  it('an L keeps its right angles, whichever wall is changed', () => {
    for (const keep of ['walls', 'minCorner'] as const)
      for (const outline of [lShape, [...lShape].reverse()])
        for (let wall = 0; wall < outline.length; wall++) {
          const before = wallsOf(outline)[wall]!.length;
          const after = outlineOf(setWallLength(outline, wall, before + 0.355, { keep }));
          expect(offSquare(after)).toEqual([0, 0, 0, 0, 0, 0]);
          expect(mmOf(wallsOf(after)[wall]!.length)).toBe(mmOf(before + 0.355));
          expect(validatePolygon(after)).toEqual([]);
        }
  });

  it('a rectangle at 30 degrees keeps its right angles, although its corners were rounded', () => {
    const outline = turned([[0, 0], [4, 0], [4, 3], [0, 3]], 30);
    for (let wall = 0; wall < 4; wall++) {
      const after = outlineOf(setWallLength(outline, wall, 3.855, { keep: 'walls' }));
      const before = outline.map(mmPoint);
      const moves = after.map(mmPoint).map(([x, z], i) => [x - before[i]![0], z - before[i]![1]]);
      expect(moves[(wall + 1) % 4]).toEqual(moves[(wall + 2) % 4]); // one vector for both ends of the next wall
      expect([moves[wall], moves[(wall + 3) % 4]]).toEqual([[0, 0], [0, 0]]);
      expect(Math.round(lengthMm(after[wall]!, after[(wall + 1) % 4]!))).toBe(3855);
      expect(Math.max(...offSquare(after))).toBeLessThan(0.05);
    }
  });

  it('a turned room with walls of very different lengths too: the shorter one sets how exact a direction can be', () => {
    for (let angle = 1; angle < 90; angle++) {
      const outline = turned([[0, 0], [9, 0], [9, 5], [8.88, 5], [8.88, 5.11], [0, 5.11]], angle);
      for (const wall of [0, 2, 4]) expect(Math.max(...offSquare(outlineOf(setWallLength(outline, wall, wallsOf(outline)[wall]!.length + 0.5, { keep: 'walls' }))))).toBeLessThan(1.2);
    }
  });

  it('the same for rooms of any size and turn, and after many changes', () => {
    const next = random(5);
    for (let i = 0; i < 2_000; i++) {
      const [w, d] = [0.11 + next() * 9.9, 0.11 + next() * 9.9]; // at 100 mm the opposite wall can come out at 99
      let outline = turned([[0, 0], [w, 0], [w, d], [0, d]], next() * 360);
      for (let k = 0; k < 4; k++) {
        const wall = Math.floor(next() * 4);
        const before = outline.map(mmPoint);
        const typed = (110 + Math.floor(next() * 9_900)) / 1000;
        outline = outlineOf(setWallLength(outline, wall, typed, { keep: 'walls' }));
        const after = outline.map(mmPoint);
        const at = (j: number) => [after[j % 4]![0] - before[j % 4]![0], after[j % 4]![1] - before[j % 4]![1]];
        if (at(wall + 1).join() !== at(wall + 2).join()) throw new Error(`${i}: only one corner moved, ${JSON.stringify(before)} wall ${wall}`);
        if (!outline.every(isOnGrid)) throw new Error(`${i}: off the grid`);
      }
    }
  });

  it('beside a slanted neighbour only the corner moves', () => {
    const slanted: Vec2[] = [[0, 0], [4, 0], [5, 3], [0, 4]];
    expect(outlineOf(setWallLength(slanted, 0, 3.5, { keep: 'walls' }))).toEqual([[0, 0], [3.5, 0], [5, 3], [0, 4]]);
    // 2 mm over the length is still parallel, 10 mm is a slanted wall.
    expect(outlineOf(setWallLength([[0, 0], [4, 0], [4, 3], [0, 3.002]], 0, 3.5, { keep: 'walls' }))[2]).toEqual([3.5, 3]);
    expect(outlineOf(setWallLength([[0, 0], [4, 0], [4, 3], [0, 3.01]], 0, 3.5, { keep: 'walls' }))[2]).toEqual([4, 3]);
    // A triangle may turn its next wall by more than a right angle: nothing is reversed.
    expect(outlineOf(setWallLength([[0, 0], [10, 0], [5, 4]], 0, 1, { keep: 'walls' }))).toEqual([[0, 0], [1, 0], [5, 4]]);
  });

  it('refuses a length that turns a wall around, and names the wall, although nothing crosses', () => {
    expect(validatePolygon([[0, 0], [1.5, 0], [1.5, 2], [2, 2], [2, 4], [0, 4]])).toEqual([]);
    expect(setWallLength(lShape, 0, 1.5, { keep: 'walls' })).toEqual({ ok: false, reason: 'REVERSES', wallIndex: 2 });
    expect(setWallLength(lShape, 0, 1.5, { keep: 'minCorner' })).toEqual({ ok: false, reason: 'REVERSES', wallIndex: 2 });
    // The next wall goes straight on: a longer wall would run back over it.
    expect(setWallLength([[0, 0], [4, 0], [6, 0], [6, 4], [0, 4]], 0, 7, { keep: 'walls' })).toEqual({ ok: false, reason: 'REVERSES', wallIndex: 1 });
  });

  it('refuses the same in a turned room, where rounding leaves the two walls not quite in one line', () => {
    const found: Vec2[] = [[0, 0], [1.999, -0.069], [2.998, -0.104], [2.893, -3.102], [-0.105, -2.997]];
    expect(setWallLength(found, 0, 4, { keep: 'walls' })).toEqual({ ok: false, reason: 'REVERSES', wallIndex: 1 });
    for (let tenth = 0; tenth < 3_600; tenth++)
      for (const [p, q] of [[2, 1], [0.5, 3], [3, 0.5]] as const) {
        const outline = turned([[0, 0], [p, 0], [p + q, 0], [p + q, 3], [0, 3]], tenth / 10);
        for (const over of [0.15, 1, 3]) {
          const r = setWallLength(outline, 0, p + q + over, { keep: 'walls' });
          if (r.ok || r.reason !== 'REVERSES' || r.wallIndex !== 1) throw new Error(`${tenth / 10}° ${p} ${q} ${over}: ${JSON.stringify(r)}`);
        }
      }
  });

  it('refuses a room without a floor area, but not the way out of one', () => {
    const narrow: Vec2[] = [[0, 0], [1, 0], [1, 0.05], [0, 0.05]];
    expect(setWallLength(narrow, 0, 0.15, { keep: 'walls' })).toEqual({ ok: false, reason: 'NO_AREA', wallIndex: 0 });
    expect(setWallLength([[0, 0], [0.15, 0], [0.15, 0.05], [0, 0.05]], 0, 0.16, { keep: 'walls' }).ok).toBe(true);
  });

  it('refuses a length without a bound and an outline that cannot be measured', () => atOnce(() => {
    for (const keep of ['walls', 'minCorner'] as const) {
      for (const long of [1000.001, 1e14, Infinity]) expect(setWallLength(rectangle, 0, long, { keep })).toEqual({ ok: false, reason: 'TOO_LONG', wallIndex: 0 });
      const invalid = { ok: false, reason: 'INVALID', wallIndex: 0 };
      expect(setWallLength([[0, 0], [0, 0], [4, 0], [4, 3]], 0, 1, { keep })).toEqual(invalid); // no direction
      for (const bad of [Number.NaN, Infinity, 1e14, 1e306]) for (const at of [1, 2, 3]) expect(setWallLength(rectangle.map((p, i): Vec2 => (i === at ? [bad, p[1]] : p)), 0, 1, { keep })).toEqual(invalid);
    }
  }));

  it('refuses a wall under 100 mm, the changed one or another; 100 mm is allowed', () => {
    expect(setWallLength(lShape, 0, 2.099, { keep: 'walls' })).toEqual({ ok: false, reason: 'TOO_SHORT', wallIndex: 2 });
    expect(setWallLength(lShape, 0, 2.1, { keep: 'walls' }).ok).toBe(true);
    expect(setWallLength(lShape, 0, 2, { keep: 'walls' })).toEqual({ ok: false, reason: 'TOO_SHORT', wallIndex: 2 });
    for (const bad of [0.099, 0, -4, Number.NaN]) expect(setWallLength(rectangle, 1, bad, { keep: 'walls' })).toEqual({ ok: false, reason: 'TOO_SHORT', wallIndex: 1 });
    // On a slanted wall the corner next to 100 mm may lie at 99.9: the typed number counts.
    for (let a = 1; a < 90; a++) expect(setWallLength(turned([[0, 0], [1, 0], [0, 0.3]], a), 0, 0.1, { keep: 'walls' }).ok).toBe(true);
    // A short wall that was there before and is not touched does not block the others.
    expect(setWallLength([[0, 0], [4, 0], [4, 3], [0.05, 3], [0.05, 3.05], [0, 3.05]], 1, 2, { keep: 'walls' }).ok).toBe(true);
  });

  it('refuses crossing walls and names both; a crossing that was there before does not block the way out', () => {
    const u: Vec2[] = [[0, 0], [6, 0], [6, 4], [4, 4], [4, 1], [2, 1], [2, 4], [0, 4]];
    expect(setWallLength(u, 3, 5, { keep: 'walls' })).toEqual({ ok: false, reason: 'CROSSES', wallIndex: 0, otherWallIndex: 3 });
    const crossing: Vec2[] = [[0, 0], [6, 0], [6, 4], [4, 4], [4, -1], [2, -1], [2, 4], [0, 4]];
    expect(setWallLength(crossing, 3, 4.5, { keep: 'walls' }).ok).toBe(true);
    expect(validatePolygon(outlineOf(setWallLength(crossing, 3, 3, { keep: 'walls' })))).toEqual([]);
  });

  it('refuses a spike, a corner under 5 degrees that was wider before, and names both walls', () => {
    const slanted: Vec2[] = [[0, 0], [2, 0], [3, 0.01], [3, 3], [0, 3]];
    const spike = { ok: false, reason: 'SPIKE', wallIndex: 0, otherWallIndex: 1 };
    for (const keep of ['walls', 'minCorner'] as const) expect(setWallLength(slanted, 0, 4, { keep })).toEqual(spike);
    for (let angle = 0; angle < 360; angle++) expect(setWallLength(turned(slanted, angle), 0, 4, { keep: 'walls' })).toEqual(spike);
    // The corner at the far end of a triangle, which is not at the changed wall at all.
    expect(setWallLength([[0, 0], [10, 0], [5, 1]], 0, 1, { keep: 'walls' })).toEqual({ ok: false, reason: 'SPIKE', wallIndex: 1, otherWallIndex: 2 });
    for (let a = 1; a < 90; a++) expect(setWallLength(turned([[0, 0], [4, 0], [0, 3]], a), 0, 0.1, { keep: 'walls' })).toEqual({ ok: false, reason: 'SPIKE', wallIndex: 1, otherWallIndex: 2 });
  });

  it('5.5 degrees are allowed, 4.5 are not', () => {
    // Wall 1 leaves the end of wall 0 at this angle and runs back over it.
    const back = (degrees: number) => setWallLength([[0, 0], [2, 0], [3, 2 * Math.tan((degrees * Math.PI) / 180)], [3, 3], [0, 3]], 0, 5, { keep: 'walls' });
    expect(back(5.5).ok).toBe(true);
    expect(back(4.5)).toMatchObject({ ok: false, reason: 'SPIKE' });
  });

  it('a room that already has a spike can still change its walls', () => {
    const spiked: Vec2[] = [[0, 0], [4, 0], [3, 0.01], [3, 3], [0, 3]];
    expect(sharpCorners(spiked, { closed: true })).toEqual([1]);
    expect(setWallLength(spiked, 2, 3.5, { keep: 'walls' }).ok).toBe(true);
    expect(setWallLength(spiked, 0, 4.2, { keep: 'walls' }).ok).toBe(true); // sharper, but not new
    expect(sharpCorners(outlineOf(setWallLength(spiked, 0, 2, { keep: 'walls' })), { closed: true })).toEqual([]);
  });

  it('gives one reason, in this order: REVERSES, TOO_SHORT, the faults of the server, SPIKE', () => {
    // 1. The straight neighbour is turned around and only 50 mm long.
    expect(setWallLength([[0, 0], [4, 0], [6, 0], [6, 4], [0, 4]], 0, 6.05, { keep: 'walls' })).toMatchObject({ reason: 'REVERSES' });
    // 2. The neighbour comes out at 50 mm, and the corner behind it is a spike.
    const short: Vec2[] = [[0, 0], [2, 0], [3, 0.05], [3, 0.4], [0, 0.4]];
    expect(setWallLength(short, 0, 3, { keep: 'walls' })).toMatchObject({ reason: 'TOO_SHORT', wallIndex: 1 });
    // 3. The turned neighbour crosses a wall and is a spike as well.
    const crossed: Vec2[] = [[0, 0], [2, 0], [3, 0.1], [3, 3], [5, 3], [5, 0.02], [5.2, 0.02], [5.2, 3.5], [0, 3.5]];
    expect(validatePolygon([crossed[0]!, [6, 0], ...crossed.slice(2)]).map((issue) => issue.code)).toContain('SELF_INTERSECTING');
    expect(setWallLength(crossed, 0, 6, { keep: 'walls' })).toMatchObject({ reason: 'CROSSES' });
  });

  it('does not touch what it was given, and an unknown wall is an error of the caller', () => {
    const frozen = Object.freeze(rectangle.map((p) => Object.freeze([...p]) as unknown as Vec2)) as Vec2[];
    expect(setWallLength(frozen, 0, 5, { keep: 'minCorner' }).ok).toBe(true);
    expect(() => setWallLength(rectangle, 4, 5, { keep: 'walls' })).toThrow(RangeError);
  });

  it('with the matching anchor every door stays where it is, in the room or on the sheet', () => {
    // One door on each wall, 0.5 m from its start; wall 2 runs left, wall 3 runs up.
    const doors = [0, 1, 2, 3].map((wallIndex) => ({ id: `d${wallIndex}`, wallIndex, offset: 0.5 }));
    const at = (outline: Vec2[], door: { wallIndex: number; offset: number }): Vec2 => {
      const w = wallsOf(outline)[door.wallIndex]!;
      return [mmOf(w.start[0] + w.dir[0] * door.offset), mmOf(w.start[1] + w.dir[1] * door.offset)];
    };
    for (const [wall, axis] of [[2, 0], [3, 1]] as const) {
      const sheet = outlineOf(setWallLength(rectangle, wall, 5.5, { keep: 'walls' }));
      const room = outlineOf(setWallLength(rectangle, wall, 5.5, { keep: 'minCorner' }));
      const onSheet = remapWallSpans(rectangle, sheet, doors, { anchor: 'sheet' });
      const inRoom = remapWallSpans(rectangle, room, doors, { anchor: 'minCorner' });
      // The door of the wall that moved away moves with it, and only across that wall; all others stand still.
      const moved = (wall + 1) % 4;
      for (const i of [0, 1, 2, 3].filter((k) => k !== moved)) expect(at(sheet, onSheet[i]!)).toEqual(at(rectangle, doors[i]!));
      expect(at(sheet, onSheet[moved]!)[1 - axis]).toBe(at(rectangle, doors[moved]!)[1 - axis]);
      const far = (wall + 3) % 4; // stands on the side the room grows to
      for (const i of [0, 1, 2, 3].filter((k) => k !== far)) expect(at(room, inRoom[i]!)).toEqual(at(rectangle, doors[i]!));
    }
  });
});

describe('sharpCorners', () => {
  const rectangle: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const sharp: Vec2[] = [[0, 0], [4, 0], [1, 0.1], [1, 3]];

  it('names the corners under 5 degrees, in both windings', () => {
    expect(sharpCorners(rectangle, { closed: true })).toEqual([]);
    expect(sharpCorners(sharp, { closed: true })).toEqual([1]);
    expect(sharpCorners([...sharp].reverse(), { closed: true })).toEqual([2]);
    // A wall that goes straight on is no spike; one that runs back over the last is.
    expect(sharpCorners([[0, 0], [1, 0], [2, 0], [2, 2]], { closed: true })).toEqual([]);
    expect(sharpCorners([[0, 0], [2, 0], [1, 0]], { closed: false })).toEqual([1]);
  });

  it('an open outline has no corner at its ends, and a doubled corner has no angle', () => {
    const atStart: Vec2[] = [[0, 0], [4, 0], [4, 3], [3, 0.1]];
    expect(sharpCorners(atStart, { closed: true })).toEqual([0]);
    expect(sharpCorners(atStart, { closed: false })).toEqual([]);
    for (const few of [[], [[0, 0]], [[0, 0], [1, 0]]] as Vec2[][]) for (const closed of [true, false]) expect(sharpCorners(few, { closed })).toEqual([]);
    expect(sharpCorners([[0, 0], [1, 0], [1, 0], [1, 1]], { closed: true })).toEqual([]);
  });
});

describe('resolvePoint', () => {
  const free: DraftPointOptions = { ortho: false, snap: true, radius: 0.1 };
  const ortho: DraftPointOptions = { ...free, ortho: true };
  // Two walls: to the right, then down on the sheet (z grows).
  const two: Vec2[] = [[1, 1], [4.85, 1], [4.85, 3.4]];

  it('the first corner lies on the 10 cm grid, or on the millimetre with snaps off', () => {
    expect(resolvePoint([], [1.234, 2.271], free)).toEqual({ point: [1.2, 2.3], snap: 'grid', guides: [], closes: false });
    expect(resolvePoint([], [1.2344, 2.2716], { ...free, snap: false })).toEqual({ point: [1.234, 2.272], snap: 'none', guides: [], closes: false });
    expect(resolvePoint([], [1.234, 2.271], ortho).point).toEqual([1.2, 2.3]);
    // Its own guides cross in it: a wall without a length is not caught.
    expect(resolvePoint([[1.234, 2.271]], [1.27, 2.29], free).snap).not.toBe('intersection');
  });

  it('ortho keeps the wall on one of four directions; the length moves in steps of 10 cm, or of a millimetre with snaps off', () => {
    const start: Vec2[] = [[1.005, 1.005]];
    expect(resolvePoint(start, [3.27, 1.4], ortho)).toMatchObject({ point: [3.305, 1.005], snap: 'grid' });
    expect(resolvePoint(start, [1.3, -2.22], ortho).point).toEqual([1.005, -2.195]);
    expect(resolvePoint(start, [3.2744, 1.4], { ...ortho, snap: false })).toMatchObject({ point: [3.274, 1.005], snap: 'none' });
  });

  it('a typed angle wins over ortho, and the pointer gives the length', () => {
    const r = resolvePoint([[1, 1]], [3, 0.9], { ...ortho, angle: 30, snap: false });
    expect(headingTo([1, 1], r.point)).toBeCloseTo(30, 1);
    expect(r.point).toEqual(cornerFrom([1, 1], 2 * Math.cos(Math.PI / 6) + 0.1 * Math.sin(Math.PI / 6), 30));
    // Behind the start there is no wall in this direction.
    expect(resolvePoint([[1, 1]], [0, 1.5], { ...free, angle: 30 }).point).toEqual([1, 1]);
  });

  it('end: the first corner closes the room, with ortho as well, but only from the third corner on', () => {
    expect(resolvePoint(two, [1.05, 1.06], free)).toEqual({ point: [1, 1], snap: 'end', guides: [], closes: true });
    expect(resolvePoint(two, [1.05, 1.06], ortho)).toMatchObject({ point: [1, 1], closes: true });
    expect(resolvePoint(two.slice(0, 2), [1.02, 1.02], free).closes).toBe(false);
    expect(resolvePoint(two, [1.05, 1.06], { ...free, snap: false })).toMatchObject({ point: [1.05, 1.06], closes: false });
    // A typed angle is kept: the first corner is caught only where that direction meets it.
    expect(resolvePoint(two, [1.05, 1.06], { ...free, angle: 180 }).closes).toBe(false);
    const heading = headingTo(two[2]!, two[0]!)!;
    expect(resolvePoint(two, [1.05, 1.03], { ...free, angle: heading + 0.7 }).closes).toBe(false); // passes 5 cm beside it
    expect(resolvePoint(two, [1.05, 1.03], { ...free, angle: heading })).toMatchObject({ point: [1, 1], closes: true });
  });

  it('end: the guide through a corner, with its line', () => {
    const r = resolvePoint(two, [4.0, 1.05], { ...free, radius: 0.06 });
    expect(r.snap).not.toBe('end'); // the guide along the first wall ends in the wall itself: a corner may not lie on it
    const outside = resolvePoint(two, [7.123, 1.04], free);
    expect(outside).toEqual({ point: [7.123, 1], snap: 'end', guides: [{ kind: 'end', through: [1, 1], dir: [1, 0] }], closes: false });
  });

  it('middle: the guide through the middle of an earlier wall', () => {
    const r = resolvePoint(two, [2.9, 5.234], free); // the middle of the first wall is 2.925
    expect(r).toMatchObject({ point: [2.925, 5.234], snap: 'middle', guides: [{ kind: 'middle', through: [2.925, 1], dir: [0, 1] }] });
  });

  it('a slanted first wall gives its own directions as well', () => {
    const p1 = cornerFrom([5, 5], 4, 30);
    const p2 = cornerFrom(p1, 2, -60);
    const middle: Vec2 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const target = cornerFrom(middle, 3.333, 30);
    expect(resolvePoint([[5, 5], p1, p2], [target[0] + 0.01, target[1] + 0.01], { ...free, radius: 0.03 })).toMatchObject({ snap: 'middle', guides: [{ kind: 'middle' }] });
  });

  it('perpendicular: at 90 degrees to the previous wall, also when it is slanted', () => {
    const slanted: Vec2[] = [[1, 1], cornerFrom([1, 1], 4, -30)];
    const target = cornerFrom(slanted[1]!, 2.222, 240);
    const r = resolvePoint(slanted, [target[0] + 0.02, target[1] + 0.02], free);
    expect(r.snap).toBe('perpendicular');
    expect(r.guides).toMatchObject([{ kind: 'perpendicular', through: slanted[1] }]);
    const walls = wallsOf([...slanted, r.point]);
    expect(Math.abs(walls[0]!.dir[0] * walls[1]!.dir[0] + walls[0]!.dir[1] * walls[1]!.dir[1])).toBeLessThan(5e-4);
  });

  it('intersection: two guides, a direction with a guide, a direction with the extension of a wall', () => {
    const corner = resolvePoint(two, [1.04, 3.37], free);
    expect(corner).toMatchObject({ point: [1, 3.4], snap: 'intersection', closes: false });
    expect(corner.guides.map((g) => g.kind).sort()).toEqual(['perpendicular', 'perpendicular']);
    expect(resolvePoint(two, [1.04, 3.1], ortho)).toMatchObject({ point: [1, 3.4], snap: 'intersection', guides: [{ kind: 'perpendicular', through: [1, 1] }] });
    // This direction meets the outline in its second corner, where a corner may not lie: not caught.
    expect(resolvePoint([[1, 3], [2, 2.5], [2, 6], [1.5, 3]], [2.03, 2.47], { ...free, angle: 45, radius: 0.05 }).snap).toBe('grid');
  });

  it('meets the extension of an earlier wall in a typed direction', () => {
    const open: Vec2[] = [[1, 5], [2, 5], [3, 4.5], [3, 6], [8, 6], [8, 3.5]];
    // The second wall goes on from (3, 4.5) with 1 up for 2 to the right; from (8, 3.5) at 135 degrees it is met at (7, 2.5).
    const r = resolvePoint(open, [7.03, 2.48], { ...free, angle: 135 });
    expect(r).toMatchObject({ point: [7, 2.5], snap: 'intersection', guides: [{ kind: 'wall', through: [2, 5] }] });
    expect(resolvePoint(open, [7.03, 2.48], free).snap).toBe('grid'); // without a direction an extension is no guide
  });

  it('a rectangle at 30 degrees, typed or by the pointer, closes at right angles', () => {
    for (const heading of [30, -30, 117]) {
      const p0: Vec2 = [5, 5];
      const p1 = cornerFrom(p0, 3.85, heading);
      const p2 = cornerFrom(p1, 2.4, heading - 90);
      const exact = cornerFrom(p2, 3.85, heading + 180);
      const near: Vec2 = [exact[0] + 0.03, exact[1] + 0.02];
      for (const options of [{ ...free, angle: heading + 180 }, free]) {
        const r = resolvePoint([p0, p1, p2], near, options);
        expect(r.snap).toBe('intersection');
        expect(Math.max(...offSquare([p0, p1, p2, r.point]))).toBeLessThan(0.05);
        expect(lengthMm(p2, r.point)).toBeGreaterThan(3848);
        expect(lengthMm(p2, r.point)).toBeLessThan(3852);
      }
    }
  });

  it('a point beats a line, a line beats the grid, the nearest wins; the radius is what the caller gives', () => {
    // 4 cm from the vertical guide of the first corner, 9 cm from the horizontal one of the last: their crossing wins.
    expect(resolvePoint(two, [1.04, 3.33], free).snap).toBe('intersection');
    expect(resolvePoint(two, [1.04, 3.33], { ...free, radius: 0.05 })).toMatchObject({ snap: 'perpendicular', point: [1, 3.33] });
    expect(resolvePoint(two, [1.04, 3.33], { ...free, radius: 0.03 })).toMatchObject({ snap: 'grid', point: [1, 3.3] });
    for (const [radius, snap] of [[0.012, 'grid'], [0.06, 'middle'], [0.24, 'middle']] as const) expect(resolvePoint(two, [2.95, 5.234], { ...free, radius }).snap).toBe(snap);
  });

  it('the nearest of two is caught; at the same distance the order of the kinds decides', () => {
    const give = (points: DraftNear['points']) => () => ({ points, lines: [] });
    const [a, b, c]: Vec2[] = [[7, 6.05], [7, 5.97], [7, 5.95]];
    expect(resolvePoint(two, [7, 6], { ...free, near: give([{ at: a!, kind: 'end' }, { at: b!, kind: 'middle' }]) })).toMatchObject({ point: b, snap: 'middle' });
    expect(resolvePoint(two, [7, 6], { ...free, near: give([{ at: b!, kind: 'end' }, { at: a!, kind: 'end' }]) }).point).toEqual(b);
    expect(resolvePoint(two, [7, 6], { ...free, near: give([{ at: c!, kind: 'middle' }, { at: a!, kind: 'end' }]) })).toMatchObject({ point: a, snap: 'end' });
    const lines = (...x: number[]) => () => ({ points: [], lines: x.map((v): [Vec2, Vec2] => [[v, 5], [v, 7]]) });
    for (const near of [lines(7.05, 6.97), lines(6.97, 7.05)]) expect(resolvePoint(two, [7, 6], { ...free, near })).toMatchObject({ point: [6.97, 6], snap: 'line' });
  });

  it('along a direction only what lies on it is caught: nothing behind the start, beside it, or past the end of a line', () => {
    const line = (a: Vec2, b: Vec2) => () => ({ points: [], lines: [[a, b] as [Vec2, Vec2]] });
    expect(resolvePoint(two, [4.6, 3.4], { ...free, angle: 0, near: line([4.8, 3.2], [4.8, 3.6]) })).toMatchObject({ point: [4.85, 3.4], snap: 'grid' });
    expect(resolvePoint(two, [4.86, 5.31], { ...ortho, near: () => ({ points: [{ at: [4.9, 5.3], kind: 'end' }], lines: [] }) })).toMatchObject({ point: [4.85, 5.3], snap: 'grid' });
    expect(resolvePoint(two, [4.86, 5.31], { ...ortho, near: () => ({ points: [{ at: [4.85, 5.333], kind: 'end' }], lines: [] }) })).toMatchObject({ point: [4.85, 5.333], snap: 'end' });
    expect(resolvePoint(two, [4.86, 5.31], { ...ortho, near: line([4.2, 5.33], [4.8, 5.33]) }).snap).toBe('grid');
    // Less than a millimetre beside it: caught, but the wall stays exactly along the direction.
    expect(resolvePoint([[0, 0]], [2.98, 0.02], { ...ortho, near: () => ({ points: [{ at: [3, 0.0009], kind: 'end' }], lines: [] }) })).toMatchObject({ point: [3, 0], snap: 'end' });
    expect(resolvePoint(two, [4.86, 5.31], { ...ortho, near: line([4.2, 5.33], [4.9, 5.33]) }).point).toEqual([4.85, 5.33]);
  });

  it('snaps never put a corner on an earlier wall', () => {
    const next = random(9);
    const outline: Vec2[] = [[1, 1], [5, 1], [5, 4], [3, 4], [3, 2.5]];
    for (let i = 0; i < 3_000; i++) {
      const pointer: Vec2 = [next() * 6, next() * 5];
      for (const options of [free, ortho]) {
        const r = resolvePoint(outline, pointer, options);
        if (r.closes || r.snap === 'grid' || r.snap === 'none') continue;
        for (let w = 0; w < outline.length - 1; w++) {
          const [a, b] = [outline[w]!, outline[w + 1]!];
          const on = Math.min(a[0], b[0]) <= r.point[0] && r.point[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= r.point[1] && r.point[1] <= Math.max(a[1], b[1]);
          if (on) throw new Error(`${pointer} -> ${JSON.stringify(r)} on wall ${w}`);
        }
      }
    }
  });

  it('asks `near` once, around the pointer, or where the direction puts it, and takes its points and lines', () => {
    const near = vi.fn(() => ({ points: [{ at: [7.0123, 6.0456] as Vec2, kind: 'middle' as const }], lines: [] }));
    expect(resolvePoint(two, [7.03, 6.02], { ...free, near })).toEqual({ point: [7.012, 6.046], snap: 'middle', guides: [], closes: false });
    expect(near.mock.calls).toEqual([[[7.03, 6.02], 0.1]]);
    near.mockClear();
    resolvePoint(two, [7.03, 6.02], { ...ortho, near });
    expect(near.mock.calls).toEqual([[[4.85, 6.02], 0.1]]);
    near.mockClear();
    resolvePoint(two, [7.03, 6.02], { ...free, snap: false, near });
    expect(near).not.toHaveBeenCalled();

    const line = vi.fn(() => ({ points: [], lines: [[[6, 5], [8, 7]] as [Vec2, Vec2]] }));
    expect(resolvePoint(two, [7.03, 6.01], { ...free, near: line })).toMatchObject({ point: [7.02, 6.02], snap: 'line', guides: [{ kind: 'line', through: [6, 5] }] });
    // Past its end the line is not there.
    expect(resolvePoint(two, [8.234, 7.234], { ...free, near: line }).snap).toBe('grid');
    const across = () => ({ points: [], lines: [[[4, 5], [6, 5.5]] as [Vec2, Vec2]] });
    expect(resolvePoint(two, [4.9, 5.2], { ...ortho, near: across })).toMatchObject({ point: [4.85, 5.213], snap: 'intersection', guides: [{ kind: 'line' }] });
  });

  it('of very many lines around the pointer the nearest 32 give intersections, and the nearest one is still caught', () => {
    const next = random(21);
    const lines = Array.from({ length: 5_000 }, (_, i): [Vec2, Vec2] => {
      const a = next() * Math.PI;
      const [x, z] = [7 + (i === 4_999 ? 0 : 0.01 + next() * 0.08), 6];
      return [[x - Math.cos(a), z - Math.sin(a)], [x + Math.cos(a), z + Math.sin(a)]];
    });
    const start = performance.now();
    const r = resolvePoint(two, [7, 6], { ...free, near: () => ({ points: [], lines }) });
    expect(performance.now() - start).toBeLessThan(150);
    expect(r.snap).toBe('intersection');
    // The two nearest cross each other within the radius, although they come last.
    const far = Array.from({ length: 40 }, (_, i): [Vec2, Vec2] => [[6, 6.05 + i / 1000], [8, 6.05 + i / 1000]]);
    const cross: [Vec2, Vec2][] = [[[7.01, 5], [7.01, 7]], [[6, 6.01], [8, 6.01]]];
    expect(resolvePoint(two, [7, 6], { ...free, near: () => ({ points: [], lines: [...far, ...cross] }) })).toMatchObject({ point: [7.01, 6.01], snap: 'intersection' });
  });

  it('clockwise or counter-clockwise, 40 corners: every answer is on the millimetre and quick', () => {
    const ring = Array.from({ length: 40 }, (_, i): Vec2 => [mmOf(6 + 4 * Math.cos((i / 41) * 2 * Math.PI)) / 1000, mmOf(5 + 4 * Math.sin((i / 41) * 2 * Math.PI)) / 1000]);
    expect(isCounterClockwise(ensureCounterClockwise(ring))).toBe(true);
    const next = random(3);
    const start = performance.now();
    for (let i = 0; i < 2_000; i++)
      for (const outline of [ring, [...ring].reverse()]) {
        const r = resolvePoint(outline, [next() * 12, next() * 9.6], i % 2 ? free : ortho);
        if (!isOnGrid(r.point)) throw new Error(JSON.stringify(r));
      }
    expect((performance.now() - start) / 4_000).toBeLessThan(4);
  });
});
