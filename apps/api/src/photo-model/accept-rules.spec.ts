import { describe, expect, it } from 'vitest';
import { MAX_RAW_UPLOAD, rawModelFormat } from '../assets/asset-intake';
import { acceptanceRecord, acceptRequirements, missingForAccept, parseAcceptBody, statementOf } from './accept-rules';
import type { QuestionRow } from './round-store';

const VERSION = 'v1';
const checks = [{ code: 'PART_FLOATS', layer: 'structure', level: 'FAIL', question: true, reshoot: false }];
const question = (over: Partial<QuestionRow>): QuestionRow => ({
  id: 'q1', runId: 'r', versionId: VERSION, position: 0, source: 'CHECK', code: 'PART_FLOATS', params: {}, kind: 'YES_NO', options: [], photoIndex: null, text: null,
  status: 'ANSWERED', answer: { yes: true }, answeredAt: new Date(0), answeredById: 'u', answerRoundId: 'r2', createdAt: new Date(0), ...over,
});
const answered = (q: QuestionRow) => acceptRequirements(checks, VERSION, [q]).answered.map((entry) => entry.code);

describe('OC-10a review minor 10: which answers clear a FAIL for accept', () => {
  it('the check\'s own question: yes clears; no, a free sentence, an empty answer do not', () => {
    expect(answered(question({}))).toEqual(['PART_FLOATS']);
    expect(answered(question({ answer: { yes: false } }))).toEqual([]);
    expect(answered(question({ kind: 'TEXT', answer: { text: 'Evet, öyle' } }))).toEqual([]);
    expect(answered(question({ answer: null }))).toEqual([]);
    expect(answered(question({ kind: 'COUNT', answer: { count: 3 } }))).toEqual(['PART_FLOATS']);
    expect(answered(question({ kind: 'CHOICE', answer: { choice: 'FLOOR' } }))).toEqual(['PART_FLOATS']);
  });

  it('a model\'s question that shares the code is not the check\'s question', () => {
    expect(answered(question({ source: 'MODEL' }))).toEqual([]);
  });
});

describe('coordinator\'s item after the review of 82ad7418: the statement recorded for a confirmed FAIL is the server\'s own', () => {
  // PATTERN_SEAM is a fault of our code (TEAM); PARTS_INTERSECT a finding about the product (CORRECT); a file-layer FAIL is TEAM;
  // MIXED has one TEAM row (file layer) and one the vendor can act on, so it is not a TEAM code.
  const table = [
    { code: 'PATTERN_SEAM', layer: 'surface', level: 'FAIL', question: false, reshoot: false },
    { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: false, reshoot: false },
    { code: 'MIXED', layer: 'file', level: 'FAIL', question: false, reshoot: false },
    { code: 'MIXED', layer: 'structure', level: 'FAIL', question: false, reshoot: false },
    { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false },
  ];
  const need = acceptRequirements(table, VERSION, []);

  it('TEAM codes are those whose every FAIL row is TEAM', () => {
    expect(need.fails).toEqual(['PATTERN_SEAM', 'PARTS_INTERSECT', 'MIXED']);
    expect(need.team).toEqual(['PATTERN_SEAM']);
    expect(statementOf(need, 'PATTERN_SEAM')).toBe('ACCEPTED_AS_IS');
    expect(statementOf(need, 'PARTS_INTERSECT')).toBe('PRODUCT_IS_LIKE_THIS');
    expect(statementOf(need, 'MIXED')).toBe('PRODUCT_IS_LIKE_THIS');
  });

  it('either word from the client confirms the code; the record carries the derived statement, never the client\'s', () => {
    for (const sent of ['PRODUCT_IS_LIKE_THIS', 'ACCEPTED_AS_IS']) {
      const parsed = parseAcceptBody({ confirmations: { PATTERN_SEAM: sent, PARTS_INTERSECT: sent, MIXED: sent } }, need);
      expect(parsed.ok, sent).toBe(true);
      if (!parsed.ok) continue;
      const record = acceptanceRecord({ userId: 'u', at: new Date(0), requirements: need, body: parsed.body });
      expect(record.fails, sent).toEqual([
        { code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS' },
        { code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' },
        { code: 'MIXED', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' },
      ]);
    }
    expect(parseAcceptBody({ confirmations: { PATTERN_SEAM: 'YES' } }, need)).toMatchObject({ ok: false, code: 'ACCEPT_BODY_INVALID' });
    expect(parseAcceptBody({ confirmations: { PATTERN_SEAM: true } }, need)).toMatchObject({ ok: false, code: 'ACCEPT_BODY_INVALID' });
  });

  it('what is missing says per code whether it is a TEAM code', () => {
    const missing = missingForAccept(need, { confirmations: ['PARTS_INTERSECT'], comparedLayers: [] });
    expect(missing).toEqual({
      unconfirmed: ['PATTERN_SEAM', 'MIXED'], unconfirmedChecks: [{ code: 'PATTERN_SEAM', team: true }, { code: 'MIXED', team: false }], unticked: [],
    });
  });
});

describe('OC-10a review minor 8: the shared intake refuses what an upload refuses', () => {
  it('an empty file, a file over the raw cap, and bytes that are no model are refused; a GLB header is a GLB', () => {
    expect(rawModelFormat(Buffer.alloc(0), 'model.glb')).toBeNull();
    expect(rawModelFormat(Buffer.alloc(MAX_RAW_UPLOAD + 1, 0x67), 'model.glb')).toBeNull();
    expect(rawModelFormat(Buffer.from('not a model at all'), 'model.png')).toBeNull();
    expect(rawModelFormat(Buffer.concat([Buffer.from('glTF', 'latin1'), Buffer.alloc(16)]), 'model.glb')).toBe('GLB');
  });
});
