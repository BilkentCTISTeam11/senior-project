import { describe, expect, it } from 'vitest';
import { finalAnswer, gradeGrounding, linkedTryPrices, productLinks } from './grounding';
const chair = { id: 'chair', slug: 'sandalye', price: 1250.5, currency: 'TRY' };
const table = { id: 'table', slug: 'masa', price: 2000, currency: 'TRY' };
describe('chat conversation grounding grader', () => {
  it.each(['1.250,50 TL', '1250,50 TL', '1250.50 TRY', '1 250,50 ₺'])('extracts a linked %s price', (amount) => {
    expect(linkedTryPrices(`[Sandalye](/p/sandalye), ${amount}.`)).toEqual([{ slug: chair.slug, price: chair.price }]);
    expect(gradeGrounding(`[Sandalye](/p/sandalye), ${amount}.`, [chair], [chair])).toEqual([]);
  });
  it('keeps multiple product prices separate and supports price before a lone link', () => {
    expect(linkedTryPrices('[Sandalye](/p/sandalye) 1.250,50 TL; [Masa](/p/masa) 2.000 TL.')).toEqual([{ slug: chair.slug, price: 1250.5 }, { slug: table.slug, price: 2000 }]);
    expect(linkedTryPrices('1.250,50 TL: [Sandalye](/p/sandalye)')).toEqual([{ slug: chair.slug, price: 1250.5 }]);
  });
  it('does not assign the preceding product price to an unpriced second link on the same line', () => {
    const text = '[Sandalye](/p/sandalye) 1.250,50 TL ve [Masa](/p/masa)';
    expect(linkedTryPrices(text)).toEqual([{ slug: chair.slug, price: chair.price }]);
    expect(gradeGrounding(text, [chair, table])).toEqual([]);
  });
  it('rejects unknown links and cards even when they exist in a different conversation', () => {
    expect(gradeGrounding('[Masa](/p/masa) 2000 TL', [chair], [table])).toEqual(['UNKNOWN_PRODUCT_LINK:masa', 'UNKNOWN_PRODUCT_CARD:table']);
  });
  it('detects changed text prices, card prices and a forged slug for a known id', () => {
    expect(gradeGrounding('[Sandalye](/p/sandalye) 99 TL', [chair], [{ ...chair, price: 99 }])).toEqual(['WRONG_PRODUCT_PRICE:sandalye', 'WRONG_CARD_PRICE:chair']);
    expect(gradeGrounding('', [chair], [{ ...chair, slug: 'forged' }])).toEqual(['UNKNOWN_PRODUCT_CARD:chair']);
  });
  it('decodes escaped slugs and ignores unrelated numeric quantities', () => {
    expect(productLinks('[Ürün](/p/%C3%BCr%C3%BCn)')).toEqual([{ slug: 'ürün', index: 7 }]);
    expect(linkedTryPrices('[Sandalye](/p/sandalye), genişlik 50 cm.')).toEqual([]);
  });
  it('drops provisional text on the same reset event used by the web client', () => {
    expect(finalAnswer([{ event: 'delta', data: { text: 'unsafe' } }, { event: 'notice', data: { code: 'reset_text' } }, { event: 'delta', data: { text: 'safe' } }])).toBe('safe');
  });
});
