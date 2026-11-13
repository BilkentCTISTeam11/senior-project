import { describe, expect, it } from 'vitest';
import { JUDGE_ADVICE_CODES, JUDGE_FLAW_CODES, JUDGE_VIEWS } from './codes';
import { judgeAnswerOf } from './judge-answer';

const base = { score: 70, layout: 71, detail: 72, materials: 73, flaws: [], advice: [], noteTr: 'İyi. Sorun yok.' };

describe('OC-08 lenient judge answer parser', () => {
  it('returns null only for what is not an object or has no usable score', () => {
    for (const value of [null, undefined, 0, 82, '82', true, [], [base], () => base, Symbol('x')]) expect(judgeAnswerOf(value)).toBeNull();
    for (const score of [undefined, null, '', ' ', 'high', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, {}, [70], true]) {
      expect(judgeAnswerOf({ ...base, score })).toBeNull();
    }
    // Everything else is an answer, however little of it is left.
    expect(judgeAnswerOf({ score: 5 })).toEqual({ score: 5, layout: null, detail: null, materials: null, flaws: [], advice: [], noteTr: '' });
  });

  it('clamps the four scores to whole numbers from 0 to 100', () => {
    expect(judgeAnswerOf({ ...base, score: 81.6, layout: 140, detail: -3, materials: 0 })).toMatchObject({ score: 82, layout: 100, detail: 0, materials: 0 });
    expect(judgeAnswerOf({ ...base, score: 1e308, layout: -1e308, detail: 99.5, materials: 49.4 })).toMatchObject({ score: 100, layout: 0, detail: 100, materials: 49 });
    // A number written as a string is still a number; anything else is not.
    expect(judgeAnswerOf({ ...base, score: ' 64 ', layout: '64.4' })).toMatchObject({ score: 64, layout: 64 });
  });

  it('turns a missing or unusable sub-score into null and keeps the rest', () => {
    const parsed = judgeAnswerOf({ score: 60, layout: 'wide', detail: Number.NaN, flaws: [{ code: 'HOLE', view: 'top', severity: 'major' }], noteTr: 'x' });
    expect(parsed).toEqual({ score: 60, layout: null, detail: null, materials: null, flaws: [{ code: 'HOLE', view: 'top', severity: 'major' }], advice: [], noteTr: 'x' });
    expect(judgeAnswerOf({ ...base, materials: Number.POSITIVE_INFINITY, layout: [80], detail: { value: 80 } })).toMatchObject({ layout: null, detail: null, materials: null });
  });

  it('cuts noteTr at 400 characters without splitting a character, and takes only a string for it', () => {
    expect(judgeAnswerOf({ ...base, noteTr: 'ş'.repeat(1000) })?.noteTr).toBe('ş'.repeat(400));
    const emoji = judgeAnswerOf({ ...base, noteTr: '🪑'.repeat(500) })!.noteTr;
    expect(Array.from(emoji)).toHaveLength(400);
    expect(emoji.endsWith('🪑')).toBe(true);
    expect(judgeAnswerOf({ ...base, noteTr: `  ${'a'.repeat(399)}  b` })?.noteTr).toBe('a'.repeat(399));
    for (const noteTr of [undefined, null, 7, ['a'], { text: 'a' }]) expect(judgeAnswerOf({ ...base, noteTr })?.noteTr).toBe('');
    // A huge string is cut, not walked.
    expect(judgeAnswerOf({ ...base, noteTr: 'x'.repeat(5_000_000) })?.noteTr).toHaveLength(400);
  });

  it('drops flaws with an unknown code or view, keeps an unknown severity as minor, and keeps each code and view once', () => {
    const parsed = judgeAnswerOf({
      ...base,
      flaws: [
        { code: 'HOLE', view: 'top', severity: 'minor' },
        { code: 'DUSTY', view: 'top', severity: 'major' },
        { code: 'HOLE', view: 'inside', severity: 'major' },
        { code: 'HOLE', view: 'top', severity: 'major' },
        { code: 'HOLE', view: 'back', severity: 'huge' },
        { code: ' melted_surface ', view: 'LEFT', severity: 'MAJOR' },
        { code: 7, view: 'top', severity: 'major' },
        { view: 'top', severity: 'major' },
        null, 'HOLE', 42, ['HOLE', 'top', 'major'],
      ],
    });
    expect(parsed?.flaws).toEqual([
      { code: 'HOLE', view: 'top', severity: 'major' },
      { code: 'HOLE', view: 'back', severity: 'minor' },
      { code: 'MELTED_SURFACE', view: 'left', severity: 'major' },
    ]);
  });

  it('drops advice with an unknown code, turns an unknown part into no part, and keeps each code and part once', () => {
    const parsed = judgeAnswerOf({
      ...base,
      advice: [
        { code: 'ADD_CLOSEUP', part: 'HANDLE' },
        { code: 'ADD_CLOSEUP', part: 'HANDLE' },
        { code: 'ADD_CLOSEUP', part: 'LEG' },
        { code: 'ADD_CLOSEUP', part: 'KNOB' },
        { code: 'ADD_CLOSEUP', part: null },
        { code: 'ADD_CLOSEUP' },
        { code: 'CHECK_SIZE', part: null },
        { code: 'USE_PHOTO_ROUTE', part: 12 },
        { code: 'reshoot_slower', part: ['TOP'] },
        'USE_PHOTO_ROUTE', null, 3,
      ],
    });
    expect(parsed?.advice).toEqual([
      { code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } },
      { code: 'ADD_CLOSEUP', params: { part: 'LEG' } },
      { code: 'ADD_CLOSEUP', params: {} },
      { code: 'USE_PHOTO_ROUTE', params: {} },
      { code: 'RESHOOT_SLOWER', params: {} },
    ]);
  });

  it('caps flaws at 12 and advice at 6, also for huge arrays', () => {
    const everyFlaw = JUDGE_FLAW_CODES.flatMap((code) => JUDGE_VIEWS.map((view) => ({ code, view, severity: 'minor' })));
    const everyAdvice = JUDGE_ADVICE_CODES.map((code) => ({ code, part: null }));
    const parsed = judgeAnswerOf({ ...base, flaws: everyFlaw, advice: everyAdvice });
    expect(parsed?.flaws).toHaveLength(12);
    expect(parsed?.flaws).toEqual(everyFlaw.slice(0, 12));
    expect(parsed?.advice).toEqual(everyAdvice.slice(0, 6).map(({ code }) => ({ code, params: {} })));

    const huge = Array.from({ length: 300_000 }, (_, i) => ({ code: 'HOLE', view: JUDGE_VIEWS[i % 6], severity: 'major' }));
    const started = Date.now();
    expect(judgeAnswerOf({ ...base, flaws: huge, advice: huge })).toMatchObject({ flaws: JUDGE_VIEWS.map((view) => ({ code: 'HOLE', view, severity: 'major' })), advice: [] });
    expect(Date.now() - started).toBeLessThan(1000);
    // A later repeat of a kept flaw still raises its severity after the list is full.
    const full = [...everyFlaw.slice(0, 12), { code: 'HOLE', view: 'front', severity: 'major' }];
    expect(judgeAnswerOf({ ...base, flaws: full })?.flaws[0]).toEqual({ code: 'HOLE', view: 'front', severity: 'major' });
  });

  it('takes strings, numbers and objects where arrays are expected as empty lists', () => {
    for (const wrong of ['HOLE', 7, { code: 'HOLE', view: 'top', severity: 'major' }, null, undefined, true]) {
      expect(judgeAnswerOf({ ...base, flaws: wrong, advice: wrong })).toMatchObject({ score: 70, flaws: [], advice: [] });
    }
  });

  it('never throws, whatever the value does', () => {
    const throwing = new Proxy({}, { get() { throw new Error('no'); } });
    expect(judgeAnswerOf(throwing)).toBeNull();
    const getter = { ...base, get flaws(): unknown { throw new Error('no'); } };
    expect(judgeAnswerOf(getter)).toBeNull();
    const item = { get code(): unknown { throw new Error('no'); }, view: 'top', severity: 'major' };
    expect(() => judgeAnswerOf({ ...base, flaws: [item] })).not.toThrow();
    // Prototype names are not codes.
    expect(judgeAnswerOf({ ...base, flaws: [{ code: 'constructor', view: 'toString', severity: '__proto__' }], advice: [{ code: 'hasOwnProperty', part: 'valueOf' }] })).toMatchObject({ flaws: [], advice: [] });
    expect(judgeAnswerOf(JSON.parse('{"score": 50, "__proto__": {"score": 0}, "flaws": {"length": 3}}'))).toMatchObject({ score: 50, flaws: [] });
  });

  it('returns a fresh object that shares nothing with the input', () => {
    const input = { ...base, flaws: [{ code: 'HOLE', view: 'top', severity: 'major', note: 'x' }], advice: [{ code: 'ADD_CLOSEUP', part: 'LEG', why: 'y' }] };
    const parsed = judgeAnswerOf(input)!;
    expect(parsed.flaws[0]).toEqual({ code: 'HOLE', view: 'top', severity: 'major' });
    expect(parsed.advice[0]).toEqual({ code: 'ADD_CLOSEUP', params: { part: 'LEG' } });
    expect(Object.keys(parsed)).toEqual(['score', 'layout', 'detail', 'materials', 'flaws', 'advice', 'noteTr']);
  });
});
