import { describe, expect, it } from 'vitest';
import {
  CHECK_QUESTION_CODES, cleanSentence, CORRECTION_COUNT_KEYS, parseAnswer, parseCorrectionPoint, parseCorrectionRound, parseQuestion, parseQuestions,
  parseRect, QUESTION_KINDS, readsAsRating, SIZE_MISMATCH_OPTIONS, sizeMismatchQuestion,
} from './correction';
import { questionHoldsRun } from './run-state';

const VERSION = '0198a7c2-1111-7222-8333-444455556666';
const context = { frameCount: 4 };
const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

describe('a vendor sentence', () => {
  it('control characters, line separators and bidirectional overrides become spaces; white space is collapsed and trimmed', () => {
    expect(cleanSentence('  Arka ayak\tdaha\nkisa\r\n olmali  ')).toBe('Arka ayak daha kisa olmali');
    expect(cleanSentence('a\u0000b\u001Bc\u007Fd\u0085e')).toBe('a b c d e');
    expect(cleanSentence('sol\u2028sag\u2029ust')).toBe('sol sag ust');
    expect(cleanSentence('ab\u202Ecd\u202C\u2066\u2069ef')).toBe('ab cd ef');
    // Turkish letters and an emoji are ordinary text.
    expect(cleanSentence('Kolçak çok geniş, üç ayaklı 🙂')).toBe('Kolçak çok geniş, üç ayaklı 🙂');
  });

  it('at most 300 characters, counted as the database counts them; longer is refused, never cut; empty is refused', () => {
    expect(cleanSentence('ş'.repeat(300))).toHaveLength(300);
    expect(cleanSentence('ş'.repeat(301))).toBeNull();
    expect(cleanSentence('🙂'.repeat(300))).not.toBeNull();
    expect(cleanSentence('🙂'.repeat(301))).toBeNull();
    expect(cleanSentence(' \n\t ')).toBeNull();
    expect(cleanSentence(42)).toBeNull();
    expect(cleanSentence('x'.repeat(161), 160)).toBeNull();
  });
});

describe('a mark', () => {
  it('is a rectangle inside the image, at least a hundredth of each side', () => {
    expect(parseRect(rect)).toEqual(rect);
    expect(parseRect({ x: 0, y: 0, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    for (const bad of [{ ...rect, x: -0.1 }, { ...rect, w: 0.95 }, { ...rect, h: 0.9 }, { ...rect, w: 0.001 }, { ...rect, y: Number.NaN }, { ...rect, x: '0.1' }, [0, 0, 1, 1], null]) {
      expect(parseRect(bad)).toBeNull();
    }
  });
});

describe('a correction point (D6)', () => {
  const point = (over: Record<string, unknown> = {}) => parseCorrectionPoint({ text: 'Ayaklar daha ince', ...over }, context);

  it('one sentence alone is a point; marks and counts are optional', () => {
    expect(point()).toEqual({ ok: true, point: { text: 'Ayaklar daha ince', photo: null, render: null, counts: null } });
    expect(point({ photo: { index: 3, rect }, render: { versionId: VERSION, view: 'front_left', rect }, counts: { LEGS: 3, BARS_AT_MARK: 5 } })).toEqual({
      ok: true,
      point: { text: 'Ayaklar daha ince', photo: { index: 3, rect }, render: { versionId: VERSION, view: 'front_left', rect }, counts: { LEGS: 3, BARS_AT_MARK: 5 } },
    });
  });

  it('refuses a missing, empty or too long sentence', () => {
    for (const text of [undefined, '', '   ', 'x'.repeat(301), 7]) expect(point({ text })).toEqual({ ok: false, code: 'TEXT_INVALID' });
  });

  it('a photo mark names a photo of the set and a rectangle on it', () => {
    for (const photo of [{ index: 4, rect }, { index: -1, rect }, { index: 1.5, rect }, { index: 1 }, { index: 1, rect: { ...rect, w: 2 } }, 'front']) {
      expect(point({ photo })).toEqual({ ok: false, code: 'PHOTO_MARK_INVALID' });
    }
    expect(parseCorrectionPoint({ text: 'x', photo: { index: 11, rect } }, { frameCount: 12 }).ok).toBe(true);
    expect(parseCorrectionPoint({ text: 'x', photo: { index: 12, rect } }, { frameCount: 13 }).ok).toBe(false);
  });

  it('a render mark names a version, one of the six views and a rectangle', () => {
    for (const render of [{ versionId: VERSION, view: 'back', rect }, { versionId: 'v1', view: 'front', rect }, { versionId: VERSION, view: 'front' }, { view: 'front', rect }]) {
      expect(point({ render })).toEqual({ ok: false, code: 'RENDER_MARK_INVALID' });
    }
  });

  it('counts have closed keys and whole numbers from 0 to 99; BARS_AT_MARK needs a mark', () => {
    for (const key of CORRECTION_COUNT_KEYS.filter((name) => name !== 'BARS_AT_MARK')) expect(point({ counts: { [key]: 0 } })).toMatchObject({ ok: true, point: { counts: { [key]: 0 } } });
    for (const counts of [{ WHEELS: 4 }, { LEGS: 2.5 }, { LEGS: -1 }, { LEGS: 100 }, { LEGS: '4' }, [4], { BARS_AT_MARK: 3 }]) {
      expect(point({ counts })).toEqual({ ok: false, code: 'COUNTS_INVALID' });
    }
    expect(point({ counts: { BARS_AT_MARK: 3 }, photo: { index: 0, rect } }).ok).toBe(true);
    expect(point({ counts: {} })).toMatchObject({ ok: true, point: { counts: null } });
  });
});

describe('a correction round (D6)', () => {
  const round = (layer: unknown, count: number) => parseCorrectionRound({ layer, points: Array.from({ length: count }, (_unused, index) => ({ text: `nokta ${index}` })) }, context);

  it('is 1 to 5 points of one layer chosen by the vendor', () => {
    for (const layer of ['FRAME', 'PARTS', 'SURFACE']) for (const count of [1, 5]) expect(round(layer, count)).toMatchObject({ ok: true, layer });
    expect(round('FRAME', 0)).toEqual({ ok: false, code: 'POINTS_COUNT' });
    expect(round('FRAME', 6)).toEqual({ ok: false, code: 'POINTS_COUNT' });
    for (const layer of ['DETAIL', 'frame', undefined]) expect(round(layer, 1)).toEqual({ ok: false, code: 'LAYER_INVALID' });
    expect(parseCorrectionRound(null, context)).toEqual({ ok: false, code: 'ROUND_INVALID' });
    // After part 10: a refusal of one point names it, 1-based.
    expect(parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'iyi' }, { text: '' }] }, context)).toEqual({ ok: false, code: 'TEXT_INVALID', point: 2 });
  });

  it('after part 10: every point-level refusal carries the point\'s position (1-based); a refusal of the round carries none', () => {
    const at3 = (bad: Record<string, unknown>) => parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'a' }, { text: 'b' }, { text: 'c', ...bad }] }, context);
    expect(at3({ text: '' })).toEqual({ ok: false, code: 'TEXT_INVALID', point: 3 });
    expect(at3({ photo: { index: 99, rect } })).toEqual({ ok: false, code: 'PHOTO_MARK_INVALID', point: 3 });
    expect(at3({ render: { versionId: 'nope', view: 'front', rect } })).toEqual({ ok: false, code: 'RENDER_MARK_INVALID', point: 3 });
    expect(at3({ counts: { LEGS: -1 } })).toEqual({ ok: false, code: 'COUNTS_INVALID', point: 3 });
    expect(parseCorrectionRound({ layer: 'PARTS', points: [] }, context)).toEqual({ ok: false, code: 'POINTS_COUNT' });
  });

  it('part 9: two layers in one round are refused; a point may repeat the round\'s own layer; unknown keys are refused', () => {
    expect(parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'a', layer: 'PARTS' }, { text: 'b', layer: 'SURFACE' }] }, context)).toEqual({ ok: false, code: 'LAYERS_MIXED', point: 2 });
    expect(parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'a', layer: 'PARTS' }] }, context)).toMatchObject({ ok: true, layer: 'PARTS' });
    expect(parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'a' }], extra: 1 }, context)).toEqual({ ok: false, code: 'ROUND_INVALID' });
    expect(parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'a', score: 9 }] }, context)).toEqual({ ok: false, code: 'ROUND_INVALID', point: 1 });
    expect(parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'a', photo: { index: 0, rect, mm: 3 } }] }, context)).toEqual({ ok: false, code: 'PHOTO_MARK_INVALID', point: 1 });
    expect(parseCorrectionRound({ layer: 'PARTS', points: [{ text: 'a', render: { versionId: VERSION, view: 'front', rect, region: {} } }] }, context)).toEqual({ ok: false, code: 'RENDER_MARK_INVALID', point: 1 });
    expect(parseCorrectionRound({ layer: 'PARTS', baseVersionId: VERSION, points: [{ text: 'a' }] }, context)).toMatchObject({ ok: true });
  });

  it('part 9: a sentence is stripped of control characters and counted after; 301 characters, a rating or only control characters are refused', () => {
    expect(point('Üç çubuk\u0000 küçük‮halkaya\n birleşir')).toMatchObject({ ok: true, point: { text: 'Üç çubuk küçük halkaya birleşir' } });
    expect(point(`${'ş'.repeat(299)}\u0007`)).toMatchObject({ ok: true });
    expect(point('ş'.repeat(301))).toEqual({ ok: false, code: 'TEXT_INVALID' });
    expect(point('\u0000\u0001 ')).toEqual({ ok: false, code: 'TEXT_INVALID' });
    expect(point('Bu bir L olmalı, üçgen değil')).toMatchObject({ ok: true });
    expect(point('Minder havada duruyor; 3 çubuk küçük halkaya birleşir')).toMatchObject({ ok: true });
  });

  it('review of part 9, decision 1: a vendor\'s amounts that read like ratings are ordinary text ("1/2", "%20 daha geniş")', () => {
    for (const text of ['Raf yüksekliğin 1/2 si kadar', '%20 daha geniş', 'Bu model 8/10', '5 yıldız']) expect(point(text)).toMatchObject({ ok: true, point: { text } });
    // The rating filter stays on the model's own questions.
    expect(readsAsRating('Kalite 8/10 mu?')).toBe(true);
  });

  it('review of part 9, M4: invisible format characters are taken out (zero-width, word joiner, BOM, soft hyphen, tag characters); the emoji joiner stays', () => {
    const tags = String.fromCodePoint(0xE0049, 0xE0067, 0xE006E, 0xE006F, 0xE0072, 0xE0065);
    expect(point(`Ra${String.fromCharCode(0x200B)}f a${String.fromCharCode(0x2060)}lçak${String.fromCharCode(0xFEFF)}${tags} ol${String.fromCharCode(0x00AD)}sun`)).toMatchObject({ ok: true, point: { text: 'Raf alçak olsun' } });
    for (const code of [0x200B, 0x200C, 0x200E, 0x200F, 0x2060, 0xFEFF]) expect(cleanSentence(`a${String.fromCharCode(code)}b`)).toBe('ab');
    const family = `👨${String.fromCharCode(0x200D)}👩`;
    expect(cleanSentence(`renk ${family}`)).toBe(`renk ${family}`);
    // A sentence of nothing but invisible characters is empty.
    expect(point(tags)).toEqual({ ok: false, code: 'TEXT_INVALID' });
  });

  it('review of part 9, minors 7 and 12: a rectangle has exactly x, y, w, h; cut back to the edge it stays at least a hundredth', () => {
    expect(parseRect({ ...rect, z: 1 })).toBeNull();
    // Inside the slack (x + w ≤ 1.0001), but cut back to the edge it would be 0.0099 wide: refused, never under the minimum.
    expect(parseRect({ x: 0.99008, y: 0, w: 0.01, h: 0.5 })).toBeNull();
    expect(parseRect({ x: 0.99, y: 0.5, w: 0.0100004, h: 0.5 })).toEqual({ x: 0.99, y: 0.5, w: 0.01, h: 0.5 });
    expect(point2({ photo: { index: 1, rect: { ...rect, extra: true } } })).toEqual({ ok: false, code: 'PHOTO_MARK_INVALID' });
  });
});

const point2 = (over: Record<string, unknown>) => parseCorrectionPoint({ text: 'x', ...over }, context);

const point = (text: string) => parseCorrectionPoint({ text }, context);

describe('part 9: a free-text answer', () => {
  it('is cleaned and capped like a correction sentence; a rating-like amount is ordinary text; nothing beside the one field', () => {
    expect(parseAnswer({ kind: 'TEXT', options: [] }, { text: ' Arka\tayak\u0000 yok ' })).toEqual({ text: 'Arka ayak yok' });
    expect(parseAnswer({ kind: 'TEXT', options: [] }, { text: 'x'.repeat(301) })).toBeNull();
    expect(parseAnswer({ kind: 'TEXT', options: [] }, { text: '%20 daha geniş' })).toEqual({ text: '%20 daha geniş' });
    expect(parseAnswer({ kind: 'COUNT', options: [] }, { count: 3, text: 'x' })).toBeNull();
    expect(parseAnswer({ kind: 'YES_NO', options: [] }, { yes: true, extra: 1 })).toBeNull();
  });
});

describe('a question (D7)', () => {
  const check = { source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT', params: { scanFeet: 3, modelLegs: 4 }, photoIndex: 2 };
  const model = { source: 'MODEL', code: 'HANDLE_KIND', kind: 'CHOICE', text: 'Kulp nasıl?', options: ['Çubuk', 'Düğme'], params: { part: 'door-1' } };

  it('a check question is closed: a known code, no text; a model question carries its own sentence', () => {
    expect(parseQuestion(check)).toEqual({ ...check, options: [], text: null });
    expect(parseQuestion(model)).toEqual({ ...model, photoIndex: null });
    for (const code of CHECK_QUESTION_CODES) expect(parseQuestion({ ...check, code })).not.toBeNull();
  });

  it('drops what it does not know', () => {
    for (const bad of [
      { ...check, code: 'NEW_CHECK' }, { ...check, text: 'serbest metin' }, { ...check, kind: 'RATING' }, { ...check, source: 'JUDGE' }, { ...check, code: 'leg_count' },
      { ...check, photoIndex: 12 }, { ...check, params: [1] }, { ...check, params: { score: 7 } }, { ...check, params: { deep: { Score: 7 } } }, { ...check, options: ['a', 'b'] },
      { ...model, code: 'LEG_COUNT' }, { ...model, text: undefined }, { ...model, text: 'x'.repeat(161) }, { ...model, text: 'Kalite 8/10 mu?' },
      { ...model, options: ['tek'] }, { ...model, options: ['a', 'a'] }, { ...model, options: ['1', '2', '3', '4', '5', '6', '7'] }, { ...model, options: ['a', 7] },
      { ...model, options: ['%70 dolu', 'boş'] }, { source: 'MODEL', code: 'UNCERTAIN', kind: 'YES_NO', text: 'Emin değilim' }, 'soru', null,
    ]) expect(parseQuestion(bad)).toBeNull();
  });

  it('an uncertain string without a closed twin is a free-text question', () => {
    expect(parseQuestion({ source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Arka panel görünmüyor' })).toMatchObject({ kind: 'TEXT', options: [], params: {} });
  });

  it('a sentence that reads as a rating is refused', () => {
    for (const text of ['8/10', 'yüzde 70% uygun', '%85 eminim', '3 / 5']) expect(readsAsRating(text)).toBe(true);
    for (const text of ['Üç ayak mı dört ayak mı?', '2 kapak var', 'Model 2024 mü?']) expect(readsAsRating(text)).toBe(false);
  });

  it('review minor 11: ratings in words, with a placeholder, in points and in stars are refused too; a product\'s own numbers are not', () => {
    const ratings = [
      'Bu model 8 out of 10 mu?', '10 üzerinden 8 verir misiniz?', 'Puan 7 mi?', 'puanı: 7', '7 puan uygun mu?', 'Benzerlik x/10', 'Emin değilim, ?/5',
      'score 8', 'Skor 9 olur mu?', 'rating 4', '8 points', '★★★☆☆', '⭐ kaç?', '5 yıldız mı?', '4 stars', 'yıldız: 5', 'Yüzde 70 mi?',
    ];
    for (const text of ratings) expect(readsAsRating(text), text).toBe(true);
    const questions = [
      'Ayaklar 10 cm mi?', 'Kapak sayısı 2 mi 3 mü?', 'Raf 5 tane mi?', 'Arka ayak 100 mm kısa mı?', 'Koltuk 3 kişilik mi?', 'Bu puf yıldız şeklinde mi?',
      'Is the top a star shape?', 'Does it have 10 legs or 5?', 'Çekmece 5 mi/6 mı?', 'Pointed feet or round?', 'Üzerinden örtü geçiyor mu?',
    ];
    for (const text of questions) expect(readsAsRating(text), text).toBe(false);
    // Through the parser: a model's question or option that reads as a rating is dropped, never stored.
    expect(parseQuestion({ source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Benzerlik 8 out of 10 mu?' })).toBeNull();
    expect(parseQuestion({ source: 'MODEL', code: 'MODEL_OTHER', kind: 'CHOICE', text: 'Hangisi?', options: ['5 yıldız', 'Ahşap'] })).toBeNull();
    expect(parseQuestion({ source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Ayaklar 10 cm mi?' })).not.toBeNull();
  });

  it('a version keeps at most five questions, in order', () => {
    const many = Array.from({ length: 8 }, (_unused, index) => ({ ...model, code: `SUBJECT_${index}` }));
    expect(parseQuestions([{ nonsense: true }, ...many]).map((question) => question.code)).toEqual(['SUBJECT_0', 'SUBJECT_1', 'SUBJECT_2', 'SUBJECT_3', 'SUBJECT_4']);
    expect(parseQuestions('none')).toEqual([]);
  });

  it('the size question is a closed choice, parses as a question, and is the only one that holds a run', () => {
    const question = sizeMismatchQuestion({ declared: { width: 0.5 }, scan: { width: 0.8 } });
    expect(parseQuestion(question)).toEqual(question);
    expect(question.options).toEqual([...SIZE_MISMATCH_OPTIONS]);
    expect(questionHoldsRun(question)).toBe(true);
    expect(questionHoldsRun(parseQuestion({ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT' })!)).toBe(false);
  });
});

describe('an answer (D7)', () => {
  it('fits the question\'s kind', () => {
    const options = ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'];
    expect(parseAnswer({ kind: 'COUNT', options: [] }, { count: 4 })).toEqual({ count: 4 });
    expect(parseAnswer({ kind: 'CHOICE', options }, { choice: 'USE_SCAN' })).toEqual({ choice: 'USE_SCAN' });
    expect(parseAnswer({ kind: 'YES_NO', options: [] }, { yes: false })).toEqual({ yes: false });
    expect(parseAnswer({ kind: 'TEXT', options: [] }, { text: ' iki\nraf ' })).toEqual({ text: 'iki raf' });
  });

  it('refuses anything else, for every kind', () => {
    const wrong: unknown[] = [null, 'evet', {}, { count: 1.5 }, { count: -1 }, { count: 100 }, { choice: 'OTHER' }, { yes: 'true' }, { text: '' }, { text: 'x'.repeat(301) }];
    for (const kind of QUESTION_KINDS) for (const value of wrong) expect(parseAnswer({ kind, options: ['A', 'B'] }, value)).toBeNull();
    // An answer of another kind's shape is not taken either.
    expect(parseAnswer({ kind: 'COUNT', options: [] }, { yes: true })).toBeNull();
    expect(parseAnswer({ kind: 'YES_NO', options: [] }, { count: 1 })).toBeNull();
  });
});
