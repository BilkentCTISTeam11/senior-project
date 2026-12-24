import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { publicProductInput } from './public-where';
import { setOffer, setOffers, singlePrice, singlePrices } from './set-offer';

const D = (n: number | string) => new Prisma.Decimal(n);
type Row = Parameters<typeof singlePrice>[0];
const row = (id: string, price: number | string, over: Partial<Row> = {}): Row => ({
  id, price: D(price), currency: 'TRY', vendor: { slug: 'store', catalogImportVendor: null },
  catalogSourceProduct: null, catalogSourceModel: null, variants: [], configTemplate: null, paramSpec: null, ...over,
});
const variant = (priceDelta: number, available = true) => ({ priceDelta: D(priceDelta), available });
const one = (price: number | string, currency = 'TRY') => ({ price: D(price), currency });

describe('OC-43 singlePrice', () => {
  const amount = (over: Partial<Row>, price = 800) => singlePrice(row('p', price, over))?.price.toNumber() ?? null;

  it('is the lowest price the product is offered at', () => {
    expect(amount({})).toBe(800);
    expect(amount({ variants: [variant(200), variant(-50), variant(-300, false)] })).toBe(750);
    expect(amount({ variants: [variant(200)] })).toBe(800); // "Standart" is offered next to the variants
  });

  it('is null when no fixed price can be claimed', () => {
    expect(amount({ configTemplate: { productId: 'p' } })).toBeNull();
    expect(amount({ paramSpec: { productId: 'p' } })).toBeNull();
    expect(amount({ vendor: { slug: 'store', catalogImportVendor: { id: 'binding' } } })).toBeNull();
    expect(amount({ vendor: { slug: 'renoda-acik-katalog', catalogImportVendor: null } })).toBeNull();
    expect(amount({}, 0)).toBeNull();
    expect(amount({ variants: [variant(-800)] })).toBeNull();
  });
});

describe('OC-43 setOffer', () => {
  it('adds up every piece, repeats included, and rounds the percent down', () => {
    expect(setOffer(one(104490), [one(110440), ...Array.from({ length: 4 }, () => one(800))])).toEqual({ partsTotal: 113640, saving: 9150, savingPercent: 8 });
  });

  it('keeps the TL saving but claims no percent below 1%', () => {
    expect(setOffer(one(9901), [one(10000)])).toEqual({ partsTotal: 10000, saving: 99, savingPercent: null });
    expect(setOffer(one(9900), [one(10000)])).toEqual({ partsTotal: 10000, saving: 100, savingPercent: 1 });
  });

  it('counts kuruş exactly', () => {
    expect(setOffer(one('0.20'), [one('0.10'), one('0.20')])).toEqual({ partsTotal: 0.3, saving: 0.1, savingPercent: 33 });
  });

  it('claims nothing without a saving, a price or a common currency', () => {
    expect(setOffer(one(100), [one(100)])).toBeNull();
    expect(setOffer(one(101), [one(100)])).toBeNull();
    expect(setOffer(one(100), [])).toBeNull();
    expect(setOffer(null, [one(500)])).toBeNull();
    expect(setOffer(one(100), [one(500), null])).toBeNull();
    expect(setOffer(one(100), [one(500), one(500, 'EUR')])).toBeNull();
  });
});

describe('OC-43 setOffers', () => {
  const db = (...answers: unknown[][]) => {
    const findMany = vi.fn();
    for (const rows of answers) findMany.mockResolvedValueOnce(rows);
    return { findMany, client: { product: { findMany } } as unknown as Parameters<typeof setOffers>[0] };
  };
  const set = (id: string, price: number, members: string[], over: Partial<Row> = {}) => ({ ...row(id, price, over), bundleMembers: members.map((memberProductId) => ({ memberProductId })) });

  it('reads any number of sets with two queries, both through the public rule', async () => {
    const { findMany, client } = db([set('s1', 90, ['a', 'b', 'b']), set('s2', 10, ['a', 'hidden']), set('s3', 10, ['a'], { variants: [variant(0)] })], [row('a', 50), row('b', 25)]);
    expect([...(await setOffers(client, ['s1', 's2', 's3', 's1']))]).toEqual([['s1', { partsTotal: 100, saving: 10, savingPercent: 10 }]]);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0]![0].where).toEqual({ id: { in: ['s1', 's2', 's3'] }, isBundle: true, ...publicProductInput() });
    expect(findMany.mock.calls[1]![0].where).toEqual({ id: { in: ['a', 'b', 'hidden'] }, ...publicProductInput() });
  });

  it('asks nothing when there is nothing to ask', async () => {
    const { findMany, client } = db();
    expect((await setOffers(client, [])).size + (await singlePrices(client, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
