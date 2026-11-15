import { describe, expect, it } from 'vitest';
import { AI_LEASE_SCOPES, AI_TOKEN_CAPS } from '../ai/ai.types';
import { PHOTO_MODEL_CALL_LIMITS, PHOTO_MODEL_FEATURE, PHOTO_MODEL_LEASE_SCOPE, PHOTO_MODEL_LEASE_TTL_MS, photoModelOperationId } from './call-limits';

/** OC-10a part 5: the job's call limits are the spec's part 0 numbers and fit what the client admits. */
describe('photo model call limits', () => {
  it('draft, repair and fix: 14 000 tokens and 173 s (part 4\'s measurement); frame, frame fix (the whole frame again) and revise: 32 000 tokens and 365 s', () => {
    expect(PHOTO_MODEL_CALL_LIMITS).toEqual({
      draft: { maxTokens: 14_000, timeoutMs: 173_000 }, repair: { maxTokens: 14_000, timeoutMs: 173_000 },
      fix: { maxTokens: 14_000, timeoutMs: 173_000 }, frameFix: { maxTokens: 32_000, timeoutMs: 365_000 },
      frame: { maxTokens: 32_000, timeoutMs: 365_000 }, revise: { maxTokens: 32_000, timeoutMs: 365_000 },
    });
  });
  it('the rule behind the long tasks, on the spike\'s maxima: 1.5 x the longest call, 1.25 x the most output tokens, rounded up; the draft\'s limits never fall below part 0\'s', () => {
    // Part 0: owner's revision 242 s and 23 249 tokens; first draft 88 s and 8 385 tokens (re-measured higher in part 4).
    expect(Math.ceil((242 * 1.5) / 5) * 5).toBe(365);
    expect(23_249 * 1.25).toBeLessThanOrEqual(32_000);
    expect(PHOTO_MODEL_CALL_LIMITS.draft.timeoutMs).toBeGreaterThanOrEqual(88 * 1.5 * 1000);
    expect(PHOTO_MODEL_CALL_LIMITS.draft.maxTokens).toBeGreaterThanOrEqual(8_385 * 1.25);
    // The short tasks stay short: under the long ones on both numbers.
    expect(PHOTO_MODEL_CALL_LIMITS.draft.timeoutMs).toBeLessThan(PHOTO_MODEL_CALL_LIMITS.revise.timeoutMs);
    expect(PHOTO_MODEL_CALL_LIMITS.draft.maxTokens).toBeLessThan(PHOTO_MODEL_CALL_LIMITS.revise.maxTokens);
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
