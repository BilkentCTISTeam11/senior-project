import { describe, expect, it } from 'vitest';
import {
  clearWalkInput,
  resolveWalkInput,
  screenWalkInput,
  setScreenTurn,
  setScreenWalkInput,
  setWalkKey,
  type ScreenInput,
  type WalkDir,
  walkKeys,
} from './walkInput';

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

describe('shared walk input', () => {
  it('keeps two held turn buttons apart: they cancel, and releasing one leaves the other turning', () => {
    clearWalkInput();
    setScreenTurn('left', true);
    expect(screenWalkInput.turn).toBe(1);
    setScreenTurn('right', true);
    expect(screenWalkInput.turn).toBe(0);
    setScreenTurn('left', false);
    expect(screenWalkInput.turn).toBe(-1);
    setScreenTurn('right', false);
    expect(screenWalkInput.turn).toBe(0);
  });

  it('clearWalkInput drops keys, joystick, run and held turn buttons (a tour ended mid-press)', () => {
    setWalkKey('f', true);
    setScreenTurn('left', true);
    setScreenWalkInput({ move: [0.5, 1], run: true });
    clearWalkInput();
    expect(walkKeys.size).toBe(0);
    expect(screenWalkInput).toEqual({ move: [0, 0], turn: 0, run: false });
    // The forgotten "left" must not resurface when the other button is used next.
    setScreenTurn('right', true);
    expect(screenWalkInput.turn).toBe(-1);
    clearWalkInput();
  });
});
