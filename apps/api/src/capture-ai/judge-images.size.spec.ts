import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureRequestSize } from '../ai/ai.client';
import { AI_CAPTURE_IMAGE_DATA_CHARS, type AiRequest } from '../ai/ai.types';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { evidenceSet, frame, manifest, rootLineage, ROOT, sha256 } from './__fixtures__/judge';
import { CaptureJudgeRunner } from './capture-judge.runner';
import { CaptureJudgeService } from './capture-judge.service';
import { judgeAnswerOf, type StoredJudgement } from './judge-answer';
import { base64Chars, pickJudgeImages } from './judge-images';
import { judgeMessage } from './judge-rules';

/**
 * OC-08 08b-1 review m6: the 12 MiB of base64 image data a capture call may carry (the client refuses more with
 * AI_INPUT_TOO_LARGE) against the picker. The frames' 8 MB allowance alone let frames plus legal renders (each under the
 * reader's 512 kB cap) pass 12 MiB. Now the renders are read first and the frames fill only what they leave, dropped evenly as
 * before. Adapted from the reviewer's proof (/tmp/claude-08b1-review/size.test.ts).
 */
const LIMIT = AI_CAPTURE_IMAGE_DATA_CHARS;
function jpeg(n: number) { const b = Buffer.alloc(n, 7); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; return b; }
function png(n: number) { const b = Buffer.alloc(n, 7); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); return b; }
const imageChars = (msg: ReturnType<typeof judgeMessage>) => captureRequestSize({ messages: [msg as Parameters<typeof captureRequestSize>[0]['messages'][number]] }, Number.POSITIVE_INFINITY).imageDataChars;

describe('m6: the frames are sized to what the renders leave of 12 MiB', () => {
  it('the client\'s limit is 12 MiB of base64', () => {
    expect(LIMIT).toBe(12 * 1_048_576);
    expect(base64Chars(999_000)).toBe(Buffer.alloc(999_000).toString('base64').length);
    expect(base64Chars(1)).toBe(4);
  });

  it.each([
    // [kind, frame size, render size, renders, frames without the render sizes, frames with them]
    ['CHILD: 8 frames under 8 MB + 12 renders of 130 kB', 'CHILD', 999_000, 130_000, { before: true, after: true }, 8, 7],
    ['ROOT: 12 frames under 8 MB + 6 renders of 260 kB', 'ROOT', 666_000, 260_000, { before: true, after: false }, 12, 11],
  ] as const)('%s: cut to fit, never over the limit', (_name, kind, frameSize, renderSize, renders, before, after) => {
    const frames = Array.from({ length: 12 }, (_, index) => ({ index, bytes: frameSize }));
    const first = pickJudgeImages({ kind, frames, renders });
    expect(first.frames).toHaveLength(before);
    const tooBig = judgeMessage(kind, first.frames.map(() => jpeg(frameSize)), first.renders.map((r) => ({ ...r, data: png(renderSize) })), 'task');
    expect(imageChars(tooBig)).toBeGreaterThan(LIMIT);

    const plan = pickJudgeImages({ kind, frames, renders, renderBytes: first.renders.map(() => renderSize) });
    expect(plan.frames).toHaveLength(after);
    expect(plan.renders).toEqual(first.renders);
    // Still spread over the whole set, first and last included.
    expect(plan.frames[0]).toBe(0);
    expect(plan.frames.at(-1)).toBe(11);
    const msg = judgeMessage(kind, plan.frames.map(() => jpeg(frameSize)), plan.renders.map((r) => ({ ...r, data: png(renderSize) })), 'task');
    expect(imageChars(msg)).toBeLessThanOrEqual(LIMIT);
  });

  it('exactly at the limit is allowed, one frame byte over is not', () => {
    const renderBytes = Array.from({ length: 6 }, () => 300_000);
    const left = LIMIT - renderBytes.reduce((sum, bytes) => sum + base64Chars(bytes), 0);
    const fits = (left / 4) * 3;
    expect(pickJudgeImages({ kind: 'ROOT', frames: [{ index: 0, bytes: fits }], renders: { before: true, after: false }, renderBytes }).frames).toEqual([0]);
    expect(pickJudgeImages({ kind: 'ROOT', frames: [{ index: 0, bytes: fits + 1 }], renders: { before: true, after: false }, renderBytes }).frames).toEqual([]);
  });

  it('pure: the same input gives the same plan, and the inputs are not changed', () => {
    const input = { kind: 'CHILD' as const, frames: Array.from({ length: 12 }, (_, index) => ({ index, bytes: 999_000 })), renders: { before: true, after: true }, renderBytes: Array.from({ length: 12 }, () => 130_000) };
    const copy = structuredClone(input);
    expect(pickJudgeImages(input)).toEqual(pickJudgeImages(copy));
    expect(input).toEqual(copy);
  });

  describe('through the runner', () => {
    beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-11-14T12:00:00Z'), toFake: ['Date'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('a child-sized set with heavy renders is judged with a message under the limit, never AI_INPUT_TOO_LARGE', async () => {
      const store = new FakeJudgeStore();
      store.lineages.set(ROOT, rootLineage([], { repairMetadata: { schemaVersion: 1, before: manifest(ROOT, 'before') } }));
      store.candidateIds = [ROOT];
      const data = Array.from({ length: 12 }, (_, index) => frame(index, 666_000));
      const set = evidenceSet({ frames: data.map((buffer) => ({ width: 1280, height: 960, bytes: buffer.length, sha256: sha256(buffer) })) });
      const evidence = { enabled: true, forAsset: vi.fn(async () => [set]), readFrames: vi.fn(async () => data), assertObjectCaptureConsent: vi.fn(async () => 1) };
      // Renders of 260 kB (legal: under 512 kB), whose sha the manifest does not need to match here: only sizes matter.
      const reader = { reviewStorageConfigured: true, getReviewObject: vi.fn(async () => ({ data: png(260_000), width: 256, height: 256 })) };
      const config = {
        isTest: true, captureJudgeEnabled: true, ai: { model: 'claude-haiku-5-5', leaseTtlSeconds: 120 },
        aiCapture: { precheckModel: 'x', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
      };
      const generate = vi.fn(async (request: AiRequest<StoredJudgement>) => {
        // What the client checks first: the image data of the request.
        const size = captureRequestSize(request as never, 1_048_576);
        if (size.imageDataChars > LIMIT) throw new Error('AI_INPUT_TOO_LARGE');
        return { data: request.parse({ score: 50 }), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 };
      });
      const service = new CaptureJudgeService(store as never, evidence as never, reader as never, config as never, { required: { OBJECT_CAPTURE: 1 } } as never, { record: vi.fn() } as never);
      const runner = new CaptureJudgeRunner(store as never, service, { generate, captureCeilings: async () => ({ app: false, capture: false, vendor: false }) } as never,
        evidence as never, reader as never, config as never);
      expect(await runner.runOnce()).toMatchObject({ outcomes: ['done'] });
      const images = generate.mock.calls[0]![0].messages[0]!.content.filter((block) => block.type === 'image');
      expect(images).toHaveLength(11 + 6);
    });
  });
});

describe('m4: control characters never reach the stored note', () => {
  it('a NUL (which a Postgres text column refuses) and other control characters become spaces before the cut', () => {
    expect(judgeAnswerOf({ score: 50, noteTr: 'a\u0000b' })!.noteTr).toBe('a b');
    expect(judgeAnswerOf({ score: 50, noteTr: '\u0000\u0007İyi.\r\n\tArka\u001b[31m açık.\u007f' })!.noteTr).toBe('İyi. Arka [31m açık.');
    expect(/\p{Cc}/u.test(judgeAnswerOf({ score: 50, noteTr: 'x'.repeat(399) + '\u0000'.repeat(10) + 'y' })!.noteTr)).toBe(false);
  });
});
