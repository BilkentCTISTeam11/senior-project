import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { describe, expect, it } from 'vitest';
import { askedSinceResult, LAYOUT_SCOPE_QUESTION, QUESTION_LIMIT_NOTICE, withinQuestionLimit } from './question-limit';
import { clarificationOf } from './recovery-turn';
import { SEMANTIC_CLARIFY, SEMANTIC_CLARIFY_EN } from './semantic-chat';
import { untrustedData } from './tool-data';

const user = (text: string): MessageParam => ({ role: 'user', content: [{ type: 'text', text }] });
const says = (text: string): MessageParam => ({ role: 'assistant', content: [{ type: 'text', text }] });
const tool = (content: unknown, is_error = false): MessageParam[] => [
  { role: 'assistant', content: [{ type: 'text', text: 'Bakıyorum, olur mu?' }, { type: 'tool_use', id: 't', name: 'x', input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: untrustedData(content), is_error }] },
];
const talk = (...answers: (string | MessageParam[])[]) => [...answers.flatMap((a) => [user('...'), ...(typeof a === 'string' ? [says(a)] : a)]), user('son')];

describe('askedSinceResult', () => {
  it('counts the questions of the answers, not the scratch text of a tool round', () => {
    expect(askedSinceResult([user('Salonumu tasarla')])).toBe(0);
    expect(askedSinceResult(talk('Kaç m²?', 'Renk? Bütçe?'))).toBe(3);
    expect(askedSinceResult(talk('Kaç m²?', [...tool({ items: [] }), says('Hangi renk?')]))).toBe(2);
  });
  it('starts again after a product link, a card or an answer without a question', () => {
    expect(askedSinceResult(talk('Kaç m²?', '[Kanepe](/p/kanepe) uygun. Beğendin mi?', 'Renk?'))).toBe(1);
    expect(askedSinceResult(talk('Kaç m²?', [...tool({ kind: 'placement', pending: true }), says('Hazırladım. Uygun mu?')]))).toBe(0);
    expect(askedSinceResult(talk('Kaç m²?', 'Bej duvara keten perde yakışır.', 'Renk?'))).toBe(1);
    expect(askedSinceResult(talk('Kaç m²?', [...tool({ error: 'ITEM_AMBIGUOUS', kind: 'placement' }, true), says('Hangisi?')]))).toBe(2);
  });
  it('does not start again after its own notice, a stopped answer or a turn without an answer', () => {
    expect(askedSinceResult(talk('A? B? C?', `Tamam.\n\n${QUESTION_LIMIT_NOTICE}`))).toBe(3);
    expect(askedSinceResult(talk('A? B?', 'Yanıt kesildi.', []))).toBe(2);
  });
  it('counts a fixed bilingual question once', () => {
    const named = clarificationOf(['ITEM_AMBIGUOUS'])!;
    expect(askedSinceResult(talk(`${named.tr}\n\n${named.en}`, `${SEMANTIC_CLARIFY}\n\n${SEMANTIC_CLARIFY_EN}`))).toBe(2);
  });
});

describe('withinQuestionLimit', () => {
  it('leaves an answer inside the limit alone', () => {
    for (const text of ['Kaç m²?', 'Tamam.', 'A? B? C?']) expect(withinQuestionLimit(text, 0, false)).toBe(text);
    const named = clarificationOf(['ITEM_AMBIGUOUS'])!;
    expect(withinQuestionLimit(`${named.tr}\n\n${named.en}`, 2, false)).toBe(`${named.tr}\n\n${named.en}`);
  });
  it('shows three of six questions, and only what is left of the three', () => {
    const six = '1) Oda kaç m²? 2) Renk? 3) Bütçe? 4) Kaç kişi? 5) Tarz? 6) Hayvan var mı?';
    expect(withinQuestionLimit(six, 0, false)).toBe('1) Oda kaç m²? 2) Renk? 3) Bütçe?');
    expect(withinQuestionLimit(`Birkaç sorum var:\n- Renk?\n- Bütçe?\n- Tarz?\n\nSonra başlarım.`, 2, false)).toBe('Birkaç sorum var:\n- Renk?\n\nSonra başlarım.');
  });
  it('drops every question after the third and tells the user how to go on, without a question', () => {
    expect(withinQuestionLimit('Güney güzel ışık alır. Hangi odayı düşünüyorsunuz?', 3, false)).toBe(`Güney güzel ışık alır.\n\n${QUESTION_LIMIT_NOTICE}`);
    expect(withinQuestionLimit('Bütçeniz nedir?😊', 3, false)).toBe(QUESTION_LIMIT_NOTICE);
    expect(withinQuestionLimit('Bütçeniz nedir? :)', 3, false)).toBe(QUESTION_LIMIT_NOTICE);
    expect(withinQuestionLimit('Hangisi (1. gri, 2. bej)?', 3, false)).toBe(QUESTION_LIMIT_NOTICE);
    expect(withinQuestionLimit('Perde ister misiniz?', 7, false)).toBe(QUESTION_LIMIT_NOTICE);
    expect(QUESTION_LIMIT_NOTICE).not.toContain('?');
  });
  it('lets an answer with a result end with a question', () => {
    expect(withinQuestionLimit('[Kanepe](/p/kanepe) uygun. Beğendin mi?', 3, true)).toBe('[Kanepe](/p/kanepe) uygun. Beğendin mi?');
    expect(withinQuestionLimit('Bak: /p/kanepe A? B? C? D?', 3, true)).toBe('Bak: /p/kanepe A? B? C?');
  });
});

describe('the closing question of an answer (chat.prompt.ts asks for one) is not a clarifying question', () => {
  const OFFERS = ['Keten perde yakışır. Başka bir önerim ister misin?', 'Halı koltukların ön ayaklarına girmeli. Yardımcı olayım mı?', 'Aydınlatmada 2700 K seç. Devam edelim mi?'];
  const LONG = 'Güney cephede öğleden sonra sert bir ışık olur, bu yüzden astarlı keten perde iyi çalışır. Tül de gündüz mahremiyet sağlar. Hangi pencereyi düşünüyorsun?';

  it('does not count an offer after an answer, nor a question after real advice', () => {
    expect(askedSinceResult(talk(...OFFERS))).toBe(0);
    expect(askedSinceResult(talk('Kaç m²?', LONG, LONG))).toBe(0);
    expect(askedSinceResult(talk('Kaç m²?', 'Renk?', OFFERS[0]!))).toBe(2);
  });
  it('still counts a question with a short preface, and an offer with nothing before it', () => {
    expect(askedSinceResult(talk('Anladım, 20 metrekare. Bütçeniz nedir?', 'Harika! Hangi rengi seversiniz?', 'Perde ister misiniz?'))).toBe(3);
    expect(askedSinceResult(talk('Yardımcı olayım. Kaç m²? Başka bir şey ister misin?'))).toBe(2);
  });
  it('is not cut at the limit either', () => {
    for (const answer of [...OFFERS, LONG]) expect(withinQuestionLimit(answer, 3, false)).toBe(answer);
  });
  it('the fixed questions of the server always reach the user: without the answer it cannot act', () => {
    const named = clarificationOf(['ITEM_AMBIGUOUS'])!;
    for (const text of [`${named.tr}\n\n${named.en}`, `${SEMANTIC_CLARIFY}\n\n${SEMANTIC_CLARIFY_EN}`, `${LAYOUT_SCOPE_QUESTION.tr}\n\n${LAYOUT_SCOPE_QUESTION.en}`]) expect(withinQuestionLimit(text, 3, false)).toBe(text);
  });
});
