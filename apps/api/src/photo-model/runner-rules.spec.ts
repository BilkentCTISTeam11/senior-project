import { describe, expect, it } from 'vitest';
import { PHOTO_MODEL_CALL_LIMITS, PHOTO_MODEL_LEASE_TTL_MS } from './call-limits';
import { PHOTO_MODEL_PURGE_GRACE_SECONDS, PHOTO_MODEL_RENDER_DEADLINE_SECONDS, PHOTO_MODEL_ROW_LEASE_SECONDS } from './run-store';
import {
  checkQuestions, draftOfRepairAnswer, PHOTO_MODEL_LONGEST_CALL_MS, photoModelGate, photoModelStartWarnings, scanCheckInput, storableDraft, versionQuestions,
  type PhotoModelGateInput,
} from './runner-rules';
import { PHOTO_MODEL_WORKER_DEADLINE_SECONDS } from '@keyif/jobs/photo-model';
import { assembleCheckTable } from '@keyif/photo-model';
import { parseQuestions } from './correction';
import {
  aiKeyShapeOf, aiKeyStartLine, ANTHROPIC_DEFAULT_BASE_URL, CHECK_ROW_QUESTIONS, detailedPromptOrder, PHOTO_MODEL_DETAILED_PROMPT_VERSIONS, PHOTO_MODEL_PROMPT_VERSION_DETAILED,
  PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC2, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4A, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B,
  PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4E, promptVersionAtLeast, selectsMaterials,
} from './runner-rules';

describe('OC-27 0.5 (2): the AI key\'s shape at start', () => {
  it('missing, malformed or well formed; never more than the word', () => {
    expect([undefined, null, '', '   '].map(aiKeyShapeOf)).toEqual(['MISSING', 'MISSING', 'MISSING', 'MISSING']);
    expect(['sk-ant-short', ' sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz\n', 'not-a-key-abcdefghijklmnopqrstuvwxyz', 'sk-ant-api03-abc def ghi jkl mno pqr'].map(aiKeyShapeOf))
      .toEqual(Array(5).fill('MALFORMED'));
    expect(aiKeyShapeOf('sk-ant-api03-abcdefghijklmnopqrstuvwxyz_0123-AA')).toBe('WELL_FORMED');
  });

  it('the start line: missing is an error anywhere; the shape is judged only against Anthropic\'s endpoint; the value never appears', () => {
    const good = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz_0123-AA';
    const other = 'gw-0123456789abcdefghijklmnop';
    for (const base of [ANTHROPIC_DEFAULT_BASE_URL, `${ANTHROPIC_DEFAULT_BASE_URL}/`, '', undefined]) {
      expect(aiKeyStartLine(good, base)).toMatchObject({ level: 'log', aiKey: 'WELL_FORMED' });
      expect(aiKeyStartLine(other, base)).toMatchObject({ level: 'error', aiKey: 'MALFORMED' });
    }
    // Behind a proxy or gateway: another shape may be right, so info and not checked.
    expect(aiKeyStartLine(other, 'https://llm-gateway.internal')).toMatchObject({ level: 'log', aiKey: 'NOT_CHECKED' });
    expect(aiKeyStartLine(good, 'https://llm-gateway.internal')).toMatchObject({ level: 'log', aiKey: 'NOT_CHECKED' });
    expect(aiKeyStartLine('', 'https://llm-gateway.internal')).toMatchObject({ level: 'error', aiKey: 'MISSING' });
    for (const base of [ANTHROPIC_DEFAULT_BASE_URL, 'https://llm-gateway.internal']) {
      for (const key of [good, other]) expect(aiKeyStartLine(key, base).message).not.toContain(key.slice(0, 10));
    }
  });
});

describe('OC-27 0.2: ordered DETAILED prompt versions', () => {
  it('sc-<n> reads as its number; any other value has no order', () => {
    expect(['sc-1', 'sc-2', 'sc-3', 'sc-4', 'sc-12'].map(detailedPromptOrder)).toEqual([1, 2, 3, 4, 12]);
    expect(['pm-4', 'pm-8', '', 'sc-', 'sc-0', 'sc-03', 'SC-3', 'sc-3 ', 'sc-3A', 'sc-3ab', 'sc-a', 'xsc-3', 'sc-0a'].map(detailedPromptOrder)).toEqual(Array(13).fill(null));
  });

  it('OC-27 §4.2a: a part of a version (sc-4a) sits after the version before it and before the whole version, in letter order', () => {
    expect(detailedPromptOrder('sc-4a')).toBeCloseTo(3.01, 9);
    expect(detailedPromptOrder('sc-4b')).toBeCloseTo(3.02, 9);
    expect(detailedPromptOrder('sc-4c')).toBeCloseTo(3.03, 9);
    expect(detailedPromptOrder(PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4A)).toBeCloseTo(3.01, 9);
    expect(promptVersionAtLeast('sc-4a', 'sc-3')).toBe(true);
    expect(promptVersionAtLeast('sc-4a', 'sc-2')).toBe(true);
    expect(promptVersionAtLeast('sc-4a', 'sc-4a')).toBe(true);
    expect(promptVersionAtLeast('sc-3', 'sc-4a')).toBe(false);
    expect(promptVersionAtLeast('sc-4a', 'sc-4')).toBe(false);
    expect(promptVersionAtLeast('sc-4', 'sc-4a')).toBe(true);
    expect(promptVersionAtLeast('sc-4b', 'sc-4a')).toBe(true);
    expect(PHOTO_MODEL_DETAILED_PROMPT_VERSIONS).toEqual(['sc-4c', 'sc-4d', 'sc-4e', 'sc-4f', 'sc-4h', 'sc-5a', 'sc-5b', 'sc-5e', 'sc-5f', 'sc-5g', 'sc-5h']);
    expect(PHOTO_MODEL_PROMPT_VERSION_DETAILED).toBe('sc-4f');
    // OC-27 step 2: sc-4b keeps every gate of sc-4a and before; sc-4a and sc-3 do not get sc-4b's.
    expect(PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B).toBe('sc-4b');
    expect(promptVersionAtLeast('sc-4b', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4A)).toBe(true);
    expect(promptVersionAtLeast('sc-4a', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B)).toBe(false);
    expect(promptVersionAtLeast('sc-3', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B)).toBe(false);
    expect(promptVersionAtLeast('sc-4', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B)).toBe(true);
    // OC-27 §5.0c: sc-4c keeps every gate of sc-4b and before; sc-4b and earlier do not get sc-4c's.
    expect(PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C).toBe('sc-4c');
    expect(promptVersionAtLeast('sc-4c', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4B)).toBe(true);
    expect(promptVersionAtLeast('sc-4c', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4A)).toBe(true);
    expect(promptVersionAtLeast('sc-4b', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C)).toBe(false);
    expect(promptVersionAtLeast('sc-3', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C)).toBe(false);
    expect(promptVersionAtLeast('sc-4', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C)).toBe(true);
    // OC-27 §5.0g: sc-4d keeps every gate of sc-4c and before; sc-4c and earlier do not get its joints.
    expect(PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D).toBe('sc-4d');
    expect(detailedPromptOrder('sc-4d')).toBeCloseTo(3.04, 9);
    expect(promptVersionAtLeast('sc-4d', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4C)).toBe(true);
    expect(promptVersionAtLeast('sc-4c', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D)).toBe(false);
    expect(promptVersionAtLeast('sc-4', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D)).toBe(true);
    // OC-27 §5.0h: sc-4e (D, front overlay) keeps sc-4d's gates; sc-4d and earlier never get marks or overlays.
    expect(PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4E).toBe('sc-4e');
    expect(promptVersionAtLeast('sc-4e', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4D)).toBe(true);
    // OC-30 step 2: sc-4h keeps sc-4f's rules; material selection is by name, never by order, and only with f4.
    expect(promptVersionAtLeast('sc-4h', 'sc-4f')).toBe(true);
    expect(['sc-4f', 'sc-4g', 'sc-4h', 'sc-5a', 'sc-5b', 'sc-5c', 'sc-5e', 'sc-5f', 'sc-5g', 'sc-5h', 'sc-5'].filter((version) => selectsMaterials(version, 'f4'))).toEqual(['sc-4h', 'sc-5e', 'sc-5f', 'sc-5g', 'sc-5h']);
    expect(selectsMaterials('sc-4h', 'f3')).toBe(false);
    // OC-27 §5.0i: sc-4f keeps sc-4e's gates; sc-4e never gets sc-4f's.
    expect(promptVersionAtLeast('sc-4f', 'sc-4e')).toBe(true);
    expect(promptVersionAtLeast('sc-4e', 'sc-4f')).toBe(false);
    // OC-30 step 4: sc-5a keeps sc-4f's gates (and every sc-4<letter>'s); sc-4f never gets sc-5a's.
    expect(promptVersionAtLeast('sc-5a', 'sc-4f')).toBe(true);
    expect(promptVersionAtLeast('sc-5a', 'sc-4h')).toBe(true);
    expect(promptVersionAtLeast('sc-4f', 'sc-5a')).toBe(false);
    // OC-30 step 5: sc-5b keeps sc-5a's gates; sc-5a never gets sc-5b's.
    expect(promptVersionAtLeast('sc-5b', 'sc-5a')).toBe(true);
    expect(promptVersionAtLeast('sc-5a', 'sc-5b')).toBe(false);
    expect(promptVersionAtLeast('sc-4d', PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC4E)).toBe(false);
  });

  it('sc-1, sc-2 and sc-3 get exactly the gates they had; a later sc-4 gets every one; a FAST version none', () => {
    const gates = (version: string) => ({ sc2: promptVersionAtLeast(version, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC2), sc3: promptVersionAtLeast(version, PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3) });
    expect(gates('sc-1')).toEqual({ sc2: false, sc3: false });
    expect(gates('sc-2')).toEqual({ sc2: true, sc3: false });
    expect(gates('sc-3')).toEqual({ sc2: true, sc3: true });
    expect(gates('sc-4')).toEqual({ sc2: true, sc3: true });
    expect(gates('sc-4a')).toEqual({ sc2: true, sc3: true });
    for (const other of ['pm-4', 'pm-8', 'unknown']) expect(gates(other)).toEqual({ sc2: false, sc3: false });
    expect(promptVersionAtLeast('sc-3', 'pm-4')).toBe(false);
  });
});

const on: PhotoModelGateInput = {
  enabled: true, aiKey: true, captureBudgetMicroUsd: 200_000_000n, vendorBudgetMicroUsd: 20_000_000n, buildBudgetMicroUsd: 160_000_000n, reviewStorage: true, evidenceStorage: true,
  consentTextReleased: true,
};

describe('photoModelGate (D3, D8, D11)', () => {
  it('is ON only with the switch, every ceiling, both buckets and the consent text; each missing piece has its own name', () => {
    expect(photoModelGate(on)).toBe('ON');
    expect(photoModelGate({ ...on, enabled: false })).toBe('OFF');
    // Review of part 7: without the provider's key no run is started or claimed (every call would fail after the start).
    expect(photoModelGate({ ...on, aiKey: false })).toBe('AI_NOT_CONFIGURED');
    expect(photoModelGate({ ...on, aiKey: false, enabled: false })).toBe('OFF');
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
    expect(photoModelStartWarnings({ ...quiet, detailedWithoutForma: true })).toEqual([expect.stringContaining('DETAILED is offered to nobody')]);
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
  it('review minor 9: every check that can ask is in CHECK_ROW_QUESTIONS, with a question code or an explicit null', () => {
    // A table in which every check that is able to ask does ask: each calibrated, each with a finding.
    const table = assembleCheckTable({
      size: { outcome: 'MISMATCH', comparison: { verdict: 'MISMATCH', scan: { long: 2, short: 1, height: 1 }, declared: { long: 1, short: 1, height: 1 }, worst: 2, worstDimension: 'long', thresholds: { record: 1.15, ask: 1.35 } } },
      builderIssues: [{ code: 'NOT_ON_FLOOR', part: 'leg' }],
      intersect: { count: 1, toleranceMm: 3, measured: 1, pairs: [] } as never,
      floats: { count: 1, bodies: 2, toleranceMm: 5, lyingReachMm: 30, floating: [], lying: [] } as never,
      connections: { ends: [{ bar: 'b1', end: 'from', gap: 40, touches: null, problem: null }] },
      frame: { outcome: 'UNMEASURED', reason: 'NO_SCAN', blockedBy: [], feet: null },
      detail: null,
      colours: [{ material: 'm', outcome: 'DIFFERS', evidence: 'sample', deltaE: 30, stated: '#000000', seen: '#ffffff', spread: 1, threshold: 10, spreadLimit: 14 }] as never,
      swatches: [{ material: 'm', outcome: 'too-small', repeat: null, photoColour: null }],
      patterns: [{ material: 'm', direction: { outcome: 'TURNED' }, scale: { outcome: 'OFF' }, seam: { outcome: 'SEAM' }, reason: null }] as never,
      validation: [{ code: 'TOO_MANY_TRIANGLES' }],
      missingSlots: ['SIDE'],
      calibrated: { SIZE_MISMATCH: true, PARTS_INTERSECT: true, PART_FLOATS: true, COLOUR_DIFFERS: true, PATTERN_DIRECTION: true, PATTERN_SCALE: true },
    });
    const asking = [...new Set(table.rows.filter((each) => each.question).map((each) => each.code))].sort();
    expect(asking).toEqual(['FRAME_END_LOOSE', 'PARTS_INTERSECT', 'PART_FLOATS', 'PATTERN_DIRECTION', 'PATTERN_SCALE', 'SIZE_MISMATCH']);
    for (const code of asking) expect(Object.hasOwn(CHECK_ROW_QUESTIONS, code), code).toBe(true);
    expect(Object.keys(CHECK_ROW_QUESTIONS).sort()).toEqual(asking);
    // The decisions: three open a question of their own code; three are null on purpose (see the map's comment).
    expect(CHECK_ROW_QUESTIONS).toEqual({ PARTS_INTERSECT: 'PARTS_INTERSECT', PART_FLOATS: 'PART_FLOATS', PATTERN_DIRECTION: 'PATTERN_DIRECTION', SIZE_MISMATCH: null, FRAME_END_LOOSE: null, PATTERN_SCALE: null });
    expect(checkQuestions(table.rows).map((question) => question.code)).toEqual(['PARTS_INTERSECT', 'PART_FLOATS', 'PATTERN_DIRECTION']);
    // A mirrored tile is a FAIL that is ours (the vendor's row says TEAM): it asks in the table, but no question is opened.
    const mirrored = assembleCheckTable({
      size: { outcome: 'UNCHECKED', comparison: null }, builderIssues: [], intersect: null, floats: null, connections: null,
      frame: { outcome: 'NO_FRAME', reason: null, blockedBy: [], feet: null }, detail: null, colours: [], swatches: [],
      patterns: [{ material: 'm', direction: { outcome: 'MIRRORED' }, scale: { outcome: 'KEPT' }, seam: { outcome: 'CLEAN' }, reason: null }] as never,
      validation: [], calibrated: { PATTERN_DIRECTION: true },
    });
    expect(mirrored.rows.find((each) => each.code === 'PATTERN_DIRECTION')).toMatchObject({ level: 'FAIL', question: true });
    expect(checkQuestions(mirrored.rows)).toEqual([]);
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
