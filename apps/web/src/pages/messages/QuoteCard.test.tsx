// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { flush, mount } from '../../buildings/testkit';
import type { QuoteSnapshot } from '../../messaging/messaging.api';
import { QuoteCard } from './ThreadPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const quote: QuoteSnapshot = {
  kind: 'projectQuote',
  v: 1,
  designName: 'Proje teklif talebi',
  capturedAt: '2026-12-14T00:00:00.000Z',
  currency: 'TRY',
  professional: true,
  itemCount: 3,
  total: 5200,
  rooms: [
    {
      name: 'Salon',
      items: [
        {
          productId: 'a',
          kind: 'product',
          name: 'Kanepe',
          variantName: 'Gri',
          quantity: 2,
          unit: 'PIECE',
          unitPrice: 2000,
          total: 4000,
        },
      ],
    },
    {
      name: 'Mutfak',
      items: [
        {
          productId: 'b',
          kind: 'surface',
          name: 'Seramik',
          variantName: null,
          quantity: 12,
          unit: 'M2',
          unitPrice: 100,
          total: 1200,
        },
      ],
    },
  ],
  note: 'Ocakta teslim',
};

it('quote card: rooms, items with variant and quantity, the note and the professional label for the seller', async () => {
  const { element, done } = await mount(
    [{ path: '/', Component: () => <QuoteCard quote={quote} mine={false} /> }],
    '/',
  );
  await flush();
  const card = element.querySelector('[data-testid="quote-card"]')!;
  expect(card.textContent).toContain('Quote request');
  expect(card.textContent).toContain('Professional request');
  expect(card.textContent).toContain('Salon');
  expect(card.textContent).toContain('Kanepe · Gri');
  expect(card.textContent).toContain('2 pcs');
  expect(card.textContent).toContain('12 m²');
  expect(card.textContent).toContain('Ocakta teslim');
  done();
});

it("quote card: the sender's own copy carries no professional label", async () => {
  const { element, done } = await mount(
    [{ path: '/', Component: () => <QuoteCard quote={quote} mine /> }],
    '/',
  );
  await flush();
  expect(element.querySelector('[data-testid="professional-badge"]')).toBeNull();
  done();
});
