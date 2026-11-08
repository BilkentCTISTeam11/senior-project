import { describe, expect, it } from 'vitest';
import {
  clearWalkInput,
  LOOK_TURN_THRESHOLD,
  lookTurn,
  lookTurnDirection,
  resolveWalkInput,
  screenWalkInput,
  walkObstacles,
  setScreenTurn,
  setLookTurn,
  setScreenWalkInput,
  setWalkKey,
  subscribeWalkInput,
  type ScreenInput,
  type WalkDir,
  walkKeys,
  yawDelta,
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

describe('look turn (mouse or finger), shown on the turn buttons', () => {
  it('yawDelta is the short way round, also across the ±π wrap of the heading', () => {
    expect(yawDelta(0.5, 0.7)).toBeCloseTo(0.2);
    expect(yawDelta(0.7, 0.5)).toBeCloseTo(-0.2);
    // Turning left past +π lands at the far negative end: a small turn, not a full circle back.
    expect(yawDelta(Math.PI - 0.05, -Math.PI + 0.05)).toBeCloseTo(0.1);
    expect(yawDelta(-Math.PI + 0.05, Math.PI - 0.05)).toBeCloseTo(-0.1);
    expect(yawDelta(1, 1)).toBe(0);
  });

  it('lookTurnDirection: left is positive, right negative, jitter is nothing', () => {
    expect(lookTurnDirection(0.3)).toBe(1);
    expect(lookTurnDirection(-0.3)).toBe(-1);
    expect(lookTurnDirection(0)).toBe(0);
    expect(lookTurnDirection(LOOK_TURN_THRESHOLD / 2)).toBe(0);
    expect(lookTurnDirection(-LOOK_TURN_THRESHOLD / 2)).toBe(0);
  });

  it('notifies only when the direction changes, never drives the camera, and is cleared with the input', () => {
    clearWalkInput();
    let notified = 0;
    const unsubscribe = subscribeWalkInput(() => notified++);
    setLookTurn(1);
    setLookTurn(1);
    expect(notified).toBe(1);
    expect(lookTurn.dir).toBe(1);
    // Display only: the resolved input (what moves the camera) is untouched.
    expect(resolveWalkInput(walkKeys, screenWalkInput).turn).toBe(0);
    setLookTurn(-1);
    expect(notified).toBe(2);
    clearWalkInput();
    expect(lookTurn.dir).toBe(0);
    unsubscribe();
  });
});

describe('walkObstacles (P3-2g-i)', () => {
  const base = { shape: 'RECT' as const, x: 2, z: 1, width: 2, depth: 0.1, rotationY: 0 };
  it('skips a hanging wall and keeps columns and full-height walls', () => {
    const obstacles = walkObstacles([
      { ...base, id: 'full', kind: 'WALL' },
      { ...base, id: 'beam', kind: 'WALL', drop: 0.4 },
      { ...base, id: 'col', kind: 'COLUMN', width: 0.3, depth: 0.3 },
    ]);
    expect(obstacles).toHaveLength(2);
  });
  it('is empty without structures', () => {
    expect(walkObstacles(undefined)).toEqual([]);
  });
});
