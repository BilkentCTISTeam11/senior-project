import { homePlan, nestedPairs, pointInPolygon, type HomePlanInput } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import evim from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { labelSize, offsetNestedLabels, visibleLabelIds, type LabelBox } from './overviewLabels';
import { resolveNestedPick } from './nestedPick';

const home = evim as unknown as HomePlanInput;
const CORRIDOR = '01a1920d-d4da-7049-985c-eb1502e2907f';
const STAIRS = '01a1920f-01f1-720c-b3bb-57c5ca524e8a';
const levelId = home.spaces.find((s) => s.id === STAIRS)!.levelId;
const plan = homePlan(home, levelId);
const rooms = plan.rooms.map((r) => ({ spaceId: r.spaceId, polygon: r.polygon, area: r.area }));
const pairs = nestedPairs(home);
const pair = pairs.find((p) => [p.aId, p.bId].includes(STAIRS) && [p.aId, p.bId].includes(CORRIDOR))!;

describe('resolveNestedPick on the Evim home', () => {
  const stairs = plan.rooms.find((r) => r.spaceId === STAIRS)!;
  const corridor = plan.rooms.find((r) => r.spaceId === CORRIDOR)!;
  it('has the Corridor / Stairs pair', () => {
    expect(pair).toBeTruthy();
    expect(pair.share).toBeGreaterThan(0.9);
    expect(stairs.area).toBeLessThan(corridor.area);
  });
  it('a point inside the stairs outline resolves to Stairs, whichever room the raycast hit first', () => {
    const p = stairs.labelPoint!;
    expect(resolveNestedPick(CORRIDOR, p, pairs, rooms)).toBe(STAIRS);
    expect(resolveNestedPick(STAIRS, p, pairs, rooms)).toBe(STAIRS);
  });
  it('a point in the corridor outside the stairs outline resolves to the corridor', () => {
    const outside = corridor.polygon.find((v) => !pointInPolygon(v, stairs.polygon));
    expect(outside).toBeTruthy();
    expect(resolveNestedPick(STAIRS, outside!, pairs, rooms)).toBe(CORRIDOR);
    expect(resolveNestedPick(CORRIDOR, outside!, pairs, rooms)).toBe(CORRIDOR);
  });
  it('leaves other rooms, a missing point and unpaired picks alone', () => {
    const other = rooms.find((r) => r.spaceId !== STAIRS && r.spaceId !== CORRIDOR && !pairs.some((p) => p.aId === r.spaceId || p.bId === r.spaceId))!;
    expect(resolveNestedPick(other.spaceId, stairs.labelPoint, pairs, rooms)).toBe(other.spaceId);
    expect(resolveNestedPick(CORRIDOR, null, pairs, rooms)).toBe(CORRIDOR);
  });
});

describe('Evim labels', () => {
  const s = plan.rooms.find((r) => r.spaceId === STAIRS)!;
  const c = plan.rooms.find((r) => r.spaceId === CORRIDOR)!;
  const box = (r: typeof s, ppm: number): LabelBox => ({ id: r.spaceId, x: r.labelPoint![0] * ppm, y: r.labelPoint![1] * ppm, ...labelSize(Math.max(r.name.length, 7)), weight: r.area });
  it('the overlap rule alone drops the Stairs label (label points are under half a metre apart): the bug', () => {
    for (const ppm of [30, 60, 120]) expect([...visibleLabelIds([box(c, ppm), box(s, ppm)])]).toEqual([CORRIDOR]);
  });
  it('with the nested offset both labels stay, the smaller one under the larger', () => {
    for (const ppm of [30, 60, 120]) {
      const boxes = offsetNestedLabels([box(c, ppm), box(s, ppm)], pairs);
      expect([...visibleLabelIds(boxes)].sort()).toEqual([CORRIDOR, STAIRS].sort());
      expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y);
    }
  });
  it('leaves boxes of a pair alone when they do not overlap', () => {
    const far = [{ ...box(c, 60) }, { ...box(s, 60), x: 5000 }];
    expect(offsetNestedLabels(far, pairs)).toEqual(far);
  });
});
