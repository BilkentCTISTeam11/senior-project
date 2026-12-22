import { describe, expect, it } from 'vitest';
import { JUDGE_FLAW_CODES } from './codes';
import {
  adminReviewHold, holdHides, holdModeOf, majorStructuralFlaws, REVIEW_GATE_STRUCTURAL_FLAWS, reviewGate, vendorHoldOf, type ReviewHold,
} from './review-gate';

/** OC-11 part A: `gate-v1` over a table of cases (spec 8.1). No database, no network. */
const flaw = (code: string, severity: 'major' | 'minor' = 'major', view = 'back') => ({ code, view, severity });
const at = (score: number, ...flaws: ReturnType<typeof flaw>[]) => ({ score, flaws });

describe('reviewGate (gate-v1, line 50, band 43 to 56)', () => {
  it('each structural flaw, when major, holds a score under the band; the texture and light flaws never do', () => {
    for (const code of JUDGE_FLAW_CODES) {
      const structural = (REVIEW_GATE_STRUCTURAL_FLAWS as readonly string[]).includes(code);
      expect(reviewGate(at(30, flaw(code)), null, 50)).toEqual(structural ? { kind: 'HOLD', flaws: [code] } : { kind: 'OPEN', reason: 'NO_STRUCTURAL_FLAW' });
      // Minor: never counts.
      expect(reviewGate(at(30, flaw(code, 'minor')), null, 50)).toEqual({ kind: 'OPEN', reason: 'NO_STRUCTURAL_FLAW' });
    }
  });

  it('the structural list is the spec\'s six codes, all in the closed list', () => {
    expect([...REVIEW_GATE_STRUCTURAL_FLAWS].sort()).toEqual(['HOLE', 'MELTED_SURFACE', 'MISSING_PART', 'OPEN_BACK_VISIBLE', 'SURROUNDINGS_FUSED', 'WRONG_PROPORTION']);
    for (const code of REVIEW_GATE_STRUCTURAL_FLAWS) expect(JUDGE_FLAW_CODES).toContain(code);
  });

  it('the three score ranges with a major structural flaw', () => {
    expect(reviewGate(at(0, flaw('HOLE')), null, 50).kind).toBe('HOLD');
    expect(reviewGate(at(42, flaw('HOLE')), null, 50).kind).toBe('HOLD');
    expect(reviewGate(at(43, flaw('HOLE')), null, 50)).toEqual({ kind: 'CONFIRM' });
    expect(reviewGate(at(48, flaw('HOLE')), null, 50)).toEqual({ kind: 'CONFIRM' });
    expect(reviewGate(at(56, flaw('HOLE')), null, 50)).toEqual({ kind: 'CONFIRM' });
    expect(reviewGate(at(57, flaw('HOLE')), null, 50)).toEqual({ kind: 'OPEN', reason: 'SCORE' });
    expect(reviewGate(at(100, flaw('HOLE')), null, 50)).toEqual({ kind: 'OPEN', reason: 'SCORE' });
  });

  it('a low score from texture or light alone is open, whatever the score', () => {
    expect(reviewGate(at(10, flaw('BLURRY_TEXTURE'), flaw('BAKED_HIGHLIGHT'), flaw('LEFTOVER_PIECE')), null, 50)).toEqual({ kind: 'OPEN', reason: 'NO_STRUCTURAL_FLAW' });
    expect(reviewGate(at(10), null, 50)).toEqual({ kind: 'OPEN', reason: 'NO_STRUCTURAL_FLAW' });
  });

  it('both confirming outcomes: the mean under the line and a major structural flaw in the second holds; anything else opens', () => {
    const first = at(48, flaw('HOLE'), flaw('MELTED_SURFACE'), flaw('MELTED_SURFACE', 'minor'), flaw('BLURRY_TEXTURE'));
    // The owner's chair: 48, then a second call that agrees.
    expect(reviewGate(first, at(46, flaw('MELTED_SURFACE')), 50)).toEqual({ kind: 'HOLD', flaws: ['HOLE', 'MELTED_SURFACE'] });
    // The mean is 50: not under the line.
    expect(reviewGate(first, at(52, flaw('HOLE')), 50)).toEqual({ kind: 'OPEN', reason: 'CONFIRM_DISAGREES' });
    // The second names no major structural flaw.
    expect(reviewGate(first, at(40, flaw('HOLE', 'minor'), flaw('BAKED_SHADOW')), 50)).toEqual({ kind: 'OPEN', reason: 'CONFIRM_DISAGREES' });
    // The flaws that counted are the union of both, in the list's order.
    expect(reviewGate(at(50, flaw('WRONG_PROPORTION')), at(44, flaw('HOLE')), 50)).toEqual({ kind: 'HOLD', flaws: ['HOLE', 'WRONG_PROPORTION'] });
    // A confirming judgement is read only in the band: under it the first holds alone, above it the first opens alone.
    expect(reviewGate(at(30, flaw('HOLE')), at(90), 50).kind).toBe('HOLD');
    expect(reviewGate(at(70, flaw('HOLE')), at(10, flaw('HOLE')), 50).kind).toBe('OPEN');
  });

  it('the band follows the line', () => {
    expect(reviewGate(at(52, flaw('HOLE')), null, 60).kind).toBe('HOLD');
    expect(reviewGate(at(53, flaw('HOLE')), null, 60).kind).toBe('CONFIRM');
    expect(reviewGate(at(66, flaw('HOLE')), null, 60).kind).toBe('CONFIRM');
    expect(reviewGate(at(67, flaw('HOLE')), null, 60).kind).toBe('OPEN');
  });

  it('fails open on what a stored row should never hold: a broken score, unknown codes, a malformed list', () => {
    expect(reviewGate({ score: Number.NaN, flaws: [flaw('HOLE')] }, null, 50)).toEqual({ kind: 'OPEN', reason: 'SCORE' });
    expect(reviewGate({ score: 12.5, flaws: [flaw('HOLE')] }, null, 50)).toEqual({ kind: 'OPEN', reason: 'SCORE' });
    expect(reviewGate({ score: -1, flaws: [flaw('HOLE')] }, null, 50)).toEqual({ kind: 'OPEN', reason: 'SCORE' });
    expect(reviewGate(at(10, flaw('HOLE_IN_ONE')), null, 50).kind).toBe('OPEN');
    expect(reviewGate({ score: 10, flaws: 'HOLE' }, null, 50).kind).toBe('OPEN');
    expect(reviewGate({ score: 10, flaws: [{ code: 'HOLE', view: 'inside', severity: 'major' }] }, null, 50).kind).toBe('OPEN');
    expect(reviewGate(at(48, flaw('HOLE')), { score: Number.NaN, flaws: [flaw('HOLE')] }, 50)).toEqual({ kind: 'OPEN', reason: 'CONFIRM_DISAGREES' });
  });

  it('majorStructuralFlaws names each code once', () => {
    expect(majorStructuralFlaws([flaw('MELTED_SURFACE'), flaw('MELTED_SURFACE', 'major', 'left'), flaw('HOLE', 'minor')])).toEqual(['MELTED_SURFACE']);
  });
});

describe('modes and what each side sees', () => {
  const hold = (over: Partial<ReviewHold> = {}): ReviewHold => ({
    id: 'h', rootAssetId: 'r', judgementId: 'j1', confirmJudgementId: 'j2', ruleVersion: 'gate-v1', mode: 'ENFORCED', score: 48, confirmScore: 46,
    flaws: ['HOLE'], createdAt: new Date('2026-11-16T10:00:00Z'), releasedAt: null, releaseReason: null, ...over,
  });

  it('the setting maps to the stored mode; off stores nothing', () => {
    expect(holdModeOf('off')).toBeNull();
    expect(holdModeOf('watch')).toBe('WATCH');
    expect(holdModeOf('on')).toBe('ENFORCED');
  });

  it('only an enforced hold no admin ended hides, and only while the gate is on', () => {
    expect(holdHides(hold(), 'on')).toBe(true);
    expect(holdHides(hold(), 'watch')).toBe(false);
    expect(holdHides(hold(), 'off')).toBe(false);
    expect(holdHides(hold({ mode: 'WATCH' }), 'on')).toBe(false);
    expect(holdHides(hold({ releasedAt: new Date(), releaseReason: 'ADMIN_PULLED_IN' }), 'on')).toBe(false);
    expect(holdHides(null, 'on')).toBe(false);
  });

  it('the vendor gets a reason code only in enforced mode, and never a score or a flaw', () => {
    expect(vendorHoldOf(hold(), 'on')).toEqual({ reason: 'LOW_SCORE' });
    expect(vendorHoldOf(hold({ mode: 'WATCH' }), 'watch')).toBeNull();
    expect(vendorHoldOf(hold({ mode: 'WATCH' }), 'on')).toBeNull();
    expect(vendorHoldOf(hold(), 'off')).toBeNull();
    expect(Object.keys(vendorHoldOf(hold(), 'on')!)).toEqual(['reason']);
  });

  it('the admin box says HELD, WATCH ("would have been held"), RELEASED or INACTIVE (gate not on)', () => {
    expect(adminReviewHold(hold(), 'on')).toMatchObject({ state: 'HELD', score: 48, confirmScore: 46, flaws: ['HOLE'], ruleVersion: 'gate-v1' });
    expect(adminReviewHold(hold({ mode: 'WATCH' }), 'watch')?.state).toBe('WATCH');
    expect(adminReviewHold(hold(), 'off')?.state).toBe('INACTIVE');
    expect(adminReviewHold(hold({ releasedAt: new Date('2026-11-16T11:00:00Z'), releaseReason: 'ADMIN_PULLED_IN' }), 'on'))
      .toMatchObject({ state: 'RELEASED', releaseReason: 'ADMIN_PULLED_IN', releasedAt: '2026-11-16T11:00:00.000Z' });
    expect(adminReviewHold(null, 'on')).toBeNull();
  });
});
