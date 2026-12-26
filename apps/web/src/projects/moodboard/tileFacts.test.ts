import { describe, expect, it } from 'vitest';
import type { EditorProduct } from '../../editor/editor.api';
import type { ExternalProduct } from '../externalProducts.api';
import { inOrder, type Tile } from './moodboard.api';
import { type BoardFacts, factsOf } from './tileFacts';

const none: Tile = {
  id: 't1', kind: 'PRODUCT', clientVisible: true, text: null, productId: 'p1', productName: 'Eski ad', variantId: null, variantName: null,
  externalProduct: null, colorHex: null, photo: null,
};
const sofa = {
  id: 'p1', slug: 'koltuk', name: 'Keten koltuk', price: 12_000, currency: 'TRY', available: true, displayOnly: false, thumbnailUrl: 'https://cdn.example/k.webp',
  vendor: { id: 'v1', slug: 'v', companyName: 'Örnek Mobilya' },
  variants: [{ id: 'oak', name: 'Meşe', type: 'FINISH', value: 'oak', priceDelta: 500, available: true }, { id: 'old', name: 'Ceviz', type: 'FINISH', value: 'x', priceDelta: 0, available: false }],
} as unknown as EditorProduct;
const facts = (over: Partial<BoardFacts> = {}, product: EditorProduct | null = sofa): BoardFacts => ({
  status: 'ready', products: new Map(product ? [[product.id, product]] : []), asked: new Set(['p1']), external: new Map(), retry: () => undefined, externalFailed: false, retryExternal: () => undefined, ...over,
});

describe('what a card of the moodboard says (PRO-V1-24, 10.2)', () => {
  it('shows the current name, picture, vendor and price of an offered product', () => {
    expect(factsOf(none, facts())).toMatchObject({ name: 'Keten koltuk', image: 'https://cdn.example/k.webp', slug: 'koltuk', vendor: 'Örnek Mobilya', variant: null, price: '₺12.000', notice: null });
  });

  it('adds the difference of the variant, and the unit of a material', () => {
    expect(factsOf({ ...none, variantId: 'oak', variantName: 'Mese eski' }, facts())).toMatchObject({ variant: 'Meşe', price: '₺12.500', notice: null });
    const paint = { ...sofa, kind: 'SURFACE', surface: { priceUnit: 'LITRE' } } as unknown as EditorProduct;
    expect(factsOf(none, facts({}, paint)).price).toBe('₺12.000/L');
  });

  it('marks an estimate and a display product as the product cards do', () => {
    expect(factsOf(none, facts({}, { ...sofa, priceIndicative: true })).mark).toBe('indicative');
    expect(factsOf(none, facts({}, { ...sofa, priceIndicative: true, displayOnly: true })).mark).toBe('displayOnly');
  });

  it.each([
    ['loading', facts({ status: 'loading' }, null), null],
    ['an answer that did not ask for this product', facts({ asked: new Set() }, null), null],
    ['failed, with an earlier answer still there', facts({ status: 'failed' }), null],
    ['gone from the catalogue', facts({}, null), 'removed'],
  ] as const)('shows the stored name and no price: %s', (_case, known, notice) => {
    expect(factsOf(none, known)).toEqual({ name: 'Eski ad', image: null, slug: null, vendor: null, variant: null, price: null, mark: null, notice });
  });

  it('shows no price and no link for a product that is not offered', () => {
    expect(factsOf(none, facts({}, { ...sofa, available: false }))).toMatchObject({ name: 'Keten koltuk', price: null, slug: null, notice: 'notOffered' });
  });

  it('knows a product whose row is gone without asking', () => {
    expect(factsOf({ ...none, productId: null }, facts({ status: 'loading' }, null))).toMatchObject({ name: 'Eski ad', price: null, notice: 'removed' });
  });

  it.each([['old'], ['unknown'], [null]])('keeps the name of a variant that is gone or not available, without a price (%s)', (variantId) => {
    expect(factsOf({ ...none, variantId, variantName: 'Ceviz' }, facts())).toMatchObject({ variant: 'Ceviz', price: null, mark: null, notice: 'variantGone' });
  });

  it('takes the price of an off-platform product from the list of the project, or none', () => {
    const tile: Tile = { ...none, kind: 'EXTERNAL', productId: null, productName: null, externalProduct: { id: 'e1', name: 'Kilim', photoUrl: null } };
    expect(factsOf(tile, facts())).toMatchObject({ name: 'Kilim', price: null, notice: null });
    expect(factsOf(tile, facts({ external: new Map([['e1', { price: 900 } as ExternalProduct]]) })).price).toBe('₺900');
  });

  it('puts a tile that the wanted order does not know behind the others', () => {
    const tiles = ['a', 'new', 'b'].map((id) => ({ ...none, id }));
    expect(inOrder(tiles, ['b', 'gone', 'a']).map((i) => i.id)).toEqual(['b', 'a', 'new']);
  });
});
