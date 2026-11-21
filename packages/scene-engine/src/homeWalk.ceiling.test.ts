import { describe, expect, it } from 'vitest';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { box, makeSpace } from './__fixtures__/homeCorpus';
import type { DollhouseSpace } from './homeDollhouse';
import { buildHomeWalk, homeWalkProbe, HOME_WALK_CEILING_GAP, HOME_WALK_EYE_HEIGHT } from './homeWalk';
import { home } from './homeWalkTestKit';

/** The walker's eye is capped under the LOCAL ceiling: a dropped ceiling area or the ceiling frame lowers it (the room's flat ceiling is not the only one). */

const DROP = { id: 'dc', x: 0, z: 0, width: 2, depth: 4, elevation: 1.0 };
const FRAME = { width: 0.6, elevation: 1.2 };

/** A 6 x 4 m room whose frame is turned by 0.3 rad and moved: the areas are authored in the room frame (0..6 x 0..4). */
function room(over: Record<string, unknown>): DollhouseSpace {
  const s = makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 6, 4), rot: 0 });
  return { ...s, x: 3, z: -2, rotationY: 0.3, room: { ...s.room, floorPolygon: box(0, 0, 6, 4), ...over } } as DollhouseSpace;
}
/** A point given in the room frame, in the home frame (the room is turned by `rot`). */
const at = (s: DollhouseSpace, p: Vec2): Vec2 => {
  const h = spaceToHome(s, 0, p);
  return [h.x, h.z];
};
const eyeAt = (s: DollhouseSpace, p: Vec2): number => {
  const pose = homeWalkProbe(buildHomeWalk(home([s])), at(s, p), 0);
  if (!pose) throw new Error(`no pose at ${p}`);
  return pose.eye;
};
const FULL = HOME_WALK_EYE_HEIGHT;

describe('the walk eye under a dropped ceiling', () => {
  it('under a dropped area lower than eye + 0.3 m the eye goes down to the area minus the gap; elsewhere it stays', () => {
    const s = room({ ceilingAreas: [DROP] });
    // 2.6 - 1.0 = 1.6 m under the area: 1.6 - 0.3 = 1.3 m
    expect(eyeAt(s, [1, 2])).toBeCloseTo(2.6 - 1.0 - HOME_WALK_CEILING_GAP, 9);
    expect(eyeAt(s, [4, 2])).toBeCloseTo(FULL, 9);
  });

  it('a dropped area that stays above eye + 0.3 m leaves the eye alone', () => {
    const s = room({ ceilingAreas: [{ ...DROP, elevation: 0.3 }] });
    expect(eyeAt(s, [1, 2])).toBeCloseTo(FULL, 9);
  });

  it('the ceiling frame lowers the eye in its border, not in its open centre', () => {
    const s = room({ ceilingFrame: FRAME });
    expect(eyeAt(s, [0.3, 2])).toBeCloseTo(2.6 - 1.2 - HOME_WALK_CEILING_GAP, 9);
    expect(eyeAt(s, [3, 2])).toBeCloseTo(FULL, 9);
  });

  it('works with a raised floor: the eye is the floor plus 1.6 unless the local ceiling is lower', () => {
    const s = room({ ceilingAreas: [DROP], raisedAreas: [{ id: 'ra', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 }] });
    // floor 0.3, ceiling 1.6 -> 1.3 m eye height is absolute: min(0.3 + 1.6, 1.6 - 0.3)
    expect(eyeAt(s, [1, 2])).toBeCloseTo(Math.min(0.3 + FULL, 2.6 - 1.0 - HOME_WALK_CEILING_GAP), 9);
  });

  it('a room without ceiling areas or frame is exactly as before', () => {
    const s = room({});
    expect(eyeAt(s, [1, 2])).toBeCloseTo(FULL, 9);
    expect(buildHomeWalk(home([s])).rooms[0]!.ceiling).toBeUndefined();
  });
});
