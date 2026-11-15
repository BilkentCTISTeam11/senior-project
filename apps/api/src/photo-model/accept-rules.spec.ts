import { describe, expect, it } from 'vitest';
import { MAX_RAW_UPLOAD, rawModelFormat } from '../assets/asset-intake';
import { acceptRequirements } from './accept-rules';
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

describe('OC-10a review minor 8: the shared intake refuses what an upload refuses', () => {
  it('an empty file, a file over the raw cap, and bytes that are no model are refused; a GLB header is a GLB', () => {
    expect(rawModelFormat(Buffer.alloc(0), 'model.glb')).toBeNull();
    expect(rawModelFormat(Buffer.alloc(MAX_RAW_UPLOAD + 1, 0x67), 'model.glb')).toBeNull();
    expect(rawModelFormat(Buffer.from('not a model at all'), 'model.png')).toBeNull();
    expect(rawModelFormat(Buffer.concat([Buffer.from('glTF', 'latin1'), Buffer.alloc(16)]), 'model.glb')).toBe('GLB');
  });
});
