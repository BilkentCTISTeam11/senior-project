import { describe, expect, it, vi } from 'vitest';
import type { HomeModule } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { HomeService } from './home.service';
import type { ProductsService } from './products.service';

type Row = {
  id: string;
  vendor: { slug: string };
  catalogSourceProduct: { source: string } | null;
  catalogSourceModel: { sourceProduct: { source: string } } | null;
};
const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  vendor: { slug: 'ev-mobilya' },
  catalogSourceProduct: null,
  catalogSourceModel: null,
  ...over,
});

const PRODUCTS = [
  row('sofa'),
  row('own-model', { catalogSourceProduct: { source: 'renoda-sam3d' } }),
  row('abo', { vendor: { slug: 'renoda-acik-katalog' }, catalogSourceProduct: { source: 'abo' } }),
  row('abo-elsewhere', { catalogSourceProduct: { source: 'abo' } }),
  row('abo-sibling', { catalogSourceModel: { sourceProduct: { source: 'abo' } } }),
];
const VENDORS = [
  {
    id: 'v1',
    slug: 'ev-mobilya',
    companyName: 'Ev Mobilya',
    logoUrl: null,
    locations: [{ city: 'Ankara' }],
  },
  {
    id: 'v2',
    slug: 'renoda-acik-katalog',
    companyName: 'Renoda Açık Katalog',
    logoUrl: null,
    locations: [],
  },
];

function service(campaignProducts: string[] = []) {
  const prisma = {
    product: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        PRODUCTS.filter((p) => where.id.in.includes(p.id)),
      ),
    },
    vendorProfile: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        VENDORS.filter((v) => where.id.in.includes(v.id)),
      ),
    },
    campaign: {
      findMany: vi
        .fn()
        .mockResolvedValue([{ products: campaignProducts.map((productId) => ({ productId })) }]),
    },
  };
  const products = { cardsByIds: vi.fn(async (ids: string[]) => ids.map((id) => ({ id }))) };
  return new HomeService(
    prisma as unknown as PrismaService,
    products as unknown as ProductsService,
  );
}
const module = (type: HomeModule['type'], config: HomeModule['config']) =>
  ({
    id: 'm',
    type,
    title: 'T',
    subtitle: null,
    status: 'ACTIVE',
    startsAt: null,
    endsAt: null,
    config,
  }) as HomeModule;

/** GENEL-16: a display product (docs/legal/abo-display-only.md) is shown in the catalogue, never promoted by the team or a vendor. */
describe('HomeService: display products are never promoted', () => {
  it("editor's pick leaves out every kind of display product and keeps the order of the rest", async () => {
    const [m] = await service().resolve([
      module('EDITORS_PICK', {
        productIds: ['abo', 'own-model', 'abo-sibling', 'sofa', 'abo-elsewhere'],
      }),
    ]);
    expect(m!.content).toEqual({
      kind: 'products',
      products: [{ id: 'own-model' }, { id: 'sofa' }],
    });
  });

  it("the products of running Editor's Pick campaigns go through the same rule", async () => {
    const [m] = await service(['abo-elsewhere', 'sofa']).resolve([
      module('EDITORS_PICK', { productIds: [] }),
    ]);
    expect(m!.content).toEqual({ kind: 'products', products: [{ id: 'sofa' }] });
  });

  it('featured vendors leave out the open catalogue', async () => {
    const [m] = await service().resolve([module('FEATURED_VENDORS', { vendorIds: ['v2', 'v1'] })]);
    expect(m!.content).toEqual({
      kind: 'vendors',
      vendors: [
        { id: 'v1', slug: 'ev-mobilya', companyName: 'Ev Mobilya', logoUrl: null, city: 'Ankara' },
      ],
    });
  });
});
