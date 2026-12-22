import { describe, expect, it } from 'vitest';
import type { CorrectionRow, QuestionRow } from './round-store';
import type { PhotoModelRunRow, PhotoModelVersionRow } from './run-store';
import { photoModelGlbKey, photoModelRenderKey, PHOTO_MODEL_VIEWS } from './storage-keys';
import { sizeMismatchQuestion } from './correction';
import { sizeQuestionParams } from './runner-rules';
import {
  ownEntryOf, turnedDownReasonOf, VENDOR_CHECK_ACTIONS, vendorBandOf, vendorCheckAction, vendorChecksOf, vendorFrameReasonOf, vendorLimitsOf, vendorReasonOf, vendorRunOf, VENDOR_RUN_REASONS, VENDOR_RUN_STEPS,
} from './vendor-projection';
import { PHOTO_MODEL_END_CODES, PHOTO_MODEL_ROUND_FAILURE_CODES, PHOTO_MODEL_RUN_STATUSES, PHOTO_MODEL_STEPS, PHOTO_MODEL_WORKER_FAILURE_CODES, PHOTO_MODEL_AI_FAILURES } from './run-state';

const RUN = '11111111-2222-4333-8444-555555555555';
const PRODUCT = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
const SHA = 'ab'.repeat(32);
const at = new Date('2026-11-15T10:00:00Z');

const run = (over: Partial<PhotoModelRunRow> = {}): PhotoModelRunRow => ({
  id: RUN, productId: PRODUCT, vendorId: 'v', evidenceId: 'e', scanAssetId: null, status: 'READY', step: 'READY', failureCode: null, roundOrigin: null, roundLayer: null, roundId: null,
  roundsUsed: 0, resumeAt: null, purgeDueAt: new Date(Date.now() + 25 * 86_400_000), purgedAt: null, createdAt: at, finishedAt: null, ...over,
});
/** A stored check table as part 6 writes it: with the numbers, colours and part names a vendor must not get. */
const CHECKS = [
  { code: 'SIZE_UNCHECKED', layer: 'size', level: 'NOT_CHECKED', independent: 'no', calibrated: true, question: false, reshoot: false, detail: { reason: 'NO_SCAN' } },
  { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', independent: 'partly', calibrated: true, question: true, reshoot: false, detail: { count: 1, pairs: [{ a: 'seat-cushion', b: 'left-arm', depthMm: 41 }], score: 3 } },
  { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', independent: 'yes', calibrated: false, question: false, reshoot: false, detail: { material: 'fabric', stated: '#aabbcc', seen: '#112233', deltaE: 31 } },
  { code: 'GLB_VALIDATION', layer: 'file', level: 'NOT_CHECKED', independent: 'yes', calibrated: true, question: false, reshoot: false, detail: { reason: 'NOT_RUN' } },
  { code: 'drop me', layer: 'x', level: 'OK' }, { code: 'ODD_LEVEL', layer: 'x', level: 'GREAT' }, 'not a row',
];
const version = (n: number, over: Partial<PhotoModelVersionRow> = {}): PhotoModelVersionRow => ({
  id: `0000000${n}-2222-4333-8444-555555555555`, runId: RUN, n, roundId: 'r', parentVersionId: null, origin: 'FIRST', layer: null, status: 'READY', failureCode: null, checks: CHECKS,
  frameCount: 3, glbKey: photoModelGlbKey(RUN, n, SHA), renders: PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(RUN, n, SHA, view), bytes: 400_000 })),
  assetId: null, acceptedAt: null, acceptance: null, createdAt: at, renderedAt: at, filesPurged: false, ...over,
});
const question = (over: Partial<QuestionRow>): QuestionRow => ({
  id: 'q1', runId: RUN, versionId: version(1).id, position: 0, source: 'CHECK', code: 'PARTS_INTERSECT', params: { count: 1, part: 'seat-cushion', cost: 'x' }, kind: 'YES_NO', options: [],
  photoIndex: null, text: null, status: 'OPEN', answer: null, answeredAt: null, answeredById: null, answerRoundId: null, createdAt: at, ...over,
});

/** Every key of a JSON value, at any depth. */
function keysOf(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) for (const entry of value) keysOf(entry, into);
  else if (value !== null && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { into.push(key); keysOf(inner, into); }
  return into;
}
const FORBIDDEN = ['score', 'cost', 'model', 'draft', 'prompt', 'usd', 'token', 'report', 'key', 'bucket', 'detail', 'work', 'operation', 'lease', 'spend', 'spent', 'frame'];

describe('the vendor projection of a run (D10, plan rules 12, 19, 21)', () => {
  const full = vendorRunOf(PRODUCT, run(), [version(2), version(1), version(3, { status: 'RENDERING', glbKey: null, renders: null }), version(4, { status: 'FAILED', glbKey: null, renders: null })], [
    question({ id: 'q-old', versionId: version(1).id }), question({ id: 'q-new', versionId: version(2).id }),
    question({ id: 'q-model', versionId: version(2).id, source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Arka ayaklar düz mü?', params: {} }),
    question({ id: 'q-size', versionId: null, code: 'SIZE_MISMATCH', kind: 'CHOICE', options: ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'] }),
  ]);

  it('walking the JSON finds no forbidden key and no value that names a model, a storage key or an amount', () => {
    const json = JSON.parse(JSON.stringify({ run: full, roundsLeft: 6, canStart: false }));
    const keys = keysOf(json);
    expect(keys.length).toBeGreaterThan(30);
    for (const key of keys) for (const word of FORBIDDEN) expect(key.toLowerCase(), `key ${key}`).not.toContain(word);
    const text = JSON.stringify(json);
    expect(text).not.toMatch(/claude|opus|sonnet|haiku|anthropic/i);
    expect(text).not.toMatch(/review\/photo-model|\.glb"|\.png"|seat-cushion|left-arm|#aabbcc|deltaE|pm-1/);
    expect(text).not.toContain(SHA);
  });

  it('shows rendered versions only, newest first, each with its checks as code, layer, level and two flags', () => {
    expect(full.versions.map((shown) => shown.n)).toEqual([2, 1]);
    expect(full.versions[0]!.checks).toEqual([
      { code: 'SIZE_UNCHECKED', layer: 'size', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
      { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' },
      { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT' },
      // A rendered version passed the file validation.
      { code: 'GLB_VALIDATION', layer: 'file', level: 'OK', question: false, reshoot: false, action: 'NONE' },
    ]);
    expect(full.versions[0]!.uncheckedLayers).toEqual(['size']);
    expect(full.versions[0]!.band).toBe('NEEDS_WORK');
  });

  it('links are routes of the API for this product and version, six views and the GLB', () => {
    const [newest] = full.versions;
    const base = `/api/v1/vendor/products/${PRODUCT}/photo-model/versions/${newest!.id}`;
    expect(newest!.renders).toEqual(PHOTO_MODEL_VIEWS.map((view) => ({ view, path: `${base}/renders/${view}` })));
    expect(newest!.glbPath).toBe(`${base}/glb`);
  });

  it('questions: the open ones of the newest version, a check\'s without text and with numbers only, the model\'s with its sentence; the size question only while the run waits for it', () => {
    expect(full.questions.map((shown) => shown.id)).toEqual(['q-new', 'q-model']);
    expect(full.questions[0]).toEqual({ id: 'q-new', versionId: version(2).id, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: { count: 1 } });
    expect(full.questions[1]).toMatchObject({ source: 'MODEL', text: 'Arka ayaklar düz mü?' });
    const waiting = vendorRunOf(PRODUCT, run({ status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' }), [], [question({ id: 'q-size', versionId: null, code: 'SIZE_MISMATCH', kind: 'CHOICE', options: ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'], params: {} })]);
    // Plan rule 32(f): MEASURING is gone; a run stored at the legacy step reads PREPARING.
    expect(waiting).toMatchObject({ status: 'WAITING_ANSWER', step: 'PREPARING', questions: [{ id: 'q-size', versionId: null, options: ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'] }] });
  });

  it('the size question as it is really stored (the runner\'s params through the store\'s own question) keeps its six sizes for the vendor', () => {
    // What `waitForVendor` inserts: `sizeMismatchQuestion(params)` with the params the runner makes from the scan's comparison.
    const stored = sizeMismatchQuestion(sizeQuestionParams({ scan: { long: 1502.4, short: 598, height: 2101 }, declared: { long: 1200, short: 600, height: 2100 } }));
    const row = question({ id: 'q-size', versionId: null, source: stored.source, code: stored.code, kind: stored.kind, options: stored.options, params: stored.params, text: stored.text });
    const [shown] = vendorRunOf(PRODUCT, run({ status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' }), [], [row]).questions;
    expect(shown).toEqual({
      id: 'q-size', versionId: null, source: 'CHECK', code: 'SIZE_MISMATCH', kind: 'CHOICE', options: ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'], photoIndex: null, text: null,
      params: { scanLongMm: 1502, scanShortMm: 598, scanHeightMm: 2101, declaredLongMm: 1200, declaredShortMm: 600, declaredHeightMm: 2100 },
    });
    // The nested shape of the first build of part 7 would have reached the vendor empty.
    const nested = vendorRunOf(PRODUCT, run({ status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' }), [], [question({ versionId: null, code: 'SIZE_MISMATCH', params: { scanMm: { long: 1502 }, declaredMm: { long: 1200 } } })]).questions[0]!;
    expect(nested.params).toEqual({});
  });

  it('every check row says what the vendor can do about it: answer, correct, re-shoot, wait for the team, or nothing', () => {
    const row = (code: string, layer: string, level: string, flags: { question?: boolean; reshoot?: boolean } = {}) => ({ code, layer, level, question: flags.question ?? false, reshoot: flags.reshoot ?? false, detail: {} });
    const actions = Object.fromEntries(vendorChecksOf([
      row('PARTS_INTERSECT', 'structure', 'FAIL', { question: true }), row('PART_FLOATS', 'structure', 'FAIL', { question: true }),
      // Faults of our own code: nothing the vendor does changes them.
      row('PATTERN_SEAM', 'materials', 'FAIL'), row('PATTERN_DIRECTION', 'materials', 'FAIL', { question: true }),
      row('NOT_ON_FLOOR', 'structure', 'FAIL'), row('PART_DROPPED', 'structure', 'FAIL'), row('BOUNDS_UNDERFILLED', 'structure', 'FAIL'),
      row('TOO_MANY_TRIANGLES', 'file', 'FAIL'),
      // A FAIL that asks, but whose question this part does not open yet, and the rows of a later round: the vendor corrects or confirms.
      row('FRAME_END_LOOSE', 'frame', 'FAIL', { question: true }), row('PARTS_REMOVED', 'structure', 'FAIL'), row('CHANGED_OUTSIDE_LAYER', 'structure', 'FAIL'),
      row('SWATCH_TOO_SMALL', 'materials', 'FLAG', { reshoot: true }), row('SLOT_MISSING', 'photos', 'FLAG', { reshoot: true }),
      row('COLOUR_DIFFERS', 'materials', 'FLAG'), row('SIZE_MISMATCH', 'size', 'FLAG'), row('PATTERN_SCALE', 'materials', 'FLAG'),
      row('DUPLICATE_PART', 'structure', 'FLAG'), row('SWATCH_NO_PHOTO', 'materials', 'FLAG'),
      row('BUILDER', 'structure', 'OK'), row('DETAIL_UNCHECKED', 'detail', 'NOT_CHECKED'),
    ]).map((shown) => [shown.code, shown.action]));
    expect(actions).toEqual({
      PARTS_INTERSECT: 'ANSWER', PART_FLOATS: 'ANSWER',
      PATTERN_SEAM: 'TEAM', PATTERN_DIRECTION: 'TEAM', NOT_ON_FLOOR: 'TEAM', PART_DROPPED: 'TEAM', BOUNDS_UNDERFILLED: 'TEAM', TOO_MANY_TRIANGLES: 'TEAM',
      FRAME_END_LOOSE: 'CORRECT', PARTS_REMOVED: 'CORRECT', CHANGED_OUTSIDE_LAYER: 'CORRECT',
      SWATCH_TOO_SMALL: 'RESHOOT', SLOT_MISSING: 'RESHOOT',
      COLOUR_DIFFERS: 'CORRECT', SIZE_MISMATCH: 'CORRECT', PATTERN_SCALE: 'CORRECT',
      DUPLICATE_PART: 'NONE', SWATCH_NO_PHOTO: 'NONE', BUILDER: 'NONE', DETAIL_UNCHECKED: 'NONE',
    });
    // No FAIL row is ever without something to do or someone who does it.
    for (const code of ['X_NEW_CODE', 'PARTS_INTERSECT']) expect(vendorCheckAction({ code, layer: 'structure', level: 'FAIL', question: false, reshoot: false })).not.toBe('NONE');
    expect([...VENDOR_CHECK_ACTIONS]).toEqual(['ANSWER', 'CORRECT', 'RESHOOT', 'TEAM', 'NONE']);
  });

  it('no link once the files are purged, for a run that has ended, or for a key that is not this run\'s and version\'s', () => {
    const purged = vendorRunOf(PRODUCT, run({ status: 'EXPIRED', failureCode: 'EVIDENCE_GONE', purgedAt: at, finishedAt: at }), [version(1, { filesPurged: true })], []);
    expect(purged).toMatchObject({ status: 'EXPIRED', reason: 'PHOTOS_GONE', filesPurged: true, canCancel: false, versions: [{ renders: [], glbPath: null }] });
    const ended = vendorRunOf(PRODUCT, run({ status: 'CANCELLED', failureCode: 'CANCELLED_BY_VENDOR', finishedAt: at }), [version(1)], []);
    expect(ended.versions[0]).toMatchObject({ renders: [], glbPath: null });
    const other = '99999999-2222-4333-8444-555555555555';
    const foreign = vendorRunOf(PRODUCT, run(), [version(1, { glbKey: photoModelGlbKey(other, 1, SHA), renders: PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(other, 1, SHA, view), bytes: 1 })) })], []);
    expect(foreign.versions[0]).toMatchObject({ renders: [], glbPath: null });
  });

  it('a run that waits for budget shows the date it goes on, and a working run its step, never the code of its last wait', () => {
    const waiting = vendorRunOf(PRODUCT, run({ status: 'WAITING_BUDGET', step: 'DRAFT', failureCode: 'VENDOR_BUDGET', resumeAt: new Date('2026-12-01T00:00:00Z') }), [], []);
    expect(waiting).toMatchObject({ status: 'WAITING_BUDGET', step: 'DRAFTING', resumeAt: '2026-12-01T00:00:00.000Z', reason: null, canCancel: true });
    expect(vendorRunOf(PRODUCT, run({ status: 'PENDING', step: 'DRAFT', failureCode: 'AI_BUSY' }), [], [])).toMatchObject({ status: 'WORKING', step: 'DRAFTING', reason: null });
    expect(vendorRunOf(PRODUCT, run({ status: 'WAITING_WORKER', step: 'RENDER' }), [], [])).toMatchObject({ status: 'WORKING', step: 'RENDERING' });
    // A later round that failed while earlier versions stand: READY with the reason.
    expect(vendorRunOf(PRODUCT, run({ failureCode: 'WORKER_TIMEOUT' }), [version(1)], [])).toMatchObject({ status: 'READY', step: null, reason: 'COULD_NOT_RENDER' });
  });

  it('OC-17: the DETAILED steps read as the existing four vendor steps, the views say the engine, and the sculpt sandbox\'s failure has an existing reason', () => {
    const stepOf = (step: (typeof PHOTO_MODEL_STEPS)[number]) => vendorRunOf(PRODUCT, run({ status: step === 'AGENT_BUILD' ? 'WAITING_WORKER' : 'RUNNING', step, engine: 'DETAILED' }), [], []).step;
    expect((['CLASSIFY', 'AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH'] as const).map(stepOf)).toEqual(['PREPARING', 'DRAFTING', 'DRAFTING', 'DRAFTING', 'BUILDING']);
    for (const step of PHOTO_MODEL_STEPS) expect([...VENDOR_RUN_STEPS, null]).toContain(stepOf(step));
    expect(vendorRunOf(PRODUCT, run({ engine: 'DETAILED' }), [{ ...version(1), engine: 'DETAILED' }, version(2)], [])).toMatchObject({ engine: 'DETAILED', versions: [{ n: 2, engine: 'FAST' }, { n: 1, engine: 'DETAILED' }] });
    // A row built without an engine (every run before OC-17) reads FAST.
    expect(vendorRunOf(PRODUCT, run(), [version(1)], [])).toMatchObject({ engine: 'FAST', versions: [{ engine: 'FAST' }] });
    expect(vendorReasonOf('SCULPT_UNAVAILABLE')).toBe('SERVICE_UNAVAILABLE');
  });

  it('every status and step of the state machine has a vendor word, and every stored code maps into the closed list of reasons', () => {
    for (const status of PHOTO_MODEL_RUN_STATUSES) for (const step of PHOTO_MODEL_STEPS) expect(vendorRunOf(PRODUCT, run({ status, step }), [], []).status).toMatch(/^[A-Z_]+$/);
    const codes = [...PHOTO_MODEL_END_CODES, ...PHOTO_MODEL_ROUND_FAILURE_CODES, ...PHOTO_MODEL_WORKER_FAILURE_CODES, ...Object.keys(PHOTO_MODEL_AI_FAILURES), 'ROUND_NOT_SUPPORTED', 'STORAGE_UNAVAILABLE', 'SOMETHING_NEW'];
    for (const code of codes) expect(VENDOR_RUN_REASONS).toContain(vendorReasonOf(code));
    expect(vendorReasonOf('AI_PROVIDER_AUTH')).toBe('SERVICE_UNAVAILABLE');
    expect(vendorReasonOf('AI_REFUSAL')).toBe('COULD_NOT_BUILD');
    expect(vendorReasonOf(null)).toBeNull();
  });

  it('OC-27: failureClass CONFIGURATION only on a test stack, only for a configuration code of a run that is not working; the reason is unchanged', () => {
    const failed = run({ status: 'FAILED', failureCode: 'AI_PROVIDER_AUTH', finishedAt: new Date('2026-12-17T10:45:29Z') });
    // Off (the default, and every live stack): the view is what it was, with no such key at all.
    const live = vendorRunOf(PRODUCT, failed, [], []);
    expect(live).not.toHaveProperty('failureClass');
    expect(live.reason).toBe('SERVICE_UNAVAILABLE');
    expect(vendorRunOf(PRODUCT, failed, [], [], { corrections: [], answered: [], testStackReasons: false })).not.toHaveProperty('failureClass');
    // On: the class beside the unchanged reason.
    const test = vendorRunOf(PRODUCT, failed, [], [], { corrections: [], answered: [], testStackReasons: true });
    expect(test).toMatchObject({ reason: 'SERVICE_UNAVAILABLE', failureClass: 'CONFIGURATION' });
    for (const code of ['AI_NOT_CONFIGURED', 'AI_MODEL_UNPRICED']) {
      expect(vendorRunOf(PRODUCT, run({ status: 'FAILED', failureCode: code }), [], [], { corrections: [], answered: [], testStackReasons: true }).failureClass).toBe('CONFIGURATION');
    }
    // Not for any other code, nor for a working run whose code is the reason of its last wait.
    for (const code of ['DRAFT_UNUSABLE', 'AI_UNAVAILABLE', 'BLENDER_UNAVAILABLE', 'SCULPT_UNAVAILABLE', 'AI_REQUEST_INVALID', 'AI_PROVIDER_REQUEST']) {
      expect(vendorRunOf(PRODUCT, run({ status: 'FAILED', failureCode: code }), [], [], { corrections: [], answered: [], testStackReasons: true })).not.toHaveProperty('failureClass');
    }
    expect(vendorRunOf(PRODUCT, run({ status: 'RUNNING', failureCode: 'AI_PROVIDER_AUTH' }), [], [], { corrections: [], answered: [], testStackReasons: true })).not.toHaveProperty('failureClass');
  });
});

describe('OC-37: a turned-down model is the reason only while no later version was made', () => {
  it('v2 made after the accept of v1: no reason; v1 accepted though v2 stood already: the reason', () => {
    const history = { corrections: [], answered: [], inReview: false, acceptedModelStatus: 'REJECTED', acceptedModelTurnedDownBy: 'TEAM' as const, acceptedAt: new Date(at.getTime() + 60_000) };
    const after = version(2, { createdAt: new Date(at.getTime() + 120_000) });
    expect(vendorRunOf(PRODUCT, run(), [version(1), after], [], history)).toMatchObject({ status: 'READY', reason: null });
    expect(vendorRunOf(PRODUCT, run({ status: 'ACCEPTED' }), [version(1), version(2)], [], history)).toMatchObject({ status: 'READY', reason: 'MODEL_TURNED_DOWN_BY_TEAM' });
    // An older caller that does not say when it was accepted keeps the reason.
    expect(vendorRunOf(PRODUCT, run(), [version(1), after], [], { ...history, acceptedAt: undefined }).reason).toBe('MODEL_TURNED_DOWN_BY_TEAM');
  });
});

describe('the band comes from the checks alone (rule 12, D5)', () => {
  const ok = [{ code: 'A', layer: 'x', level: 'OK' as const, question: false, reshoot: false }];
  it('GOOD, NEEDS_WORK for a FAIL or an open question, RESHOOT when a photo is asked for; unchecked and flags do not lower it', () => {
    expect(vendorBandOf(ok, 0)).toBe('GOOD');
    expect(vendorBandOf([...ok, { code: 'B', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false }, { code: 'C', layer: 'm', level: 'FLAG', question: false, reshoot: false }], 0)).toBe('GOOD');
    expect(vendorBandOf(ok, 1)).toBe('NEEDS_WORK');
    expect(vendorBandOf([...ok, { code: 'F', layer: 'x', level: 'FAIL', question: false, reshoot: false }], 0)).toBe('NEEDS_WORK');
    expect(vendorBandOf([...ok, { code: 'S', layer: 'm', level: 'FLAG', question: false, reshoot: true }], 3)).toBe('RESHOOT');
    expect(vendorChecksOf(null)).toEqual([]);
  });
});

describe('part 9: the rounds and the caps in the vendor projection', () => {
  const at2 = new Date('2026-11-15T11:00:00Z');
  const correction = (over: Partial<CorrectionRow> = {}): CorrectionRow => ({
    id: 'c', runId: RUN, roundId: 'r2', baseVersionId: version(1).id, position: 0, layer: 'PARTS', text: 'Üç çubuk küçük halkaya birleşir',
    photo: { index: 2, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }, render: null, counts: { BARS_AT_MARK: 3 }, createdById: 'author-1', createdAt: at2, ...over,
  });

  it('a done round, a failed one and the one under way; the vendor\'s own text back; the walk finds no forbidden key', () => {
    const versions = [version(1), version(2, { roundId: 'r2', origin: 'CORRECTION', layer: 'PARTS', parentVersionId: version(1).id })];
    const failed = correction({ id: 'c3', roundId: 'r3', text: 'Bu yapılmadı', counts: null, photo: null, createdAt: new Date('2026-11-15T12:00:00Z') });
    const working = vendorRunOf(PRODUCT, run({ status: 'RUNNING', step: 'REVISE', roundId: 'r4', roundOrigin: 'PHOTOS_ADDED' }), versions, [], { corrections: [correction(), failed], answered: [] });
    expect(working.rounds).toEqual([
      expect.objectContaining({ id: 'r2', origin: 'CORRECTION', state: 'DONE', versionId: version(2).id, versionN: 2, points: [{ text: 'Üç çubuk küçük halkaya birleşir', photo: { index: 2, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }, render: null, counts: { BARS_AT_MARK: 3 } }] }),
      expect.objectContaining({ id: 'r3', state: 'FAILED', versionId: null }),
      expect.objectContaining({ id: 'r4', origin: 'PHOTOS_ADDED', state: 'WORKING', createdAt: null }),
    ]);
    expect(working.step).toBe('DRAFTING');
    expect(working.versions[0]!.parentVersionId).toBe(version(1).id);
    const limits = vendorLimitsOf({ roundsLeft: 4, start: { ok: true }, spendUsedUp: false, run: run(), versions });
    const json = JSON.parse(JSON.stringify({ run: working, limits }));
    for (const key of keysOf(json)) for (const word of FORBIDDEN) expect(key.toLowerCase(), `key ${key}`).not.toContain(word);
  });

  it('the caps in words: the reason and the options only when reached; a correction only on an idle run whose files are not due', () => {
    const versions = [version(1)];
    expect(vendorLimitsOf({ roundsLeft: 3, start: { ok: true }, spendUsedUp: false, run: run(), versions })).toEqual({
      roundsLeft: 3, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: true, layers: ['PARTS', 'SURFACE', 'FRAME'],
    });
    expect(vendorLimitsOf({ roundsLeft: 0, start: { ok: false, reason: 'SPEND' }, spendUsedUp: true, run: run(), versions })).toEqual({
      roundsLeft: 0, allowance: 'USED_UP', reached: 'SPEND', whenReached: ['ACCEPT_EXISTING', 'ASK_TEAM'], canCorrect: false, layers: ['PARTS', 'SURFACE', 'FRAME'],
    });
    for (const over of [{ status: 'PENDING' as const }, { purgedAt: at }, { purgeDueAt: new Date('2020-01-01T00:00:00Z') }]) {
      expect(vendorLimitsOf({ roundsLeft: 3, start: { ok: true }, spendUsedUp: false, run: run(over), versions }).canCorrect).toBe(false);
    }
    expect(vendorLimitsOf({ roundsLeft: 3, start: { ok: true }, spendUsedUp: false, run: run({ status: 'ACCEPTED' }), versions }).canCorrect).toBe(true);
    expect(vendorLimitsOf({ roundsLeft: 3, start: { ok: true }, spendUsedUp: false, run: null, versions: [] }).canCorrect).toBe(false);
  });
});

describe('after part 10: each failed round\'s reason, and whether the run is in review', () => {
  const correction = (roundId: string, minute: number): CorrectionRow => ({
    id: `c-${roundId}`, runId: RUN, roundId, baseVersionId: version(1).id, position: 0, layer: 'PARTS', text: 'x', photo: null, render: null, counts: null,
    createdById: 'u', createdAt: new Date(at.getTime() + minute * 60_000),
  });

  it('a round that failed at its render says the version\'s code; the newest failed round says the run\'s; an older one without a version says nothing', () => {
    const versions = [version(1), version(2, { roundId: 'r-render', origin: 'CORRECTION', layer: 'PARTS', status: 'FAILED', failureCode: 'RENDER_FAILED', glbKey: null, renders: null, createdAt: new Date(at.getTime() + 2 * 60_000) })];
    const view = vendorRunOf(PRODUCT, run({ failureCode: 'DRAFT_UNUSABLE' }), versions, [], {
      corrections: [correction('r-old', 1), correction('r-render', 2), correction('r-new', 3)], answered: [],
    });
    expect(view.rounds.map((round) => [round.id, round.state, round.reason])).toEqual([
      ['r-old', 'FAILED', null], ['r-render', 'FAILED', 'COULD_NOT_RENDER'], ['r-new', 'FAILED', 'COULD_NOT_BUILD'],
    ]);
    // A working run's code is its last wait, not a failure: no round reads it.
    const working = vendorRunOf(PRODUCT, run({ status: 'PENDING', step: 'PREPARE', failureCode: 'AI_BUSY', roundId: 'r-now', roundOrigin: 'CORRECTION', roundLayer: 'PARTS' }), [version(1)], [], {
      corrections: [correction('r-old', 1)], answered: [],
    });
    expect(working.rounds.find((round) => round.id === 'r-old')!.reason).toBeNull();
  });

  it('inReview is the store\'s answer for a live run, and false for a run that ended', () => {
    expect(vendorRunOf(PRODUCT, run({ status: 'ACCEPTED' }), [version(1)], [], { corrections: [], answered: [], inReview: true }).inReview).toBe(true);
    expect(vendorRunOf(PRODUCT, run(), [version(1)], []).inReview).toBe(false);
    expect(vendorRunOf(PRODUCT, run({ status: 'EXPIRED', failureCode: 'EVIDENCE_GONE', finishedAt: at }), [version(1)], [], { corrections: [], answered: [], inReview: true }).inReview).toBe(false);
  });
});

describe('review of part 8: what the page needs to say a true sentence about the frame (closed values only)', () => {
  const frameRow = (level: string, detail: Record<string, unknown>) => ({ code: 'FRAME_UNMEASURED', layer: 'frame', level, question: false, reshoot: false, detail });
  it('FRAME_UNMEASURED NOT_CHECKED carries a closed reason; an OK row carries none; a stored scan reason reads NOT_MEASURED (plan rule 32(f))', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ reason: 'NO_SCAN' }, 'NOT_MEASURED'], [{ reason: 'LANDMARKS_BLOCKED' }, 'NOT_MEASURED'], [{ reason: 'FEW_FEET' }, 'NOT_MEASURED'],
      [{ reason: 'NO_SCAN', frameLayer: 'NO_SCAN', ranAs: 'PARTS' }, 'NOT_MEASURED'], [{ frameLayer: 'BAR_TOO_THICK', ranAs: 'PARTS' }, 'NOT_THIN_FRAME'],
      [{ frameLayer: 'CALL_FAILED' }, 'FRAME_LAYER_FAILED'], [{ frameLayer: 'RETRIES_USED' }, 'FRAME_LAYER_FAILED'], [{ frameLayer: 'BUDGET' }, 'BUDGET'],
      [{ frameLayer: 'PRODUCT_CAPPED' }, 'PRODUCT_LIMIT'], [{ frameLayer: 'FEET_UNMATCHED' }, 'FEET_UNMATCHED'], [{ frameLayer: 'NOT_RUN' }, 'NOT_MEASURED'], [{ frameLayer: 'SOMETHING_NEW' }, 'NOT_MEASURED'],
    ];
    for (const [detail, reason] of cases) expect(vendorChecksOf([frameRow('NOT_CHECKED', detail)])[0]).toMatchObject({ reason, action: 'NONE' });
    expect(vendorChecksOf([frameRow('OK', { outcome: 'MEASURED' })])[0]).not.toHaveProperty('reason');
  });

  it('COUNT_DIFFERS and PARTS_REMOVED carry their causes; the numbers stay in the database', () => {
    const counted = (entries: unknown[]) => ({ code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, detail: { count: 1, counted: entries } });
    expect(vendorChecksOf([counted([{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 2 }, { key: 'LEGS', source: 'VENDOR', stated: 3, built: 2 }])])[0]).toEqual({
      code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT', sources: ['STATED', 'SCAN'],
    });
    expect(vendorChecksOf([counted([{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 4 }, { key: 'LEGS', source: 'VENDOR', stated: 3, built: 4 }])])[0]!.sources).toEqual(['STATED']);
    const removed = (level: string, detail: Record<string, unknown>) => vendorChecksOf([{ code: 'PARTS_REMOVED', layer: 'structure', level, question: false, reshoot: false, detail }])[0]!;
    expect(removed('FAIL', { count: 2, parts: ['a', 'b'] })).toMatchObject({ action: 'CORRECT', sources: ['PARTS'] });
    expect(removed('FAIL', { count: 1, parts: ['a'], frameBars: { before: 4, after: 2 } }).sources).toEqual(['PARTS', 'FRAME_BARS']);
    expect(removed('FLAG', { count: 0, parts: [], frameBars: { before: 6, after: 4, drafted: true } })).toMatchObject({ action: 'CORRECT', sources: ['FRAME_BARS_DRAFTED'] });
    expect(removed('OK', { count: 0 })).not.toHaveProperty('sources');
  });

  it('a FRAME version says whether it ran as FRAME or as PARTS; no other version carries the field', () => {
    const asParts = [{ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, detail: { frameLayer: 'NO_SCAN', ranAs: 'PARTS' } }];
    const asFrame = [{ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'OK', question: false, reshoot: false, detail: { outcome: 'MEASURED' } }];
    const view = (over: Partial<PhotoModelVersionRow>) => vendorRunOf(PRODUCT, run(), [version(2, { origin: 'CORRECTION', ...over })], []).versions[0]!;
    expect(view({ layer: 'FRAME', checks: asParts }).ranAs).toBe('PARTS');
    expect(view({ layer: 'FRAME', checks: asFrame }).ranAs).toBe('FRAME');
    expect(view({ layer: 'PARTS', checks: asFrame })).not.toHaveProperty('ranAs');
  });
});

describe('the closed tables are read as own properties only (a stored word of Object.prototype is not a value)', () => {
  const PROTO_WORDS = ['toString', '__proto__', 'constructor', 'hasOwnProperty', 'valueOf'];

  it('FRAME_UNMEASURED: a frameLayer or reason named like a prototype member reads NOT_MEASURED', () => {
    for (const word of PROTO_WORDS) {
      expect(vendorFrameReasonOf({ frameLayer: word })).toBe('NOT_MEASURED');
      expect(vendorFrameReasonOf({ reason: word })).toBe('NOT_MEASURED');
      const row = vendorChecksOf([{ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, detail: { frameLayer: word } }])[0]!;
      expect(row.reason).toBe('NOT_MEASURED');
      expect(JSON.parse(JSON.stringify(row))).toMatchObject({ reason: 'NOT_MEASURED' });
    }
    // A detail parsed from JSON with an own "__proto__" key, as jsonb gives it back.
    expect(vendorFrameReasonOf(JSON.parse('{"frameLayer":"__proto__"}'))).toBe('NOT_MEASURED');
  });

  it('a run\'s or a round\'s stored code named like a prototype member is INTERNAL, never a function', () => {
    for (const word of PROTO_WORDS) expect(vendorReasonOf(word)).toBe('INTERNAL');
    expect(vendorRunOf(PRODUCT, run({ failureCode: 'toString' }), [version(1)], []).reason).toBe('INTERNAL');
  });

  it('a turned-down cause named like a prototype member is MODEL_TURNED_DOWN', () => {
    for (const word of PROTO_WORDS) expect(turnedDownReasonOf(word as never)).toBe('MODEL_TURNED_DOWN');
  });

  it('a question row whose code is a prototype member opens no ANSWER (it is the vendor\'s to correct, like any other FAIL)', () => {
    for (const code of ['toString', 'constructor', 'valueOf']) {
      expect(vendorCheckAction({ code, layer: 'structure', level: 'FAIL', question: true, reshoot: false })).toBe('CORRECT');
      expect(vendorCheckAction({ code, layer: 'structure', level: 'FLAG', question: true, reshoot: false })).toBe('NONE');
    }
    expect(ownEntryOf({ A: 1 }, 'toString')).toBeUndefined();
    expect(ownEntryOf({ A: 1 }, 'A')).toBe(1);
    expect(ownEntryOf({ A: 1 }, null)).toBeUndefined();
  });
});

describe('a FRAME round says how it ran, from the version it wrote (closed value; null when no version is stored)', () => {
  const at2 = (minute: number) => new Date(at.getTime() + minute * 60_000);
  const correction = (roundId: string, minute: number, layer: CorrectionRow['layer'] = 'FRAME'): CorrectionRow => ({
    id: `c-${roundId}`, runId: RUN, roundId, baseVersionId: version(1).id, position: 0, layer, text: 'x', photo: null, render: null, counts: null,
    createdById: 'u', createdAt: at2(minute),
  });
  const asParts = [{ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, detail: { frameLayer: 'NO_SCAN', ranAs: 'PARTS' } }];
  const asFrame = [{ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'OK', question: false, reshoot: false, detail: { outcome: 'MEASURED' } }];
  const roundVersion = (n: number, roundId: string, over: Partial<PhotoModelVersionRow>) =>
    version(n, { roundId, origin: 'CORRECTION', layer: 'FRAME', parentVersionId: version(1).id, createdAt: at2(n), ...over });

  it('DONE as FRAME, DONE as PARTS (frame record), FAILED at the render as PARTS, FAILED before any version null; other layers carry no field', () => {
    const versions = [
      version(1),
      roundVersion(2, 'r-frame', { checks: asFrame }),
      roundVersion(3, 'r-parts', { checks: asFrame, frameRanAs: 'PARTS' }),
      roundVersion(4, 'r-render', { checks: asParts, status: 'FAILED', failureCode: 'RENDER_FAILED', glbKey: null, renders: null }),
    ];
    const view = vendorRunOf(PRODUCT, run({ failureCode: 'DRAFT_UNUSABLE' }), versions, [], {
      corrections: [correction('r-frame', 2), correction('r-parts', 3), correction('r-render', 4), correction('r-early', 5), correction('r-surface', 6, 'SURFACE')], answered: [],
    });
    expect(view.rounds.map((round) => [round.id, round.state, round.ranAs])).toEqual([
      ['r-frame', 'DONE', 'FRAME'], ['r-parts', 'DONE', 'PARTS'], ['r-render', 'FAILED', 'PARTS'], ['r-early', 'FAILED', null], ['r-surface', 'FAILED', undefined],
    ]);
    expect(view.rounds.find((round) => round.id === 'r-surface')).not.toHaveProperty('ranAs');
    expect(view.rounds.find((round) => round.id === 'r-early')).toHaveProperty('ranAs', null);
  });

  it('a working FRAME round has nothing stored yet (null); the READY version of a round wins over a FAILED one of it', () => {
    const working = vendorRunOf(PRODUCT, run({ status: 'RUNNING', step: 'REVISE', roundId: 'r-now', roundOrigin: 'CORRECTION', roundLayer: 'FRAME' }), [version(1)], [], {
      corrections: [correction('r-now', 1)], answered: [],
    });
    expect(working.rounds).toEqual([expect.objectContaining({ id: 'r-now', state: 'WORKING', ranAs: null })]);
    const both = vendorRunOf(PRODUCT, run(), [
      version(1),
      roundVersion(2, 'r-two', { checks: asParts, status: 'FAILED', failureCode: 'RENDER_FAILED', glbKey: null, renders: null }),
      roundVersion(3, 'r-two', { checks: asFrame }),
    ], [], { corrections: [correction('r-two', 2)], answered: [] });
    expect(both.rounds).toEqual([expect.objectContaining({ id: 'r-two', state: 'DONE', ranAs: 'FRAME' })]);
  });
});
