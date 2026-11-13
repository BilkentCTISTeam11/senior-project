import { describe, expect, it } from 'vitest';
import { JUDGE_VIEWS } from './codes';
import { JUDGE_CHILD_FRAMES, JUDGE_FRAME_BYTES, JUDGE_MAX_BLOCKS, JUDGE_MAX_IMAGES, JUDGE_ROOT_FRAMES, pickJudgeImages, type JudgeKind } from './judge-images';

const frames = (count: number, bytes: number | ((index: number) => number) = 180_000) =>
  Array.from({ length: count }, (_, index) => ({ index, bytes: typeof bytes === 'number' ? bytes : bytes(index) }));
const BOTH = { before: true, after: true };
const KINDS: JudgeKind[] = ['ROOT', 'CHILD'];

describe('OC-08 judge image budget', () => {
  it('stays inside a capture-judge call for every number of frames, both kinds and every set of renders', () => {
    for (const kind of KINDS) {
      for (const renders of [BOTH, { before: true, after: false }, { before: false, after: true }, { before: false, after: false }]) {
        for (let count = 0; count <= 12; count++) {
          for (const bytes of [1, 180_000, 700_000, 3_000_000, JUDGE_FRAME_BYTES]) {
            const plan = pickJudgeImages({ kind, frames: frames(count, bytes), renders });
            const label = `${kind} ${count} frames of ${bytes} bytes`;
            expect(plan.images, label).toBe(plan.frames.length + plan.renders.length);
            expect(plan.images, label).toBeLessThanOrEqual(JUDGE_MAX_IMAGES);
            // One label per image and the task block.
            expect(plan.blocks, label).toBe(plan.images * 2 + 1);
            expect(plan.blocks, label).toBeLessThanOrEqual(JUDGE_MAX_BLOCKS);
            expect(plan.frameBytes, label).toBeLessThanOrEqual(JUDGE_FRAME_BYTES);
            expect(plan.frameBytes, label).toBe(plan.frames.length * bytes);
            expect(plan.frames.length, label).toBeLessThanOrEqual(kind === 'ROOT' ? JUDGE_ROOT_FRAMES : JUDGE_CHILD_FRAMES);
            // Ascending, each once, each a frame that was offered.
            expect([...new Set(plan.frames)].sort((a, b) => a - b), label).toEqual(plan.frames);
            expect(plan.frames.every((index) => index >= 0 && index < count), label).toBe(true);
          }
        }
      }
    }
    // The limits this budget was written for (`ai.client.ts`: 20 images, 48 blocks in a capture message).
    expect(JUDGE_MAX_IMAGES).toBe(20);
    expect(JUDGE_MAX_BLOCKS).toBe(48);
  });

  it('gives a root all of its frames and its six before renders', () => {
    for (let count = 0; count <= 12; count++) {
      const plan = pickJudgeImages({ kind: 'ROOT', frames: frames(count), renders: BOTH });
      expect(plan.frames).toEqual(Array.from({ length: count }, (_, i) => i));
      expect(plan.renders).toEqual(JUDGE_VIEWS.map((view) => ({ phase: 'before', view })));
      expect(plan.images).toBe(count + 6);
    }
    expect(pickJudgeImages({ kind: 'ROOT', frames: frames(12), renders: BOTH })).toMatchObject({ images: 18, blocks: 37, frameBytes: 12 * 180_000 });
  });

  it('gives a child at most eight frames, evenly spaced by index, and both render sets in order', () => {
    const expected: Record<number, number[]> = {
      0: [], 1: [0], 5: [0, 1, 2, 3, 4], 8: [0, 1, 2, 3, 4, 5, 6, 7],
      9: [0, 1, 2, 3, 5, 6, 7, 8], 10: [0, 1, 3, 4, 5, 6, 8, 9], 11: [0, 1, 3, 4, 6, 7, 9, 10], 12: [0, 2, 3, 5, 6, 8, 9, 11],
    };
    for (const [count, picked] of Object.entries(expected)) {
      expect(pickJudgeImages({ kind: 'CHILD', frames: frames(Number(count)), renders: BOTH }).frames, `${count} frames`).toEqual(picked);
    }
    const plan = pickJudgeImages({ kind: 'CHILD', frames: frames(12), renders: BOTH });
    expect(plan.renders).toEqual([...JUDGE_VIEWS.map((view) => ({ phase: 'before', view })), ...JUDGE_VIEWS.map((view) => ({ phase: 'after', view }))]);
    expect(plan).toMatchObject({ images: 20, blocks: 41 });
  });

  it('spaces by index, not by position in the list, and tolerates gaps, repeats and any order', () => {
    const shuffled = [7, 2, 11, 0, 5, 9, 3, 2, 7].map((index) => ({ index, bytes: 100 }));
    expect(pickJudgeImages({ kind: 'ROOT', frames: shuffled, renders: BOTH }).frames).toEqual([0, 2, 3, 5, 7, 9, 11]);
    expect(pickJudgeImages({ kind: 'CHILD', frames: frames(12).reverse(), renders: BOTH }).frames).toEqual([0, 2, 3, 5, 6, 8, 9, 11]);
  });

  it('drops frames evenly until the rest weigh at most 8 MB', () => {
    // Twelve frames of 1 MB: eight fit. The first and the last stay, the others are spread between them.
    const root = pickJudgeImages({ kind: 'ROOT', frames: frames(12, 1_000_000), renders: BOTH });
    expect(root.frames).toEqual([0, 2, 3, 5, 6, 8, 9, 11]);
    expect(root.frameBytes).toBe(8_000_000);
    // One byte more each and only seven fit.
    expect(pickJudgeImages({ kind: 'ROOT', frames: frames(12, 1_000_001), renders: BOTH }).frames).toEqual([0, 2, 4, 6, 7, 9, 11]);
    // Frames of 3 MB: two, the two ends. Of 5 MB: one, the middle one.
    expect(pickJudgeImages({ kind: 'CHILD', frames: frames(12, 3_000_000), renders: BOTH }).frames).toEqual([0, 11]);
    expect(pickJudgeImages({ kind: 'CHILD', frames: frames(12, 5_000_000), renders: BOTH }).frames).toEqual([5]);
    expect(pickJudgeImages({ kind: 'ROOT', frames: frames(1, JUDGE_FRAME_BYTES), renders: BOTH })).toMatchObject({ frames: [0], frameBytes: JUDGE_FRAME_BYTES });
  });

  it('leaves out a frame that can never be sent: heavier than the whole allowance, or without a usable size or index', () => {
    expect(pickJudgeImages({ kind: 'ROOT', frames: frames(3, JUDGE_FRAME_BYTES + 1), renders: BOTH })).toMatchObject({ frames: [], frameBytes: 0, images: 6, blocks: 13 });
    const odd = [
      { index: 0, bytes: 100 }, { index: 1, bytes: Number.NaN }, { index: 2, bytes: -5 }, { index: 3, bytes: Number.POSITIVE_INFINITY },
      { index: 4, bytes: 9_000_000 }, { index: -1, bytes: 100 }, { index: 1.5, bytes: 100 }, { index: Number.NaN, bytes: 100 }, { index: 6, bytes: 200 },
    ];
    expect(pickJudgeImages({ kind: 'CHILD', frames: odd, renders: BOTH })).toMatchObject({ frames: [0, 6], frameBytes: 300 });
  });

  it('sends only the render sets that exist, and never a root\'s after set', () => {
    expect(pickJudgeImages({ kind: 'ROOT', frames: frames(12), renders: { before: false, after: true } })).toMatchObject({ renders: [], images: 12, blocks: 25 });
    expect(pickJudgeImages({ kind: 'CHILD', frames: frames(12), renders: { before: false, after: true } }).renders).toEqual(JUDGE_VIEWS.map((view) => ({ phase: 'after', view })));
    expect(pickJudgeImages({ kind: 'CHILD', frames: frames(12), renders: { before: true, after: false } })).toMatchObject({ images: 14, blocks: 29 });
    expect(pickJudgeImages({ kind: 'CHILD', frames: [], renders: { before: false, after: false } })).toEqual({ frames: [], frameBytes: 0, renders: [], images: 0, blocks: 1 });
  });

  it('gives the same plan for the same input', () => {
    const input = { kind: 'CHILD' as const, frames: frames(11, (index) => 400_000 + index * 90_000), renders: BOTH };
    expect(pickJudgeImages(input)).toEqual(pickJudgeImages(structuredClone(input)));
  });
});
