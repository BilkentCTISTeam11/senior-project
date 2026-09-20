import { describe, expect, it } from 'vitest';
import { resolveWalkInput, type ScreenInput, type WalkDir } from './walkInput';

const screen = (patch: Partial<ScreenInput> = {}): ScreenInput => ({ move: [0, 0], turn: 0, run: false, ...patch });
const keys = (...directions: WalkDir[]) => new Set(directions);

describe('resolveWalkInput', () => {
  it('resolves keyboard-only input and opposite keys cancelling', () => {
    const diagonal = resolveWalkInput(keys('f', 'r'), screen());
    expect(diagonal.forward).toBeCloseTo(Math.SQRT1_2);
    expect(diagonal.strafe).toBeCloseTo(Math.SQRT1_2);
    expect(resolveWalkInput(keys('f', 'b'), screen())).toMatchObject({ forward: 0, strafe: 0 });
  });

  it('resolves screen-only input and normalizes diagonals', () => {
    expect(resolveWalkInput(keys(), screen({ move: [0.4, -0.5], turn: -1 }))).toEqual({ forward: -0.5, strafe: 0.4, turn: -1, run: false });
    const diagonal = resolveWalkInput(keys(), screen({ move: [1, 1] }));
    expect(Math.hypot(diagonal.forward, diagonal.strafe)).toBeCloseTo(1);
  });

  it('sums keyboard and screen input before clamping, including turn and run', () => {
    const input = resolveWalkInput(keys('f', 'tl'), screen({ move: [1, 1], turn: 1, run: true }));
    expect(Math.hypot(input.forward, input.strafe)).toBeCloseTo(1);
    expect(input.turn).toBe(1);
    expect(input.run).toBe(true);
    expect(resolveWalkInput(keys('run'), screen()).run).toBe(true);
  });

  it('returns an idle input when no source is active', () => {
    expect(resolveWalkInput(keys(), screen())).toEqual({ forward: 0, strafe: 0, turn: 0, run: false });
  });
});
