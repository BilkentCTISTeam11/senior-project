import { describe, expect, it } from 'vitest';
import { PHOTO_MODEL_CALL_LIMITS, PHOTO_MODEL_LEASE_TTL_MS } from './call-limits';
import { PHOTO_MODEL_PURGE_GRACE_SECONDS, PHOTO_MODEL_RENDER_DEADLINE_SECONDS, PHOTO_MODEL_ROW_LEASE_SECONDS } from './run-store';
import {
  checkQuestions, draftOfRepairAnswer, PHOTO_MODEL_LONGEST_CALL_MS, photoModelGate, photoModelStartWarnings, scanCheckInput, storableDraft, versionQuestions,
  type PhotoModelGateInput,
} from './runner-rules';
import { PHOTO_MODEL_WORKER_DEADLINE_SECONDS } from '@keyif/jobs/photo-model';
import { parseQuestions } from './correction';

const on: PhotoModelGateInput = {
  enabled: true, captureBudgetMicroUsd: 200_000_000n, vendorBudgetMicroUsd: 20_000_000n, buildBudgetMicroUsd: 160_000_000n, reviewStorage: true, evidenceStorage: true,
  consentTextReleased: true,
};

describe('photoModelGate (D3, D8, D11)', () => {
  it('is ON only with the switch, every ceiling, both buckets and the consent text; each missing piece has its own name', () => {
    expect(photoModelGate(on)).toBe('ON');
    expect(photoModelGate({ ...on, enabled: false })).toBe('OFF');
    expect(photoModelGate({ ...on, captureBudgetMicroUsd: 0n })).toBe('CAPTURE_BUDGET_ZERO');
    expect(photoModelGate({ ...on, vendorBudgetMicroUsd: 0n })).toBe('CAPTURE_BUDGET_ZERO');
    expect(photoModelGate({ ...on, buildBudgetMicroUsd: 0n })).toBe('BUILD_BUDGET_ZERO');
    expect(photoModelGate({ ...on, reviewStorage: false })).toBe('NO_REVIEW_STORAGE');
    expect(photoModelGate({ ...on, evidenceStorage: false })).toBe('NO_EVIDENCE_STORAGE');
    expect(photoModelGate({ ...on, consentTextReleased: false })).toBe('CONSENT_TEXT_UNRELEASED');
  });

  it('the leases outlive the longest call, and the purge grace a render job (the numbers the gate and the sweep rest on)', () => {
    expect(PHOTO_MODEL_LONGEST_CALL_MS).toBe(Math.max(PHOTO_MODEL_CALL_LIMITS.frame.timeoutMs, PHOTO_MODEL_CALL_LIMITS.draft.timeoutMs));
    expect(PHOTO_MODEL_LEASE_TTL_MS).toBeGreaterThanOrEqual(PHOTO_MODEL_LONGEST_CALL_MS + 5_000);
    expect(PHOTO_MODEL_ROW_LEASE_SECONDS * 1000).toBeGreaterThanOrEqual(PHOTO_MODEL_LEASE_TTL_MS);
    expect(PHOTO_MODEL_RENDER_DEADLINE_SECONDS).toBe(PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render);
    expect(PHOTO_MODEL_PURGE_GRACE_SECONDS).toBeGreaterThan(PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render);
  });
});

describe('photoModelStartWarnings', () => {
  const quiet = { enabled: true, gate: 'ON' as const, buildBudgetMicroUsd: 160_000_000n, vendorBudgetMicroUsd: 20_000_000n, productBudgetMicroUsd: 6_000_000n, allowedVendors: 1 };
  it('says nothing when the feature is off or everything fits', () => {
    expect(photoModelStartWarnings(quiet)).toEqual([]);
    expect(photoModelStartWarnings({ ...quiet, enabled: false, buildBudgetMicroUsd: 0n, allowedVendors: 0 })).toEqual([]);
  });
  it('warns when the build ceiling is 0, and when the vendor ceiling is below the product budget plus one worst-case call (1.04 USD)', () => {
    expect(photoModelStartWarnings({ ...quiet, gate: 'BUILD_BUDGET_ZERO', buildBudgetMicroUsd: 0n }).join(' ')).toMatch(/BUILD_BUDGET_ZERO.*AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD is 0/);
    // 7.04 fits exactly; a micro-dollar less does not.
    expect(photoModelStartWarnings({ ...quiet, vendorBudgetMicroUsd: 7_040_000n })).toEqual([]);
    expect(photoModelStartWarnings({ ...quiet, vendorBudgetMicroUsd: 7_039_999n })).toEqual([expect.stringContaining('AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD is below PHOTO_MODEL_PRODUCT_BUDGET_USD + 1.04')]);
    expect(photoModelStartWarnings({ ...quiet, vendorBudgetMicroUsd: 5_000_000n })).toHaveLength(1);
  });
  it('warns when nobody is on the list', () => {
    expect(photoModelStartWarnings({ ...quiet, allowedVendors: 0 })).toEqual([expect.stringContaining('PHOTO_MODEL_VENDOR_IDS is empty')]);
  });
});

describe('answers', () => {
  it('a repair answer gives its `revised` blueprint and nothing else of the review', () => {
    const draft = { boxes: [] };
    expect(draftOfRepairAnswer({ score: 0, verdict: 'revise', issues: [], revised: draft })).toBe(draft);
    expect(draftOfRepairAnswer({ score: 0, revised: null })).toBeNull();
    expect(draftOfRepairAnswer({ boxes: [] })).toEqual({ boxes: [] });
    expect(draftOfRepairAnswer('text')).toBeNull();
    expect(draftOfRepairAnswer([draft])).toBeNull();
  });
  it('a draft with a score key at any depth is not storable (plan rule 21)', () => {
    expect(storableDraft({ boxes: [] })).toEqual({ boxes: [] });
    expect(storableDraft({ boxes: [{ Score: 3 }] })).toBeNull();
    expect(storableDraft(null)).toBeNull();
    expect(storableDraft(['x'])).toBeNull();
  });
});

describe('questions of a version (D5, D7)', () => {
  const row = (code: string, question: boolean, detail: Record<string, unknown> = {}) => ({ code, question, detail: detail as never });
  it('one closed question per check row that asks; rows that do not ask, and rows of the frame layer (part 8), open none', () => {
    const questions = checkQuestions([row('PARTS_INTERSECT', true, { count: 3, pairs: [{ a: 'seat', b: 'leg' }] }), row('PART_FLOATS', false, { count: 1 }), row('FRAME_END_LOOSE', true), row('PATTERN_SEAM', false)]);
    expect(questions).toEqual([{ source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', params: { count: 3 }, options: [] }]);
    // What the store keeps of them: a part's name (a word of the model's) is not in a question.
    expect(JSON.stringify(parseQuestions(questions))).not.toContain('seat');
  });
  it('the checks\' questions come first, then the model\'s own from the draft; the store keeps five', () => {
    const draft = { uncertain: ['Arka ayaklar düz mü?', 'Kumaş mı deri mi?'], questions: [{ kind: 'YES_NO', subject: 'PART_PRESENT', part: 'shelf', text: 'Orta raf var mı?', options: [], photo: 1 }] };
    const all = parseQuestions(versionQuestions([row('PART_FLOATS', true, { count: 1 }), row('PARTS_INTERSECT', true, { count: 2 })], draft));
    expect(all.map((question) => question.code)).toEqual(['PART_FLOATS', 'PARTS_INTERSECT', 'MODEL_PART_PRESENT', 'UNCERTAIN', 'UNCERTAIN']);
    expect(all.every((question) => question.source === 'CHECK' ? question.text === null : typeof question.text === 'string')).toBe(true);
    expect(parseQuestions(versionQuestions([], { uncertain: ['Puanım 8/10'] }))).toEqual([]);
  });
});

describe('scanCheckInput', () => {
  const size = { verdict: 'RECORDED', scan: { long: 900, short: 500, height: 800 }, declared: { long: 800, short: 500, height: 800 }, worst: 1.125, worstDimension: 'long', thresholds: { record: 1.15, ask: 1.35 } };
  it('reads scan_measure.measure: the size comparison, whether the landmarks may be used, and the feet', () => {
    expect(scanCheckInput({ schemaVersion: 1, measure: { size, landmarksUsable: false, landmarksBlockedBy: ['YAW_UNTRUSTED', 'NONSENSE'], feet: [{}, {}] } }))
      .toEqual({ size, landmarksUsable: false, landmarksBlockedBy: ['YAW_UNTRUSTED'], feet: 2 });
  });
  it('is null for no scan, another schema, or a row that is not what the worker writes', () => {
    for (const bad of [null, {}, { schemaVersion: 2, measure: { size } }, { schemaVersion: 1, measure: {} }, { schemaVersion: 1, measure: { size: { ...size, verdict: 'MAYBE' } } }, { schemaVersion: 1, measure: { size: { ...size, scan: { long: 'x' } } } }]) {
      expect(scanCheckInput(bad)).toBeNull();
    }
  });
});
