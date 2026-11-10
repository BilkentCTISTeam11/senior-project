import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFrameGate, type Frameloop } from './frameGate';

/** CV2-20 20b review M1: the render loop must never be left at 'never'. */
function setup(initial: Frameloop = 'always') {
  let loop: Frameloop = initial;
  const calls: string[] = [];
  const gate = createFrameGate(
    {
      getLoop: () => loop,
      setLoop: (value) => {
        loop = value;
        calls.push(`set:${value}`);
      },
      resume: () => calls.push('resume'),
    },
    5000,
  );
  return { gate, calls, loop: () => loop };
}
const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createFrameGate', () => {
  it('pauses, then restores the loop it found and asks for a frame', async () => {
    const { gate, loop, calls } = setup('demand');
    const task = deferred();
    gate.pause(task.promise);
    expect(loop()).toBe('never');
    expect(gate.pending).toBe(1);
    task.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(loop()).toBe('demand');
    expect(calls).toEqual(['set:never', 'set:demand', 'resume']);
    expect(gate.pending).toBe(0);
  });

  it('two overlapping pauses: the loop saved at the FIRST one comes back once, after the LAST completes (never the "never" a second pause would read)', async () => {
    const { gate, loop } = setup('always');
    const a = deferred();
    const b = deferred();
    gate.pause(a.promise);
    gate.pause(b.promise);
    expect(gate.pending).toBe(2);
    b.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(loop()).toBe('never'); // a is still pending
    a.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(loop()).toBe('always');
  });

  it('a rejected task resumes too', async () => {
    const { gate, loop } = setup();
    const task = deferred();
    gate.pause(task.promise);
    task.reject(new Error('compile failed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(loop()).toBe('always');
  });

  it('a task that never settles is forced to resume after 5 s, and a late settle changes nothing', async () => {
    const { gate, loop, calls } = setup();
    const task = deferred();
    gate.pause(task.promise);
    await vi.advanceTimersByTimeAsync(4999);
    expect(loop()).toBe('never');
    await vi.advanceTimersByTimeAsync(2);
    expect(loop()).toBe('always');
    const before = calls.length;
    task.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(before);
    expect(gate.pending).toBe(0);
  });

  it('after dispose (the viewport unmounted) nothing is touched', async () => {
    const { gate, calls } = setup();
    const task = deferred();
    gate.pause(task.promise);
    gate.dispose();
    const before = calls.length;
    task.resolve();
    await vi.advanceTimersByTimeAsync(6000);
    expect(calls).toHaveLength(before);
    gate.pause(Promise.resolve());
    expect(calls).toHaveLength(before);
  });

  it('revive undoes dispose (React StrictMode runs the cleanup and then the effect again on the same instance)', async () => {
    const { gate, loop } = setup('demand');
    gate.dispose();
    gate.revive();
    const task = deferred();
    gate.pause(task.promise);
    expect(loop()).toBe('never');
    task.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(loop()).toBe('demand');
  });

  it('a pause after a completed one saves the loop afresh', async () => {
    const { gate, loop } = setup('always');
    gate.pause(Promise.resolve());
    await vi.advanceTimersByTimeAsync(0);
    expect(loop()).toBe('always');
    gate.pause(Promise.resolve());
    await vi.advanceTimersByTimeAsync(0);
    expect(loop()).toBe('always');
  });
});
