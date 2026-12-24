import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { publicProductInput } from './public-where';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from './products.service';
import { isSoldOut, setOffer, setOffers, setPiecePrices, singlePrice } from './set-offer';
import { VendorProductsController } from './vendor-products.controller';

const D = (n: number | string) => new Prisma.Decimal(n);
type Row = Parameters<typeof singlePrice>[0];
const row = (id: string, price: number | string, over: Partial<Row> = {}): Row => ({
  id, price: D(price), currency: 'TRY', vendor: { slug: 'store', catalogImportVendor: null },
  catalogSourceProduct: null, catalogSourceModel: null, stock: null, variants: [], configTemplate: null, paramSpec: null, ...over,
});
const variant = (priceDelta: number, available = true, stock: number | null = null) => ({ priceDelta: D(priceDelta), available, stock });
const one = (price: number | string, currency = 'TRY') => ({ price: D(price), currency });

describe('OC-43 singlePrice', () => {
  const amount = (over: Partial<Row>, price = 800) => singlePrice(row('p', price, over))?.price.toNumber() ?? null;

  it('is the lowest price the product is offered at', () => {
    expect(amount({})).toBe(800);
    expect(amount({ variants: [variant(200), variant(-50), variant(-300, false), variant(-400, true, 0)] })).toBe(750);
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

describe('OC-43 isSoldOut', () => {
  const soldOut = (stock: number | null, ...variants: ReturnType<typeof variant>[]) => isSoldOut({ stock, variants });

  it('reads the product stock without variants, and the variants when there are any', () => {
    expect([soldOut(0), soldOut(1), soldOut(null)]).toEqual([true, false, false]);
    expect(soldOut(5, variant(0, false))).toBe(true);
    expect(soldOut(5, variant(0, true, 0), variant(0, false, 3))).toBe(true);
    expect(soldOut(0, variant(0, false), variant(0, true, 2))).toBe(false);
    expect(soldOut(0, variant(0))).toBe(false);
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
    expect((await setOffers(client, [])).size + (await setPiecePrices(client, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('claims nothing for a set with a sold-out piece, and tells the vendor which state each piece is in', async () => {
    const pieces = [row('a', 50), row('gone', 25, { stock: 0 }), row('off', 25, { variants: [variant(0, false)] }), row('estimate', 25, { stock: 0, paramSpec: { productId: 'x' } })];
    expect((await setOffers(db([set('s1', 10, ['a', 'gone']), set('s2', 10, ['a', 'off']), set('s3', 10, ['a'])], pieces).client, ['s1', 's2', 's3'])).size).toBe(1);
    expect(Object.fromEntries(await setPiecePrices(db(pieces).client, ['a', 'gone', 'off', 'estimate', 'hidden'])))
      .toEqual({ a: 50, gone: 'SOLD_OUT', off: 'SOLD_OUT', estimate: null, hidden: null });
  });
});

/** The other unit stubs answer the new reads with nothing, so this is the test that fails when a path stops carrying the figures. */
describe('OC-43 wiring', () => {
  const offer = { partsTotal: 113640, saving: 9150, savingPercent: 8 };
  const amounts = [19490, 17490, 33090, 8090, 19490, 15990];
  const full = (id: string, price: number, over: object = {}) => ({
    ...row(id, price), kind: 'OBJECT', slug: id, name: id, description: '', status: 'ACTIVE', deletedAt: null, takenDownAt: null, isBundle: false, width: 1, depth: 1, height: 1,
    anchorType: 'FLOOR', fixtureType: 'NONE', averageScore: 0, reviewCount: 0, materials: [], colours: [], styleTags: [], externalUrl: null, surface: null, opening: null, curtain: null,
    lightSpec: null, images: [], assets: [], updatedAt: new Date(0), vendorId: 'v',
    vendor: { id: 'v', slug: 'store', companyName: 'Store', status: 'APPROVED', averageRating: 0, contactPrefs: {}, locations: [], catalogImportVendor: null },
    category: { id: 'c', slug: 'koltuk', name: 'Koltuk', parent: null, placementRule: null },
    _count: { bundleMembers: 0, variants: 0, inquiries: 0, images: 0 }, bundleMembers: [], ...over,
  });
  const pieces = amounts.map((price, i) => full(`m${i}`, price));
  const members = pieces.map((memberProduct) => ({ memberProductId: memberProduct.id, memberProduct, offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 }));
  const latte = full('latte', 104490, { isBundle: true, bundleMembers: members, _count: { bundleMembers: 6, variants: 0, inquiries: 0, images: 0 } });
  const all = [latte, ...pieces];
  const prisma = {
    product: {
      findMany: vi.fn(async ({ where }: { where: { id?: { in: string[] }; isBundle?: boolean } }) =>
        all.filter((p) => (!where.id || where.id.in.includes(p.id)) && (where.isBundle === undefined || p.isBundle === where.isBundle))),
      findFirst: vi.fn(async () => latte),
      count: vi.fn(async () => all.length),
      groupBy: vi.fn(async () => []),
      update: vi.fn(async () => latte),
    },
    productFamilyMember: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null), groupBy: vi.fn(async () => []) },
    $queryRaw: vi.fn(async (sql: { text?: string }) => (sql.text?.includes('product_slug_redirects') ? [{ id: 'latte', slug: 'latte', name: 'latte' }] : [])),
  } as unknown as PrismaService;
  const config = { get: () => false } as unknown as AppConfigService;

  it('reaches the card, the product page and the editor batch', async () => {
    const products = new ProductsService(prisma, config);
    const [card] = await products.cardsByIds(['latte']);
    const detail = await products.detailBySlug('latte');
    const [batch] = await products.editorBatch(['latte']);
    expect([card!.setOffer, detail.setOffer, (batch as { setOffer?: unknown }).setOffer]).toEqual([offer, offer, offer]);
  });

  it('reaches the vendor list and the vendor detail', async () => {
    const controller = new VendorProductsController(prisma, { assertOwned: (p: unknown) => p } as never, {} as never, { forVendor: async () => ({}) } as never, config);
    const list = await controller.list('v', {});
    expect(list.items.map((p) => p.setPiecePrice)).toEqual([null, ...amounts]);
    const detail = await controller.detail('v', 'latte', { id: 'u' } as never, {} as never);
    expect(detail.setPiecePrices).toEqual(Object.fromEntries(amounts.map((price, i) => [`m${i}`, price])));
  });
});
