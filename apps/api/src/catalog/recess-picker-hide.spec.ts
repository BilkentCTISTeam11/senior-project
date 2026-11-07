import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../config/app-config.service';
import { validateEnv, type Env } from '../config/env.schema';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from './products.service';

/**
 * CV2-04g §9.1 (S1): while RECESS_ENABLED is off a product whose strict current VALIDATED asset has recess shape CIRCLE (a recessed ceiling spot) is hidden from the
 * list/search/card queries and from `editorBatch` (new placement is the DEFAULT); an id already in a saved design (`placement=saved`) still resolves with the
 * inert triple. With the flag on nothing is hidden. A non-current asset never counts.
 */
type Row = Record<string, unknown>;
const ENV = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/x',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};
const config = (enabled: boolean) =>
  new AppConfigService(
    new ConfigService<Env, true>(validateEnv({ ...ENV, RECESS_ENABLED: enabled })),
  );

const asset = (id: string, extra: Row = {}): Row => ({
  id,
  productId: 'spot',
  version: 1,
  tier: 'TIER3_VENDOR_SCAN',
  status: 'VALIDATED',
  isCurrent: true,
  glbUrl: 'https://cdn/a.glb',
  mobileGlbUrl: null,
  heightMap: null,
  boundsWidth: 0.1,
  boundsDepth: 0.1,
  boundsHeight: 0.068,
  recessDepth: 0.065,
  recessShape: 'CIRCLE',
  usdzUrl: null,
  thumbnailUrl: null,
  triangleCount: 10,
  ...extra,
});
const product = (id: string, assets: Row[], extra: Row = {}): Row => ({
  id,
  kind: 'OBJECT',
  vendorId: 'v',
  slug: id,
  name: id,
  description: '',
  price: new Prisma.Decimal(10),
  currency: 'TRY',
  width: 0.1,
  depth: 0.1,
  height: 0.068,
  anchorType: 'CEILING',
  fixtureType: 'SPOT',
  status: 'ACTIVE',
  deletedAt: null,
  takenDownAt: null,
  isBundle: false,
  averageScore: 0,
  reviewCount: 0,
  materials: [],
  colours: [],
  styleTags: [],
  externalUrl: null,
  categoryId: 'c',
  vendor: {
    id: 'v',
    slug: 'v',
    companyName: 'V',
    status: 'APPROVED',
    averageRating: 0,
    locations: [],
  },
  category: {
    id: 'c',
    slug: 'spot',
    name: 'Spot',
    parent: null,
    placementRule: {
      allowedAnchors: ['CEILING'],
      carriesItems: false,
      acceptsRecessed: false,
      defaultRecessDepth: null,
    },
  },
  images: [],
  variants: [],
  _count: { bundleMembers: 0 },
  bundleMembers: [],
  assets,
  ...extra,
});

function service(enabled: boolean, rows: Row[]) {
  const prisma = {
    product: { findMany: vi.fn(async () => rows) },
    productFamilyMember: { findMany: vi.fn().mockResolvedValue([]) },
    $queryRaw: vi.fn().mockResolvedValue([]),
  };
  return {
    prisma,
    products: new ProductsService(prisma as unknown as PrismaService, config(enabled)),
  };
}
const sqlText = (call: unknown[]): string =>
  String(
    (call[0] as { text?: string; strings?: string[] }).text ??
      (call[0] as { strings?: string[] }).strings?.join('?'),
  );

const SHAPED = product('spot', [asset('cur')]);
const RECT = product('rect', [asset('rect-cur', { recessShape: 'RECTANGLE', recessDepth: 0.02 })]);
const PLAIN = product('plain', [asset('plain-cur', { recessShape: null, recessDepth: null })]);
/** A newer non-current VALIDATED row carries the shape; the current one has none. */
const NON_CURRENT_SHAPE = product('old', [
  asset('cur', { recessShape: null, recessDepth: null }),
  asset('old', { isCurrent: false, version: 2 }),
]);
const BUNDLE = product('bundle', [], {
  isBundle: true,
  bundleMembers: [
    {
      offsetX: 0,
      offsetY: 0,
      offsetZ: 0,
      rotationDelta: 0,
      sortOrder: 0,
      memberProduct: product('spot', [asset('cur')]),
    },
  ],
});

describe('picker-hide while RECESS_ENABLED is off (S1 API)', () => {
  it('list/search: the SQL excludes products whose current VALIDATED asset has a recess shape, only while the flag is off', async () => {
    const off = service(false, []);
    await off.products.list({ q: 'spot' } as never);
    const offSql = off.prisma.$queryRaw.mock.calls.map(sqlText);
    expect(offSql.length).toBeGreaterThan(0);
    for (const text of offSql) {
      expect(text).toContain("recess_shape = 'CIRCLE'");
      expect(text).toContain('ra.is_current');
      expect(text).toContain("ra.status = 'VALIDATED'");
    }
    const on = service(true, []);
    await on.products.list({ q: 'spot' } as never);
    for (const text of on.prisma.$queryRaw.mock.calls.map(sqlText))
      expect(text).not.toContain('recess_shape');
  });

  it('card hydration filters by the current VALIDATED shape while off, not when on', async () => {
    const off = service(false, []);
    await off.products.cardsByIds(['spot']);
    const where = (off.prisma.product.findMany.mock.calls[0] as unknown as [{ where: Row }])[0]
      .where;
    expect(where.NOT).toEqual({
      assets: { some: { isCurrent: true, status: 'VALIDATED', recessShape: 'CIRCLE' } },
    });
    const on = service(true, []);
    await on.products.cardsByIds(['spot']);
    expect(
      (on.prisma.product.findMany.mock.calls[0] as unknown as [{ where: Row }])[0].where.NOT,
    ).toBeUndefined();
  });

  it('editorBatch: new placement is the default and hides the CIRCLE product while off; RECTANGLE stays; saved resolves it inert', async () => {
    const { products } = service(false, [SHAPED, PLAIN, RECT]);
    expect((await products.editorBatch(['spot', 'plain', 'rect'])).map((p) => p.id)).toEqual([
      'plain',
      'rect',
    ]);
    expect(
      (await products.editorBatch(['spot', 'plain', 'rect'], { placement: 'new' })).map(
        (p) => p.id,
      ),
    ).toEqual(['plain', 'rect']);
    const saved = await products.editorBatch(['spot', 'plain', 'rect'], { placement: 'saved' });
    expect(saved.map((p) => p.id)).toEqual(['spot', 'plain', 'rect']);
    const spot = saved[0]!;
    expect(spot.available).toBe(true);
    expect([spot.resolvedRecessDepth, spot.recessEligible, spot.recessPlacementReason]).toEqual([
      0,
      false,
      null,
    ]);
  });

  it('flag on: the default batch returns the CIRCLE product with its depth', async () => {
    const { products } = service(true, [SHAPED, PLAIN]);
    const fresh = await products.editorBatch(['spot', 'plain']);
    expect(fresh.map((p) => p.id)).toEqual(['spot', 'plain']);
    expect(fresh[0]).toMatchObject({ resolvedRecessDepth: 0.065, recessEligible: true });
  });

  it('a non-current CIRCLE asset never hides a product', async () => {
    const { products } = service(false, [NON_CURRENT_SHAPE]);
    expect((await products.editorBatch(['old'])).map((p) => p.id)).toEqual(['old']);
  });

  it('a bundle with a CIRCLE member is not offered by default while off, but resolves as a saved id', async () => {
    const { products } = service(false, [BUNDLE, PLAIN]);
    expect((await products.editorBatch(['bundle', 'plain'])).map((p) => p.id)).toEqual(['plain']);
    expect(
      (await products.editorBatch(['bundle', 'plain'], { placement: 'saved' })).map((p) => p.id),
    ).toEqual(['bundle', 'plain']);
  });
});
