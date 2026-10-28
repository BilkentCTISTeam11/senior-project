import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ESC_ECHO_MS,
  reduceWalkLock,
  type WalkLockEvent,
  type WalkLockState,
  walkExitsOnKey,
  walkLock,
} from './walkLock';

const locked: WalkLockEvent = { type: 'lockChange', locked: true };
const unlocked: WalkLockEvent = { type: 'lockChange', locked: false };
const error: WalkLockEvent = { type: 'lockError' };

function run(events: WalkLockEvent[], from: WalkLockState = 'idle'): WalkLockState {
  return events.reduce(reduceWalkLock, from);
}

describe('walk lock state machine', () => {
  it('locks on the first click and pauses when the browser releases the lock (Esc)', () => {
    expect(run([locked])).toBe('locked');
    expect(run([locked, unlocked])).toBe('paused');
  });

  it('resumes from the pause card with a new lock, as often as needed', () => {
    expect(run([locked, unlocked, locked])).toBe('locked');
    expect(run([locked, unlocked, locked, unlocked])).toBe('paused');
  });

  it('does not pause before the first lock, nor from drag-look', () => {
    expect(run([unlocked])).toBe('idle');
    expect(run([error, unlocked])).toBe('dragLook');
  });

  it('falls back to drag-look when the lock is refused, from idle or from the pause card', () => {
    expect(run([error])).toBe('dragLook');
    expect(run([locked, unlocked, error])).toBe('dragLook');
  });

  it('ignores a stray error while the pointer is locked and recovers if a lock does arrive later', () => {
    expect(run([locked, error])).toBe('locked');
    expect(run([error, locked])).toBe('locked');
  });
});

describe('walk exit keys', () => {
  it('Q leaves the tour in every state', () => {
    for (const s of ['idle', 'locked', 'paused', 'dragLook'] as const) {
      expect(walkExitsOnKey(s, 'KeyQ')).toBe(true);
    }
  });

  it('Esc leaves unless the pointer is locked (the browser eats the first one)', () => {
    expect(walkExitsOnKey('locked', 'Escape')).toBe(false);
    expect(walkExitsOnKey('paused', 'Escape')).toBe(true);
    expect(walkExitsOnKey('idle', 'Escape')).toBe(true);
    expect(walkExitsOnKey('dragLook', 'Escape')).toBe(true);
  });

  it('other keys never leave', () => {
    expect(walkExitsOnKey('paused', 'KeyW')).toBe(false);
  });
});

describe('walkLock store', () => {
  afterEach(() => walkLock.reset());

  it('notifies subscribers only on a real change and resets to idle', () => {
    const listener = vi.fn();
    const off = walkLock.subscribe(listener);
    walkLock.dispatch(locked);
    walkLock.dispatch(locked);
    expect(listener).toHaveBeenCalledTimes(1);
    walkLock.dispatch(unlocked);
    expect(walkLock.get()).toBe('paused');
    walkLock.reset();
    expect(walkLock.get()).toBe('idle');
    expect(listener).toHaveBeenCalledTimes(3);
    off();
    walkLock.dispatch(locked);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('treats an Esc keydown right after the lock loss as the same Esc, but a later one as the second', () => {
    walkLock.dispatch(locked);
    walkLock.dispatch(unlocked, 1000);
    expect(walkLock.isEscEcho(1000 + ESC_ECHO_MS - 1)).toBe(true);
    expect(walkLock.isEscEcho(1000 + ESC_ECHO_MS + 1)).toBe(false);
  });

  it('has no Esc echo outside the paused state', () => {
    expect(walkLock.isEscEcho()).toBe(false);
  });
});
