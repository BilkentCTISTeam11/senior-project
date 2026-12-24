// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { mount } from '../buildings/testkit';
import { PresentationBody } from './PresentationCard';
import type { PresentationItem } from './projects.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const item = (patch: Partial<PresentationItem>): PresentationItem => ({
  key: 'k', kind: 'product', name: 'Koltuk', variantName: null, vendorName: 'Satıcı', imageUrl: null, quantity: 1, unit: 'PIECE', unitPrice: 20000, total: 20000,
  status: null, statusAt: null, comments: [], ...patch,
});
const show = async (items: PresentationItem[], unpricedCount?: number, lng: 'tr' | 'en' = 'tr') => {
  const presentation = { note: null, currency: 'TRY', total: 32500, renders: [], plans: [], rooms: [{ name: 'Salon', total: 32500, items, quoteOnly: [] }], ...(unpricedCount ? { unpricedCount } : {}) };
  return (await mount([{ path: '/', element: <PresentationBody presentation={presentation} /> }], '/', lng)).element;
};

describe('off-platform products in a presentation (PRO-V1-8)', () => {
  it('are labelled, keep name and price, and one without a price never reads as zero', async () => {
    const host = await show([
      item({}),
      item({ key: 'a', name: 'Mermer sehpa', vendorName: '', unitPrice: 12500, total: 12500, external: true }),
      item({ key: 'b', name: '', vendorName: '', quantity: 2, unitPrice: 0, total: 0, external: true, priceMissing: true }),
    ], 2);
    const [sofa, table, nameless] = [...host.querySelectorAll('[data-testid="presentation-item"]')].map((li) => li.textContent!);
    expect(sofa).toContain('Satıcı');
    expect(table).toContain('Platform dışı ürün · 1');
    expect(table).toContain('12.500');
    expect(nameless).toContain('Fiyat tasarımcıdan sorulacak');
    expect(nameless).not.toMatch(/₺\s?0|0\s?₺/);
    expect(host.textContent).toContain('2 ürün toplama dahil değil');
  });
  it('says nothing about missing prices when there are none', async () => {
    const host = await show([item({})]);
    expect(host.textContent).not.toContain('dahil değil');
  });
  it('has an English text too', async () => {
    expect((await show([item({ external: true, priceMissing: true, unitPrice: 0, total: 0 })], 1, 'en')).textContent).toContain('1 item is not included in the total');
  });
});
