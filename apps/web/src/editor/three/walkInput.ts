export type WalkDir = 'f' | 'b' | 'l' | 'r' | 'tl' | 'tr' | 'run';

export interface ScreenInput {
  /** x = strafe right; z = forward. */
  move: [x: number, z: number];
  /** Left is positive, matching the Q key. */
  turn: number;
  run: boolean;
}

export interface ResolvedWalkInput {
  forward: number;
  strafe: number;
  turn: number;
  run: boolean;
}

export const screenWalkInput: ScreenInput = { move: [0, 0], turn: 0, run: false };
export const walkKeys = new Set<WalkDir>();
const listeners = new Set<() => void>();
const turnHeld = { left: false, right: false };

export function resolveWalkInput(keys: ReadonlySet<WalkDir>, screen: ScreenInput): ResolvedWalkInput {
  const forward = (keys.has('f') ? 1 : 0) - (keys.has('b') ? 1 : 0) + screen.move[1];
  const strafe = (keys.has('r') ? 1 : 0) - (keys.has('l') ? 1 : 0) + screen.move[0];
  const length = Math.hypot(forward, strafe);
  const scale = length > 1 ? 1 / length : 1;
  return {
    forward: forward * scale,
    strafe: strafe * scale,
    turn: Math.max(-1, Math.min(1, (keys.has('tl') ? 1 : 0) - (keys.has('tr') ? 1 : 0) + screen.turn)),
    run: keys.has('run') || screen.run,
  };
}

export function setScreenWalkInput(patch: Partial<ScreenInput>): void {
  if (patch.move) screenWalkInput.move = [clamp(patch.move[0]), clamp(patch.move[1])];
  if (patch.turn !== undefined) screenWalkInput.turn = clamp(patch.turn);
  if (patch.run !== undefined) screenWalkInput.run = patch.run;
  notifyWalkInput();
}

/** Both on-screen turn buttons can be down at once (two fingers): the turn is the difference. */
export function setScreenTurn(side: 'left' | 'right', held: boolean): void {
  turnHeld[side] = held;
  setScreenWalkInput({ turn: (turnHeld.left ? 1 : 0) - (turnHeld.right ? 1 : 0) });
}

export function setWalkKey(direction: WalkDir, held: boolean): void {
  if (held) walkKeys.add(direction);
  else walkKeys.delete(direction);
  notifyWalkInput();
}

export function clearWalkInput(): void {
  walkKeys.clear();
  turnHeld.left = turnHeld.right = false;
  screenWalkInput.move = [0, 0];
  screenWalkInput.turn = 0;
  screenWalkInput.run = false;
  notifyWalkInput();
}

export function subscribeWalkInput(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notifyWalkInput(): void {
  listeners.forEach((listener) => listener());
}

function clamp(value: number): number {
  return Math.max(-1, Math.min(1, value));
}
