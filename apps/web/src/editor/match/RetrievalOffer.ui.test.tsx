// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../../test-i18n';
import { RetrievalOfferList } from './RetrievalOfferList';
import { categoryColour, parseRetrievalOffer } from './retrievalOffer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, rank: number, score: number, image: number | null = 0.9, colour: number | null = 0.5) =>
  ({ productId: id, rank, score, breakdown: { image, dimensions: 0.8, dimensionErr: 0.1, category: 1, colour, colourDE: 20 } });
/** The worker's `decideMatch` output (policy ask), as it would arrive in a proposal. */
const raw = { kind: 'ask', policy: 'ask', none: 'generated', topScore: 0.97, candidates: [row('p1', 1, 0.97), row('p2', 2, 0.9, null, null), row('p3', 3, 0.88), row('p4', 4, 0.8), row('p5', 5, 0.7)] };
const products = Object.fromEntries(['p1', 'p2', 'p3', 'p4', 'p5'].map((id, i) => [id, { name: `Koltuk ${i + 1}`, thumbnailUrl: null }]));

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;

beforeEach(async () => {
  i18n = await testI18n('tr');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (offer: NonNullable<ReturnType<typeof parseRetrievalOffer>>, onChoose = vi.fn(), prods: Record<string, { name: string }> = products) => {
  act(() => root.render(<I18nextProvider i18n={i18n}><RetrievalOfferList offer={offer} products={prods} onChoose={onChoose} /></I18nextProvider>));
  return onChoose;
};

describe('RS-03 retrieval offer (no auto-accept)', () => {
  it('parser: keeps at most 5 valid candidates in rank order, drops malformed and duplicate rows, refuses non-ask offers', () => {
    const o = parseRetrievalOffer({ ...raw, candidates: [raw.candidates[1], raw.candidates[0], { productId: 'bad', rank: 3, score: 2 }, raw.candidates[0]] })!;
    expect(o.candidates.map((c) => c.productId)).toEqual(['p1', 'p2']);
    expect(parseRetrievalOffer({ ...raw, candidates: [...raw.candidates, row('p6', 5, 0.6)] })!.candidates).toHaveLength(5);
    expect(parseRetrievalOffer({ ...raw, candidates: [raw.candidates[0], { ...raw.candidates[1], rank: 1 }] })!.candidates.map((c) => c.productId)).toEqual(['p1']);
    expect(parseRetrievalOffer({ kind: 'accept', productId: 'p1', score: 1 })).toBeNull();
    expect(parseRetrievalOffer({ ...raw, none: undefined })).toBeNull();
    expect(parseRetrievalOffer(null)).toBeNull();
    expect(categoryColour({ image: null, dimensions: 1, category: 1, colour: 0.5 })).toBe(0.75);
    expect(categoryColour({ image: null, dimensions: 1, category: 0.5, colour: null })).toBe(0.5);
  });

  it('shows all 5 with image / size / category-colour; nothing is pre-selected; a pick and "none" are reported', () => {
    const onChoose = render(parseRetrievalOffer(raw)!);
    const rows = host.querySelectorAll('[data-testid="retrieval-candidate"]');
    expect(rows).toHaveLength(5);
    const first = rows[0]!.querySelector('[data-testid="retrieval-breakdown"]')!.textContent!;
    expect(first).toContain('Benzerlik %97');
    expect(first).toContain('Görsel %90');
    expect(first).toContain('Ölçü %80');
    expect(first).toContain('Kategori/renk %75');
    expect(rows[1]!.textContent).toContain('Görsel yok');
    expect(onChoose).not.toHaveBeenCalled();
    act(() => (rows[2]!.querySelector('button') as HTMLButtonElement).click());
    expect(onChoose).toHaveBeenLastCalledWith({ kind: 'product', productId: 'p3' });
    const none = host.querySelector<HTMLButtonElement>('[data-testid="retrieval-none"]')!;
    expect(none.textContent).toBe('Hiçbiri — oluşturulan model kalsın');
    act(() => none.click());
    expect(onChoose).toHaveBeenLastCalledWith({ kind: 'none' });
  });

  it('English copy puts the percent sign after the number', async () => {
    i18n = await testI18n('en');
    render(parseRetrievalOffer(raw)!);
    const first = host.querySelector('[data-testid="retrieval-breakdown"]')!.textContent!;
    expect(first).toContain('Similarity 97%');
    expect(first).toContain('Image 90%');
    expect(first).toContain('Size 80%');
  });

  it('without loaded products only "none" remains, with the empty copy', () => {
    render(parseRetrievalOffer(raw)!, vi.fn(), {});
    expect(host.querySelectorAll('[data-testid="retrieval-candidate"]')).toHaveLength(0);
    expect(host.textContent).toContain('Katalogda benzer ürün bulunamadı');
    expect(host.querySelector('[data-testid="retrieval-none"]')).not.toBeNull();
  });
});
