import { describe, expect, it } from 'vitest';
import { validateScript } from '../site/vsl.ts';
import {
  clock,
  FADE,
  opacities,
  sceneAt,
  toVtt,
  transformFor,
  type TimedScene,
} from '../src/vsl/timeline.ts';

const scenes: TimedScene[] = [
  { start: 0, end: 6, move: 'push-in', caption: 'A' },
  { start: 6, end: 10, move: 'pan-left', caption: 'B' },
  { start: 10, end: 14, move: 'none', caption: 'B' },
  { start: 14, end: 20, move: 'pull-out', caption: 'C' },
];

describe('sceneAt', () => {
  it('finds the owning scene, boundaries belong to the next scene', () => {
    expect(sceneAt(scenes, -1)).toBe(0);
    expect(sceneAt(scenes, 0)).toBe(0);
    expect(sceneAt(scenes, 5.999)).toBe(0);
    expect(sceneAt(scenes, 6)).toBe(1);
    expect(sceneAt(scenes, 19.9)).toBe(3);
    expect(sceneAt(scenes, 25)).toBe(3);
  });
});

describe('opacities', () => {
  it('shows only the owning scene away from boundaries', () => {
    expect(opacities(scenes, 3, false)).toEqual([1, 0, 0, 0]);
    expect(opacities(scenes, 20, false)).toEqual([0, 0, 0, 1]);
  });

  it('crossfades the next scene in over the previous one, the top layer never see-through', () => {
    const mid = opacities(scenes, 6, false);
    expect(mid[0]).toBe(1);
    expect(mid[1]).toBeCloseTo(0.5);
    const after = opacities(scenes, 6 + FADE / 2, false);
    expect(after).toEqual([0, 1, 0, 0]);
    for (let t = 0; t <= 20; t += 0.05) {
      const ops = opacities(scenes, t, false);
      const top = ops.reduce((acc, o, i) => (o > 0 ? i : acc), -1);
      expect(top).toBeGreaterThanOrEqual(0);
      // The layer beneath the topmost visible one is fully opaque, or the topmost one is.
      const below = ops.slice(0, top).some((o) => o === 1);
      expect(ops[top] === 1 || below, `t=${t}`).toBe(true);
    }
  });

  it('cuts without fades under reduced motion', () => {
    expect(opacities(scenes, 5.9, true)).toEqual([1, 0, 0, 0]);
    expect(opacities(scenes, 6, true)).toEqual([0, 1, 0, 0]);
  });
});

describe('transformFor', () => {
  it('moves from the start to the end pose', () => {
    expect(transformFor('push-in', 0, false)).toBe('scale(1)');
    expect(transformFor('push-in', 1, false)).toBe('scale(1.08)');
    expect(transformFor('pull-out', 0, false)).toBe('scale(1.08)');
    expect(transformFor('pull-out', 1, false)).toBe('scale(1)');
    expect(transformFor('pan-left', 0, false)).toBe('scale(1.08) translateX(1.75%)');
    expect(transformFor('pan-right', 1, false)).toBe('scale(1.08) translateX(1.75%)');
  });

  it('is identity for `none` and under reduced motion', () => {
    expect(transformFor('none', 0.5, false)).toBe('none');
    expect(transformFor('push-in', 0.5, true)).toBe('none');
  });
});

describe('toVtt and clock', () => {
  it('merges consecutive identical captions', () => {
    expect(toVtt(scenes)).toBe(
      'WEBVTT\n\n1\n00:00:00.000 --> 00:00:06.000\nA\n\n2\n00:00:06.000 --> 00:00:14.000\nB\n\n3\n00:00:14.000 --> 00:00:20.000\nC\n',
    );
  });

  it('formats m:ss', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(62)).toBe('1:02');
  });
});

describe('validateScript', () => {
  const ok = {
    id: 'homeowner',
    durationSec: 10,
    scenes: [
      { id: 'a', start: 0, end: 4, visual: { kind: 'shot', ref: 'H1' }, caption: 'x', vo: 'x' },
      { id: 'b', start: 4, end: 10, visual: { kind: 'title', ref: 'end' }, caption: 'y', vo: 'y' },
    ],
  };
  const bad = (patch: (s: typeof ok) => void) => {
    const copy = structuredClone(ok);
    patch(copy);
    return () => validateScript(copy, 'x.json', 'homeowner');
  };

  it('accepts a valid script', () => {
    expect(validateScript(structuredClone(ok), 'x.json', 'homeowner').scenes).toHaveLength(2);
  });

  it('rejects gaps, overlaps, a wrong total, unknown shots, kinds and moves', () => {
    expect(bad((s) => (s.scenes[1]!.start = 5))).toThrow(/gap or overlap/);
    expect(bad((s) => (s.scenes[1]!.start = 3))).toThrow(/gap or overlap/);
    expect(bad((s) => (s.durationSec = 12))).toThrow(/durationSec/);
    expect(bad((s) => ((s.scenes[0]!.visual as { ref: string }).ref = 'H99'))).toThrow(
      /unknown shot/,
    );
    expect(bad((s) => ((s.scenes[0]!.visual as { kind: string }).kind = 'gif'))).toThrow(
      /unknown visual kind/,
    );
    expect(bad((s) => ((s.scenes[0]!.visual as { move?: string }).move = 'zoom'))).toThrow(
      /unknown move/,
    );
    expect(bad((s) => (s.id = 'studio'))).toThrow(/id must be/);
  });
});
