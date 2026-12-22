import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { answerText, CANNOT_TELL, NONE, parseReviewAnswers, questionSubject, REVIEW_CATALOGUE_VERSION, REVIEW_QUESTIONS, REVIEW_SYSTEM_SC5B, reviewAnswersOf, reviewQuestionsText } from './review-questions';

describe('OC-30 step 5: the question catalogue', () => {
  it('is frozen: its text is pinned to its version (a change is a new version, with its reason in the OC-30 doc)', () => {
    const sha = createHash('sha256').update(JSON.stringify([REVIEW_SYSTEM_SC5B, reviewQuestionsText()])).digest('hex');
    expect({ version: REVIEW_CATALOGUE_VERSION, questions: REVIEW_QUESTIONS.length, sha }).toEqual({ version: 'q2', questions: 30, sha: '3326ad7b1a8c029c6ab1a96e879fca4694c0f0c4ca421eb37bd5882b5106ca40' });
  });
  it('every question allows "cannot tell", has its own id and closed options', () => {
    expect(new Set(REVIEW_QUESTIONS.map((question) => question.id)).size).toBe(REVIEW_QUESTIONS.length);
    const lines = reviewQuestionsText().split('\n').filter((line) => line.startsWith('   '));
    expect(lines).toHaveLength(REVIEW_QUESTIONS.length);
    expect(lines.every((line) => line.endsWith(CANNOT_TELL))).toBe(true);
    for (const question of REVIEW_QUESTIONS) expect(question.options === undefined).toBe(question.kind === 'count' || question.kind === 'percent');
  });
  it('reads answers leniently and drops what is not in the catalogue', () => {
    const text = 'Here:\n{"answers":[{"q":"back_lean","a":"Clear","p":[1,2]},{"q":"back_lean","a":"slight","p":[0]},{"q":"leg_count","a":"4","p":0},{"q":"seat_height","a":"48 %","p":[]},{"q":"side_lean","a":"wonky"},'
      + '{"q":"face_features","a":["vent","logo"],"p":[0]},{"q":"handle_count","a":2.5},{"q":"front_leaves","a":"none"},{"q":"what","a":1},{"q":"side_pieces","a":"cannot tell"},{"q":"under_gap","a":140},7]}';
    expect(parseReviewAnswers(text)).toEqual([
      { q: 'back_lean', a: 'clear', p: [1, 2] }, { q: 'leg_count', a: 4, p: [0] }, { q: 'seat_height', a: 48, p: [] }, { q: 'face_features', a: ['vent'], p: [0] }, { q: 'front_leaves', a: NONE, p: [] }, { q: 'side_pieces', a: CANNOT_TELL, p: [] },
    ]);
    for (const bad of ['', 'no json', '{"answers":3}', '{"answers":[]}', '{"answers":[{"q":"x"}]}', '{broken']) expect(parseReviewAnswers(bad)).toBeNull();
    // Stored answers read back as they were.
    const read = parseReviewAnswers(text)!;
    expect(reviewAnswersOf(JSON.parse(JSON.stringify(read)))).toEqual(read);
  });
  it('says an answer in words', () => {
    expect([questionSubject('back_lean'), answerText('back_lean', 'clear'), answerText('seat_height', '48'), answerText('leg_count', '4'), answerText('front_plan', 'straight'), answerText('front_leaves', 'none')])
      .toEqual(['back lean', 'clear (about 9 to 15)', '48 %', '4', 'straight', 'none']);
  });
});
