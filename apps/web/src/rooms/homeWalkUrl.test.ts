import { describe, expect, it } from 'vitest';
import { leaveWalkParams, walkChangeParams, walkFromParams } from './homeWalkUrl';
import { mergeStageParams } from './overviewStage';

const q = (s: string) => new URLSearchParams(s);

describe('walk URL params', () => {
  it('walk=1 is walking, with the optional teleport room; anything else is not', () => {
    expect(walkFromParams(q('walk=1'))).toEqual({ at: null });
    expect(walkFromParams(q('walk=1&at=s1'))).toEqual({ at: 's1' });
    expect(walkFromParams(q('at=s1'))).toBeNull();
    expect(walkFromParams(q('walk=0'))).toBeNull();
    expect(walkFromParams(q(''))).toBeNull();
  });
  it('entering sets walk=1 (and at) and keeps every other param', () => {
    const next = walkChangeParams(q('stage=level&level=l1&boxes=0'), { at: 's2' });
    expect(next.get('walk')).toBe('1');
    expect(next.get('at')).toBe('s2');
    expect(next.get('stage')).toBe('level');
    expect(next.get('boxes')).toBe('0');
    expect(walkChangeParams(q('walk=1&at=s2'), { at: null }).has('at')).toBe(false);
  });
  it('leaving deletes walk and at, keeps the others, and can set the stage in the same step', () => {
    const left = leaveWalkParams(q('stage=level&level=l1&walk=1&at=s2&boxes=0'));
    expect(left.has('walk')).toBe(false);
    expect(left.has('at')).toBe(false);
    expect(left.get('boxes')).toBe('0');
    const to = walkChangeParams(q('walk=1&at=s2&boxes=0'), null, { stage: 'room', levelId: 'l2', spaceId: 's2' });
    expect(to.toString()).not.toContain('walk');
    expect(to.toString()).not.toContain('at=');
    expect(to.get('room')).toBe('s2');
    expect(to.get('stage')).toBe('room');
    expect(to.get('boxes')).toBe('0');
  });
  it('a stage change while walking leaves no walk=1 (mergeStageParams keeps others, so the helper strips them)', () => {
    const next = leaveWalkParams(mergeStageParams(q('walk=1&at=s1&stage=level&level=l1'), { stage: 'out', levelId: null, spaceId: null }));
    expect(next.has('walk')).toBe(false);
    expect(next.has('at')).toBe(false);
    expect(next.get('stage')).toBe('out');
  });
});
