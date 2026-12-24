import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { ConfigService } from '@nestjs/config';
import { productDimsOf, recessFieldsOf, validateScene, type ProductDims, type ProductDimsSource } from '@keyif/scene-engine';
import { describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../config/app-config.service';
import { validateEnv, type Env } from '../config/env.schema';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { HomesService } from '../homes/homes.service';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from '../rooms/designs.service';
import { PLACEMENT_CATEGORY_SELECT } from './placement';
import { ProductsService } from './products.service';
import { EmptyModularCatalogProvider } from '../rooms/modular-catalog.provider';

/**
 * CV2-09a1 gate and parity matrix through the real services: every select/where the services send is
 * applied to the fixture rows, so the fixture answers like the database would.
 */
type Row = Record<string, unknown>;
const ENV_BASE = {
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
    new ConfigService<Env, true>(validateEnv({ ...ENV_BASE, RECESS_ENABLED: enabled })),
  );

const asset = (id: string, version: number, extra: Row = {}): Row => ({
  id,
  productId: 'sink',
  version,
  tier: 'TIER3_VENDOR_SCAN',
  status: 'VALIDATED',
  isCurrent: false,
  glbUrl: `https://cdn/${id}.glb`,
  mobileGlbUrl: null,
  heightMap: null,
  boundsWidth: 0.6,
  boundsDepth: 0.5,
  boundsHeight: 0.3,
  recessDepth: null,
  recessShape: 'RECTANGLE',
  usdzUrl: null,
  thumbnailUrl: null,
  triangleCount: 10,
  ...extra,
});
/** isCurrent && VALIDATED with a raw-free RECTANGLE asset (inherits the rule default). */
const CURRENT = asset('current', 1, { isCurrent: true });
/** A newer VALIDATED but NOT current version carrying a positive depth that must never be used. */
const NEWEST = asset('newest', 2, { recessDepth: 0.25 });

function product(id: string, extra: Row = {}): Row {
  return {
    id,
    kind: 'OBJECT',
    vendorId: 'v',
    slug: id,
    name: id,
    description: '',
    price: new Prisma.Decimal(10),
    currency: 'TRY',
    width: 0.6,
    depth: 0.5,
    height: 0.3,
    anchorType: 'SURFACE',
    fixtureType: 'NONE',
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
    vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', averageRating: 0, locations: [] },
    category: {
      id: 'c',
      slug: 'evye',
      name: 'Evye',
      parent: null,
      placementRule: { allowedAnchors: ['SURFACE'], carriesItems: false, acceptsRecessed: false, defaultRecessDepth: null },
    },
    images: [],
    variants: [],
    _count: { bundleMembers: 0 },
    bundleMembers: [],
    ...extra,
  };
}
const rule = (defaultRecessDepth: number | null, acceptsRecessed = false) => ({
  allowedAnchors: ['SURFACE'],
  carriesItems: false,
  acceptsRecessed,
  defaultRecessDepth,
});

/** Applies a Prisma-style `assets: { where, orderBy, take }` include spec to the stored rows. */
function applyAssets(all: Row[], spec: { where?: Row; orderBy?: { version?: 'desc' }; take?: number } | undefined): Row[] {
  let rows = all.filter((a) => Object.entries(spec?.where ?? {}).every(([k, v]) => a[k] === v));
  if (spec?.orderBy?.version === 'desc') rows = [...rows].sort((a, b) => (b.version as number) - (a.version as number));
  return spec?.take === undefined ? rows : rows.slice(0, spec.take);
}
const hydrate = (row: Row, all: Row[]): Row => ({ ...row, assets: applyAssets(all, (row.__spec as never) ?? undefined) });

function world(opts: { enabled: boolean; assets?: Row[]; defaultDepth?: number | null; acceptsRecessed?: boolean; extra?: Row }) {
  const all = opts.assets ?? [CURRENT];
  const base = product('sink', {
    category: {
      id: 'c', slug: 'evye', name: 'Evye', parent: null,
      placementRule: rule(opts.defaultDepth ?? null, opts.acceptsRecessed ?? false),
    },
    ...opts.extra,
  });
  const withAssets = (args: { include?: { assets?: never } }) => hydrate({ ...base, __spec: args.include?.assets }, all);
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async (args: { where: Row; include: { assets?: never; bundleMembers?: { include: { memberProduct: { include: { assets?: never } } } } } }) => {
        if ((args.where as { vendorId?: string }).vendorId) return []; // "other from vendor"
        if (!args.include) return []; // OC-43: the set offer lookup, a `select` read
        const root = withAssets(args);
        if (args.include.bundleMembers && Array.isArray(base.bundleMembers) && base.bundleMembers.length > 0)
          root.bundleMembers = (base.bundleMembers as Row[]).map((m) => ({
            ...m,
            memberProduct: hydrate({ ...(m.memberProduct as Row), __spec: args.include.bundleMembers!.include.memberProduct.include.assets }, all),
          }));
        delete root.__spec;
        return [root];
      }),
      findFirst: vi.fn(async (args: { include: { assets?: never } }) => {
        const root = withAssets(args);
        delete root.__spec;
        return root;
      }),
      update: vi.fn().mockResolvedValue({}),
    },
    interactionEvent: { create: vi.fn().mockResolvedValue({}) },
    productFamilyMember: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) }, $queryRaw: vi.fn(async (sql: { text?: string }) => (sql.text?.includes('product_slug_redirects') ? [{ id: 'resolved', slug: 'resolved', name: 'resolved' }] : [])) /* CV2-17 resolver */,
  };
  const cfg = config(opts.enabled);
  const db = prisma as unknown as PrismaService;
  return {
    prisma,
    products: new ProductsService(db, cfg),
    designs: new DesignsService(db, {} as EntitlementsService, cfg, new EmptyModularCatalogProvider(), {} as HomesService),
  };
}

const sceneOf = (productId: string): SceneDocument => ({
  ...emptyScene('r'),
  items: [{ id: 'i', productId, variantId: null, assetVersion: 1, position: { x: 1, y: 1, z: 1 }, rotationY: 0, anchor: 'SURFACE', parentItemId: 'host', origin: 'MANUAL' }],
});
type Triple = [number, boolean, string | null];
const tripleOf = (v: { resolvedRecessDepth: number; recessEligible: boolean; recessPlacementReason: string | null }): Triple => [
  v.resolvedRecessDepth,
  v.recessEligible,
  v.recessPlacementReason,
];

async function triples(w: ReturnType<typeof world>): Promise<{ designs: Triple; detail: Triple; batch: Triple }> {
  const { recess } = await w.designs.catalogFor(sceneOf('sink'));
  const detail = await w.products.detailBySlug('sink');
  const [batch] = await w.products.editorBatch(['sink']);
  return { designs: tripleOf(recess.get('sink')!), detail: tripleOf(detail), batch: tripleOf(batch!) };
}

describe('RECESS_ENABLED env key', () => {
  it('defaults to false and parses the same boolean spellings as the other flags', () => {
    expect(validateEnv({ ...ENV_BASE }).RECESS_ENABLED).toBe(false);
    for (const on of [true, 'true', '1']) expect(validateEnv({ ...ENV_BASE, RECESS_ENABLED: on }).RECESS_ENABLED).toBe(true);
    for (const off of [false, 'false', '0']) expect(validateEnv({ ...ENV_BASE, RECESS_ENABLED: off }).RECESS_ENABLED).toBe(false);
    expect(() => validateEnv({ ...ENV_BASE, RECESS_ENABLED: 'yes' })).toThrow();
    expect(config(true).get('RECESS_ENABLED')).toBe(true);
    expect(config(false).get('RECESS_ENABLED')).toBe(false);
  });
});

describe('gate off: populated metadata resolves to the inert triple on every path', () => {
  // Populated positive metadata: a current RECTANGLE asset with depth 0.2, plus a positive rule default.
  const populated = [asset('current', 1, { isCurrent: true, recessDepth: 0.2 }), NEWEST];

  it('catalogFor, detail, editorBatch (bundle members included) return 0 / false / null', async () => {
    const w = world({ enabled: false, assets: populated, defaultDepth: 0.2, acceptsRecessed: true });
    const t = await triples(w);
    expect(t).toEqual({ designs: [0, false, null], detail: [0, false, null], batch: [0, false, null] });

    const member = product('sink');
    const bundle = world({
      enabled: false,
      assets: populated,
      defaultDepth: 0.2,
      acceptsRecessed: true,
      extra: { isBundle: true, bundleMembers: [{ offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, memberProduct: member }] },
    });
    const [root] = await bundle.products.editorBatch(['sink']);
    expect(tripleOf(root!)).toEqual([0, false, null]);
    expect(tripleOf((root as unknown as { bundleMembers: { product: Parameters<typeof tripleOf>[0] }[] }).bundleMembers[0]!.product)).toEqual([0, false, null]);
  });

  it('still returns acceptsRecessed and the raw asset fields, which are inert', async () => {
    const w = world({ enabled: false, assets: populated, defaultDepth: 0.2, acceptsRecessed: true });
    const [batch] = await w.products.editorBatch(['sink']);
    expect(batch).toMatchObject({
      acceptsRecessed: true,
      asset: { id: 'current', recessDepth: 0.2, recessShape: 'RECTANGLE' },
      currentValidatedAsset: { id: 'current', recessDepth: 0.2, recessShape: 'RECTANGLE' },
    });
    const { recess } = await w.designs.catalogFor(sceneOf('sink'));
    expect(recess.get('sink')).toMatchObject({ acceptsRecessed: true, recessShape: 'RECTANGLE', recessAssetId: 'current', recessAssetVersion: 1 });
  });

  it('gate off: validateScene is identical to a product without any recess metadata (09a2 wiring is dormant)', async () => {
    const room: RoomDocument = {
      schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
      ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    };
    const scene: SceneDocument = {
      ...emptyScene('r'),
      items: [
        { id: 'host', productId: 'host', variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
        { id: 'guest', productId: 'sink', variantId: null, assetVersion: 1, position: { x: 3, y: 1, z: 3 }, rotationY: 0, anchor: 'SURFACE', parentItemId: 'host', origin: 'MANUAL' },
      ],
    };
    const run = async (enabled: boolean, assets: Row[], defaultDepth: number | null, acceptsRecessed: boolean) => {
      const w = world({ enabled, assets, defaultDepth, acceptsRecessed });
      const { dims } = await w.designs.catalogFor(scene);
      dims.set('host', { productId: 'host', width: 2, depth: 2, height: 1, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], carriesItems: true, categorySlug: 'mutfak-dolabi', acceptsRecessed: true });
      return { dims, validation: validateScene(room, scene, dims) };
    };
    const plain = await run(false, [CURRENT], null, false);
    const off = await run(false, populated, 0.2, true);
    // Existing geometry/capability dims are untouched; the recess triple is the inert zero triple.
    const ordinary = (d: ProductDims | undefined) => ({
      ...d,
      acceptsRecessed: undefined,
      recessShape: undefined,
      recessAssetId: undefined,
      recessAssetVersion: undefined,
    });
    expect(ordinary(off.dims.get('sink'))).toEqual(ordinary(plain.dims.get('sink')));
    expect(off.dims.get('sink')).toMatchObject({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null });
    expect(JSON.stringify(off.validation)).toBe(JSON.stringify(plain.validation));
    // Gate on: the same populated catalogue now reaches the validator (09a2): the sink stands at the
    // ordinary top (y=1) instead of the derived base 0.8, so it is blocked with `base-height`.
    const on = await run(true, populated, 0.2, true);
    expect(on.dims.get('sink')).toMatchObject({ resolvedRecessDepth: 0.2, recessEligible: true, recessPlacementReason: null });
    expect(on.validation.issues).toContainEqual(
      expect.objectContaining({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', details: { reason: 'base-height' } }),
    );
  });
});

describe('cards are never gated', () => {
  const populated = [asset('current', 1, { isCurrent: true, recessDepth: 0.2 }), NEWEST];
  it.each([true, false])('carry acceptsRecessed only and never a resolved depth (gate %s)', async (enabled) => {
    const w = world({ enabled, assets: populated, defaultDepth: 0.2, acceptsRecessed: true });
    const [card] = await w.products.cardsByIds(['sink']);
    expect(card).toMatchObject({ acceptsRecessed: true, has3d: true });
    for (const key of ['resolvedRecessDepth', 'recessEligible', 'recessPlacementReason', 'currentValidatedAsset', 'asset'])
      expect(card).not.toHaveProperty(key);
  });
});

describe('gate on: the resolver results appear through the real services', () => {
  it('current raw depth wins; raw 0 stays ordinary; the rule default needs an authored RECTANGLE', async () => {
    const raw = await triples(world({ enabled: true, assets: [asset('current', 1, { isCurrent: true, recessDepth: 0.2 })], defaultDepth: 0.1 }));
    expect(raw).toEqual({ designs: [0.2, true, null], detail: [0.2, true, null], batch: [0.2, true, null] });
    const zero = await triples(world({ enabled: true, assets: [asset('current', 1, { isCurrent: true, recessDepth: 0 })], defaultDepth: 0.1 }));
    expect(zero).toEqual({ designs: [0, false, null], detail: [0, false, null], batch: [0, false, null] });
    const fallback = await triples(world({ enabled: true, assets: [CURRENT], defaultDepth: 0.2 }));
    expect(fallback).toEqual({ designs: [0.2, true, null], detail: [0.2, true, null], batch: [0.2, true, null] });
    const round = await triples(world({ enabled: true, assets: [asset('current', 1, { isCurrent: true, recessShape: null })], defaultDepth: 0.2 }));
    expect(round).toEqual({ designs: [0, false, null], detail: [0, false, null], batch: [0, false, null] });
  });

  it('reports an unusable request instead of a depth', async () => {
    const tooDeep = await triples(world({ enabled: true, assets: [asset('current', 1, { isCurrent: true, recessDepth: 0.3 })] }));
    expect(tooDeep.batch).toEqual([0, false, 'recess-depth']);
    const noShape = await triples(world({ enabled: true, assets: [asset('current', 1, { isCurrent: true, recessDepth: 0.2, recessShape: null })] }));
    expect(noShape).toEqual({ designs: [0, false, 'recess-shape'], detail: [0, false, 'recess-shape'], batch: [0, false, 'recess-shape'] });
  });

  it('resolves bundle members individually and disables the container', async () => {
    const member = product('member', { category: { id: 'c', slug: 'evye', name: 'Evye', parent: null, placementRule: rule(0.2, true) } });
    const w = world({
      enabled: true,
      assets: [CURRENT],
      defaultDepth: 0.2,
      acceptsRecessed: true,
      extra: { isBundle: true, bundleMembers: [{ offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, memberProduct: { ...member, assets: undefined } }] },
    });
    const [root] = (await w.products.editorBatch(['sink'])) as unknown as {
      acceptsRecessed: boolean; currentValidatedAsset: unknown; bundleMembers: { product: Parameters<typeof tripleOf>[0] & { acceptsRecessed: boolean; currentValidatedAsset: { id: string } | null } }[];
    }[];
    expect(root).toMatchObject({ acceptsRecessed: false, resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null });
    expect(root!.bundleMembers[0]!.product).toMatchObject({ acceptsRecessed: true, resolvedRecessDepth: 0.2, recessEligible: true, recessPlacementReason: null });
    expect(root!.bundleMembers[0]!.product.currentValidatedAsset?.id).toBe('current');
  });
});

describe('parity matrix: (current | newest-validated-only | none) x (rule default null | positive)', () => {
  const states = {
    current: [CURRENT, NEWEST],
    'newest-validated-only': [NEWEST],
    none: [],
  } as const;
  const expectedFor = (state: keyof typeof states, positive: boolean): Triple => {
    if (state === 'current') return positive ? [0.2, true, null] : [0, false, null];
    // No current asset: a non-current row is never a depth source. A positive default is a request that needs no asset.
    return positive ? [0, false, 'recess-depth'] : [0, false, null];
  };
  const cases = (Object.keys(states) as (keyof typeof states)[]).flatMap((state) =>
    [false, true].map((positive) => [state, positive] as const),
  );

  it.each(cases)('%s x positive default=%s gives the same triple on catalogFor, detail, editorBatch and the web dimsOf', async (state, positive) => {
    const w = world({ enabled: true, assets: [...states[state]], defaultDepth: positive ? 0.2 : null });
    const t = await triples(w);
    const expected = expectedFor(state, positive);
    expect(t).toEqual({ designs: expected, detail: expected, batch: expected });
    expect(t.designs).toEqual(t.detail);
    expect(t.detail).toEqual(t.batch);
    // Web column: the editor's `dimsOf` is `productDimsOf` over the editorBatch product; the server's dims
    // come from the same mapper over the catalogFor row. Both must carry the identical dims.
    const [batch] = await w.products.editorBatch(['sink']);
    const web = productDimsOf(batch as unknown as ProductDimsSource);
    const server = (await w.designs.catalogFor(sceneOf('sink'))).dims.get('sink')!;
    expect(tripleOf(recessFieldsOf(web))).toEqual(expected);
    expect(tripleOf(recessFieldsOf(server))).toEqual(expected);
    expect(web).toMatchObject({
      resolvedRecessDepth: server.resolvedRecessDepth,
      recessEligible: server.recessEligible,
      recessPlacementReason: server.recessPlacementReason,
      recessShape: server.recessShape,
      recessAssetId: server.recessAssetId,
      recessAssetVersion: server.recessAssetVersion,
    });
  });

  it.each(cases)('%s x positive default=%s: a saved sink at baseY gets the same validateScene issues from server and web dims', async (state, positive) => {
    const w = world({ enabled: true, assets: [...states[state]], defaultDepth: positive ? 0.2 : null });
    const room: RoomDocument = {
      schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
      ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    };
    const scene: SceneDocument = {
      ...emptyScene('r'),
      items: [
        { id: 'host', productId: 'host', variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
        { id: 'guest', productId: 'sink', variantId: null, assetVersion: 1, position: { x: 3, y: 0.8, z: 3 }, rotationY: 0, anchor: 'SURFACE', parentItemId: 'host', origin: 'MANUAL' },
      ],
    };
    const hostDims: ProductDims = { productId: 'host', width: 2, depth: 2, height: 1, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], carriesItems: true, acceptsRecessed: true };
    const [batch] = await w.products.editorBatch(['sink']);
    const serverDims = (await w.designs.catalogFor(scene)).dims;
    const webDims = new Map([['sink', productDimsOf(batch as unknown as ProductDimsSource)]]);
    for (const dims of [serverDims, webDims]) dims.set('host', hostDims);
    const server = validateScene(room, scene, serverDims, { skipWalkway: true });
    const web = validateScene(room, scene, webDims, { skipWalkway: true });
    expect(JSON.stringify(web)).toBe(JSON.stringify(server));
    const base = server.issues.filter((i) => i.details?.reason === 'base-height').length;
    // Only a current asset with a positive depth stands at baseY legitimately; every other cell is ordinary
    // and the sink at 0.8 is the legacy base-height BLOCK on both sides (or a recess-depth BLOCK when requested).
    const expected = expectedFor(state, positive);
    if (expected[1]) expect(server.issues).toEqual([]);
    else if (expected[2]) expect(server.issues.map((i) => i.details?.reason)).toContain(expected[2]);
    else expect(base).toBe(1);
  });

  it('an invalid positive current asset (raw depth equal to the measured height) is the same failure on every path', async () => {
    for (const positive of [false, true]) {
      const w = world({ enabled: true, assets: [asset('current', 1, { isCurrent: true, recessDepth: 0.3 })], defaultDepth: positive ? 0.2 : null });
      const t = await triples(w);
      expect(t).toEqual({ designs: [0, false, 'recess-depth'], detail: [0, false, 'recess-depth'], batch: [0, false, 'recess-depth'] });
    }
  });

  it('R-03: two current VALIDATED rows resolve to the same (highest version) row on catalogFor, detail and editorBatch', async () => {
    const v3 = asset('current-v3', 3, { isCurrent: true, recessDepth: 0.25 });
    const w = world({ enabled: true, assets: [CURRENT, v3] });
    const t = await triples(w);
    expect(t).toEqual({ designs: [0.25, true, null], detail: [0.25, true, null], batch: [0.25, true, null] });
    const { recess } = await w.designs.catalogFor(sceneOf('sink'));
    const detail = await w.products.detailBySlug('sink');
    const [batch] = await w.products.editorBatch(['sink']);
    expect(recess.get('sink')?.recessAssetId).toBe('current-v3');
    expect((detail.currentValidatedAsset as { id: string }).id).toBe('current-v3');
    expect((batch!.currentValidatedAsset as { id: string }).id).toBe('current-v3');
    for (const call of [0])
      expect((w.prisma.product.findMany.mock.calls[call]![0] as unknown as { include: { assets: { orderBy: unknown } } }).include.assets.orderBy).toEqual({ version: 'desc' });
    // editorBatch loads every validated row ordered newest first and picks the first current one.
    expect((w.prisma.product.findMany.mock.calls[2]![0] as unknown as { include: { assets: { orderBy: unknown } } }).include.assets.orderBy).toEqual({ version: 'desc' });
    expect((w.prisma.product.findFirst.mock.calls[0]![0] as unknown as { include: { assets: { orderBy: unknown } } }).include.assets.orderBy).toEqual({ version: 'desc' });
  });

  it('T-2: editorBatch (which loads every validated row) never reads a non-current row\'s raw metadata; the other paths only load current rows', async () => {
    const reads: string[] = [];
    const spied = (id: string, version: number, extra: Row): Row => {
      const row = asset(id, version, extra);
      for (const key of ['recessDepth', 'recessShape'])
        Object.defineProperty(row, key, { enumerable: true, get: () => { reads.push(`${id}.${key}`); return key === 'recessDepth' ? 0.25 : 'RECTANGLE'; } });
      return row;
    };
    for (const assets of [[spied('stale', 2, {})], [CURRENT, spied('stale', 2, {})]]) {
      const w = world({ enabled: true, assets, defaultDepth: 0.2 });
      await triples(w);
      await w.products.cardsByIds(['sink']);
      for (const call of w.prisma.product.findMany.mock.calls.slice(0, 1))
        expect((call[0] as unknown as { include: { assets: { where: Row } } }).include.assets.where).toEqual({ isCurrent: true, status: 'VALIDATED' });
    }
    expect(reads).toEqual([]);
  });

  it('the legacy asset fallback of editorBatch exposes no raw recess fields of a non-current version', async () => {
    const w = world({ enabled: true, assets: [NEWEST] });
    const [batch] = await w.products.editorBatch(['sink']);
    expect(batch).toMatchObject({ asset: { id: 'newest', recessDepth: null, recessShape: null }, currentValidatedAsset: null });
  });
});

describe('selections feeding pickCurrentValidated and the resolver', () => {
  it('every asset select carries isCurrent/status and the raw recess fields where geometry is read', async () => {
    const w = world({ enabled: true, assets: [CURRENT], defaultDepth: 0.2 });
    await w.designs.catalogFor(sceneOf('sink'));
    const designsSelect = (w.prisma.product.findMany.mock.calls[0]![0] as unknown as { include: { assets: { select: Row; where: Row } } }).include.assets;
    expect(designsSelect.where).toEqual({ isCurrent: true, status: 'VALIDATED' });
    expect(designsSelect.select).toMatchObject({ id: true, version: true, isCurrent: true, status: true, boundsHeight: true, recessDepth: true, recessShape: true });
    await w.products.cardsByIds(['sink']);
    const cardAssets = (w.prisma.product.findMany.mock.calls[1]![0] as unknown as { include: { assets: { select: Row } } }).include.assets;
    expect(cardAssets.select).toMatchObject({ id: true, isCurrent: true, status: true });
    expect(PLACEMENT_CATEGORY_SELECT.placementRule.select).toMatchObject({ acceptsRecessed: true, defaultRecessDepth: true });
  });

  it('never exposes the rule or its fallback depth in a response', async () => {
    const w = world({ enabled: true, assets: [CURRENT], defaultDepth: 0.2, acceptsRecessed: true });
    const detail = await w.products.detailBySlug('sink');
    expect(JSON.stringify(detail)).not.toContain('defaultRecessDepth');
    expect(detail.category).not.toHaveProperty('placementRule');
  });
});
