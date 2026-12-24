import { expect, it } from 'vitest';
import { setOfferPreview } from './setOfferPreview';

const prices: Record<string, number | null> = { module: 110440, cushion: 800, draft: null, cents: 0.1 };
const preview = (over: Partial<Parameters<typeof setOfferPreview>[0]> = {}) =>
  setOfferPreview({ price: '104490', hasVariants: false, memberIds: ['module', 'cushion', 'cushion', 'cushion', 'cushion'], piecePrice: (id) => prices[id], published: true, ...over });

it('counts every copy and follows the price on the screen', () => {
  expect(preview()).toEqual({ kind: 'offer', amount: 9150 });
  expect(preview({ price: '100000' })).toEqual({ kind: 'offer', amount: 13640 });
  expect(preview({ published: false })).toEqual({ kind: 'offerDraft', amount: 9150 });
  expect(preview({ price: '0.2', memberIds: ['cents', 'cents', 'cents'] })).toEqual({ kind: 'offer', amount: 0.1 });
});

it('says why no saving will be shown', () => {
  expect(preview({ memberIds: ['module', 'draft'], published: false })).toEqual({ kind: 'noOfferPieces' });
  expect(preview({ price: '113640' })).toEqual({ kind: 'noOfferPrice', amount: 113640 });
  expect(preview({ hasVariants: true })).toEqual({ kind: 'noOfferVariants' });
});

it('says nothing while the price, the pieces or their prices are missing', () => {
  for (const over of [{ price: '' }, { price: 'x' }, { price: '0' }, { memberIds: [] }, { memberIds: ['module', 'unknown'] }]) expect(preview(over)).toBeNull();
});
