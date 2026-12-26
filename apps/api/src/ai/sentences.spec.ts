import { describe, expect, it } from 'vitest';
import { isQuestion, sentencesOf } from './sentences';

const parts = (text: string) => sentencesOf(text).map((s) => s.trim()).filter(Boolean);

describe('sentencesOf', () => {
  it('splits at sentence ends and lines and loses nothing', () => {
    const text = 'Merhaba! Odan 4.5 m mi? **Bütçen ne?** Peki.\n\n- Renk?\n1. Kaç kişi? 2) Tarz?\nBitti';
    expect(sentencesOf(text).join('')).toBe(text);
    expect(parts(text)).toEqual(['Merhaba!', 'Odan 4.5 m mi?', '**Bütçen ne?**', 'Peki.', '- Renk?', '1. Kaç kişi?', '2) Tarz?', 'Bitti']);
  });
  it('does not split a number, a price or a link', () => {
    for (const text of ['Kanepe 12.500,50 TL tutar.', 'Bak: [Kanepe](/p/kanepe?x=1.2)', 'x']) expect(parts(text)).toEqual([text]);
    expect(sentencesOf('')).toEqual([]);
  });
  it('sees the end of a question before an emoji, and does not cut a numbered choice', () => {
    expect(parts('Bütçeniz nedir?😊 Yazın.')).toEqual(['Bütçeniz nedir?😊', 'Yazın.']);
    expect(isQuestion('Bütçeniz nedir?👍🏽')).toBe(true);
    expect(parts('Hangisi (1. gri, 2. bej)? Tamam.')).toEqual(['Hangisi (1. gri, 2. bej)?', 'Tamam.']);
    expect(parts('Hangisi (1. Gri 2. Bej)?')).toEqual(['Hangisi (1. Gri 2. Bej)?']);
    expect(parts('Ev 2. katta mı? Evet.')).toEqual(['Ev 2. katta mı?', 'Evet.']);
    expect(parts('Fiyatı 1000. Rengi gri.')).toEqual(['Fiyatı 1000.', 'Rengi gri.']);
  });
  it('knows a question by its mark at the end only', () => {
    for (const yes of ['Kaç m²?', '**Hangi renk?** ', '(Emin misin?)', 'Ne?!', 'Ne!?']) expect(isQuestion(yes)).toBe(true);
    for (const no of ['Tamam.', '[Aç](/x?a=1)', '1.']) expect(isQuestion(no)).toBe(false);
  });
});
