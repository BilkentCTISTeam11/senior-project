import { describe, expect, it } from 'vitest';
import { type MotionGroup } from '@keyif/scene-engine';
import { easeInOutCubic, STAGGER_TOTAL_MS, StorageAnimator, TRANSITION_MS } from './storageAnimation';
import { applyFillSceneCap } from './storageFillState';

const hinge = (key: string): MotionGroup => ({ key, kind: 'HINGE', partKeys: [], zones: [] });
const slide = (key: string): MotionGroup => ({ key, kind: 'SLIDE', partKeys: [], zones: [] });
const pull = (key: string): MotionGroup => ({ key, kind: 'PULL', partKeys: [], zones: [] });

describe('storageAnimation', () => {
  it('easeInOutCubic runs 0 to 1 with the midpoint at 0.5', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBe(0.5);
    expect(easeInOutCubic(0.25)).toBeLessThan(0.25);
  });

  it('step allocates nothing per frame: it returns the same record every time', () => {
    const a = new StorageAnimator([hinge('h'), pull('p')]);
    a.setTargets({ h: 1, p: 1 }, 0, false);
    const first = a.step(100);
    expect(a.step(200)).toBe(first);
    expect(first.h).toBeGreaterThan(0);
  });

  it('uses 350 / 400 / 300 ms for hinge, slide and pull', () => {
    const run = (g: MotionGroup, to: number) => {
      const a = new StorageAnimator([g]);
      a.setTargets({ [g.key]: to }, 0, false);
      return (ms: number) => a.step(ms)[g.key]!;
    };
    const h = run(hinge('h'), 1);
    expect(h(349)).toBeLessThan(1);
    expect(h(350)).toBe(1);
    const s = run(slide('s'), 1000);
    expect(s(399)).toBeLessThan(1000);
    expect(s(400)).toBe(1000);
    const p = run(pull('p'), 1);
    expect(p(299)).toBeLessThan(1);
    expect(p(300)).toBe(1);
    expect(TRANSITION_MS).toEqual({ HINGE: 350, SLIDE: 400, PULL: 300 });
  });

  it('staggers changed groups by 40 ms and never past 600 ms in total', () => {
    const groups = Array.from({ length: 20 }, (_, i) => hinge(`h${i}`));
    const a = new StorageAnimator(groups);
    a.setTargets(Object.fromEntries(groups.map((g) => [g.key, 1])), 0, false);
    expect(a.step(0).h1).toBe(0);
    expect(a.step(40).h0).toBeGreaterThan(0);
    expect(a.step(40).h1).toBe(0);
    expect(a.step(STAGGER_TOTAL_MS).h19).toBe(1);
  });

  it('is interruptible: a new target starts from the current value', () => {
    const a = new StorageAnimator([hinge('h')]);
    a.setTargets({ h: 1 }, 0, false);
    const mid = a.step(150).h!;
    a.setTargets({ h: 0 }, 150, false);
    expect(a.step(150).h).toBeCloseTo(mid, 9);
    expect(a.step(150 + 350).h).toBe(0);
    expect(a.closed).toBe(true);
  });

  it('reduced motion: no duration, no stagger, the state still changes', () => {
    const groups = [hinge('a'), hinge('b'), hinge('c')];
    const a = new StorageAnimator(groups);
    a.setTargets({ a: 1, b: 1, c: 1 }, 100, true);
    expect(a.idle).toBe(true);
    expect(a.value('c')).toBe(1);
  });

  it('starts at the given initial targets without animating', () => {
    const a = new StorageAnimator([hinge('h')], { h: 1 });
    expect(a.idle).toBe(true);
    expect(a.value('h')).toBe(1);
    expect(a.closed).toBe(false);
  });
});

describe('fill scene cap', () => {
  it('keeps the nearest items within the cap and drops that one and every farther one', () => {
    const on: Record<string, boolean> = {};
    const e = (id: string, distance: number, wanted: number) => ({ distance, wanted, setEnabled: (v: boolean) => (on[id] = v) });
    applyFillSceneCap([e('far', 9, 100), e('near', 1, 300), e('mid', 4, 300)], 500);
    expect(on).toEqual({ near: true, mid: false, far: false });
  });
});
