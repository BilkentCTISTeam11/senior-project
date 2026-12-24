import { expect, it } from 'vitest';
import { priceFormat } from '../catalog/catalog.api';
import { setOfferPreview, type SetPiecePrice } from './setOfferPreview';

const prices: Record<string, SetPiecePrice> = { gone: 'SOLD_OUT', module: 110440, cushion: 800, draft: null, cents: 0.1 };
const preview = (over: Partial<Parameters<typeof setOfferPreview>[0]> = {}) =>
  setOfferPreview({ price: '104490', hasVariants: false, memberIds: ['module', 'cushion', 'cushion', 'cushion', 'cushion'], piecePrice: (id) => prices[id], storeApproved: true, published: true, ...over });

it('counts every copy and follows the price on the screen', () => {
  expect(preview()).toEqual({ kind: 'offer', amount: 9150, partsTotal: 113640 });
  expect(preview({ price: '100000' })).toEqual({ kind: 'offer', amount: 13640, partsTotal: 113640 });
  expect(preview({ published: false })).toEqual({ kind: 'offerDraft', amount: 9150, partsTotal: 113640 });
  expect(preview({ price: '0.2', memberIds: ['cents', 'cents', 'cents'] })).toEqual({ kind: 'offer', amount: 0.1, partsTotal: 0.3 });
  expect(priceFormat('TRY', 0.2, 0.3)(0.1)).toBe('₺0,10');
});

it('says why no saving will be shown', () => {
  expect(preview({ memberIds: ['module', 'draft'], published: false })).toEqual({ kind: 'noOfferPieces' });
  expect(preview({ price: '113640' })).toEqual({ kind: 'noOfferPrice', amount: 113640, partsTotal: 113640 });
  expect(preview({ memberIds: ['module', 'gone'] })).toEqual({ kind: 'noOfferSoldOut' });
  expect(preview({ memberIds: ['gone', 'draft'] })).toEqual({ kind: 'noOfferPieces' });
  // Every piece of a store that is not approved is hidden, so the pieces are not blamed.
  expect(preview({ memberIds: ['draft'], storeApproved: false })).toEqual({ kind: 'noOfferStore' });
  expect(preview({ hasVariants: true })).toEqual({ kind: 'noOfferVariants' });
});

it('says nothing while the price, the pieces or their prices are missing', () => {
  for (const over of [{ price: '' }, { price: 'x' }, { price: '0' }, { memberIds: [] }, { memberIds: ['module', 'unknown'] }]) expect(preview(over)).toBeNull();
});
