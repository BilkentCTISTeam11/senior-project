import { describe, expect, it } from 'vitest';
import { AI_LEASE_SCOPES, AI_TOKEN_CAPS } from '../ai/ai.types';
import { PHOTO_MODEL_CALL_LIMITS, PHOTO_MODEL_FEATURE, PHOTO_MODEL_LEASE_SCOPE, PHOTO_MODEL_LEASE_TTL_MS, photoModelOperationId } from './call-limits';

/** OC-10a part 5: the job's call limits are the spec's part 0 numbers and fit what the client admits. */
describe('photo model call limits', () => {
  it('draft, repair and fix: 12 000 tokens and 135 s; frame, frame fix (the whole frame again) and revise: 32 000 tokens and 365 s', () => {
    expect(PHOTO_MODEL_CALL_LIMITS).toEqual({
      draft: { maxTokens: 12_000, timeoutMs: 135_000 }, repair: { maxTokens: 12_000, timeoutMs: 135_000 },
      fix: { maxTokens: 12_000, timeoutMs: 135_000 }, frameFix: { maxTokens: 32_000, timeoutMs: 365_000 },
      frame: { maxTokens: 32_000, timeoutMs: 365_000 }, revise: { maxTokens: 32_000, timeoutMs: 365_000 },
    });
  });
  it('the rule behind them, on the spike\'s maxima: 1.5 x the longest call, 1.25 x the most output tokens, rounded up', () => {
    // Part 0: first draft 88 s and 8 385 tokens at most; owner's revision 242 s and 23 249 tokens.
    expect(Math.ceil((88 * 1.5) / 5) * 5).toBe(135);
    expect(Math.ceil((242 * 1.5) / 5) * 5).toBe(365);
    expect(8_385 * 1.25).toBeLessThanOrEqual(12_000);
    expect(23_249 * 1.25).toBeLessThanOrEqual(32_000);
  });
  it('every task fits the client: its cap is at most the feature\'s, and its deadline ends 5 s or more before the build lease', () => {
    expect([PHOTO_MODEL_FEATURE, PHOTO_MODEL_LEASE_SCOPE]).toEqual(['capture-build', 'build']);
    expect((AI_LEASE_SCOPES.build.features as readonly string[]).includes(PHOTO_MODEL_FEATURE)).toBe(true);
    expect(PHOTO_MODEL_LEASE_TTL_MS).toBe(400_000);
    for (const limits of Object.values(PHOTO_MODEL_CALL_LIMITS)) {
      expect(limits.maxTokens).toBeLessThanOrEqual(AI_TOKEN_CAPS[PHOTO_MODEL_FEATURE]);
      expect(limits.timeoutMs).toBeLessThanOrEqual(PHOTO_MODEL_LEASE_TTL_MS - 5_000);
    }
    // The spec's "deadline + 35 s".
    expect(PHOTO_MODEL_LEASE_TTL_MS - PHOTO_MODEL_CALL_LIMITS.frame.timeoutMs).toBe(35_000);
  });
  it('one operation id per run, in the client\'s pattern; an id the client would refuse throws here', () => {
    const pattern = /^[a-zA-Z0-9_-]{1,128}$/;
    const uuid = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
    expect(photoModelOperationId(uuid)).toBe(`pm-${uuid}`);
    expect(pattern.test(photoModelOperationId(uuid))).toBe(true);
    expect(pattern.test(photoModelOperationId('a'.repeat(125)))).toBe(true);
    for (const bad of ['', 'a'.repeat(126), 'run:1', 'run 1', 'run/1']) expect(() => photoModelOperationId(bad)).toThrow();
  });
});
