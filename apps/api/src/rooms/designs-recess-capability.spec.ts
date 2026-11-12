import {
  emptyScene,
  rectangularRoomPolygon,
  requiredSceneCapabilities,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { recessedCeilingItemIds } from '@keyif/scene-engine';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

/**
 * CV2-04g §4.1 (S1): the `recess-ceiling-v1` scene capability. A scene with an eligible CIRCLE ceiling spot needs it (stored or
 * submitted); an undeclaring client gets 409 SCENE_CAPABILITY_REQUIRED; with RECESS_ENABLED off no item is a recessed guest, so
 * nothing is required; a client that declares it passes. Sharing keeps working (no new refusal).
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const spotItem = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId: 'rec100',
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.7 - 0.068 + 0.065, z: 2 },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
  ...extra,
});
const withSpot: SceneDocument = { ...emptyScene('room'), items: [spotItem('s1', 2)] };
const without: SceneDocument = {
  ...emptyScene('room'),
  items: [{ ...spotItem('s1', 2), productId: 'plain', position: { x: 2, y: 2.62, z: 2 } }],
};

const spotRow = {
  id: 'rec100',
  kind: 'OBJECT',
  isBundle: false,
  width: 0.1,
  depth: 0.1,
  height: 0.068,
  anchorType: 'CEILING',
  fixtureType: 'SPOT',
  categoryId: 'cat-spot',
  category: {
    slug: 'spot',
    placementRule: {
      allowedAnchors: ['CEILING'],
      carriesItems: false,
      acceptsRecessed: false,
      defaultRecessDepth: null,
    },
  },
  assets: [
    {
      id: 'a',
      version: 1,
      isCurrent: true,
      status: 'VALIDATED',
      glbUrl: 'x.glb',
      heightMap: null,
      boundsWidth: 0.1,
      boundsDepth: 0.1,
      boundsHeight: 0.068,
      recessDepth: 0.065,
      recessShape: 'CIRCLE',
    },
  ],
  name: 'Gömme',
  price: 250,
  currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', platform: null },
  status: 'ACTIVE',
  deletedAt: null,
  takenDownAt: null,
  variants: [],
  configTemplate: null,
};
const plainRow = {
  ...spotRow,
  id: 'plain',
  assets: [{ ...spotRow.assets[0]!, recessDepth: null, recessShape: null }],
  categoryId: 'cat-plain',
};

const setup = (stored: SceneDocument, recessOn: boolean) => {
  const design = {
    id: 'd',
    roomId: 'room',
    userId: 'u',
    name: 'D',
    version: 1,
    scene: stored,
    itemCount: stored.items.length,
    thumbnailUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    productConfigTemplateRev: { findMany: vi.fn(async () => []) },
    configLine: { findMany: vi.fn(async () => []) },
    design: {
      findFirst: vi.fn(async () => design),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({ version: 1 })),
      findUniqueOrThrow: vi.fn(async () => design),
    },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: room, updatedAt: new Date(0) })) },
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        [spotRow, plainRow].filter((row) => where.id.in.includes(row.id)),
      ),
      updateMany: vi.fn(),
    },
    interactionEvent: { createMany: vi.fn() },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const config = {
    get: (key: string) => (key === 'RECESS_ENABLED' ? recessOn : false),
  } as unknown as AppConfigService;
  const service = new DesignsService(
    prisma as unknown as PrismaService,
    { assertUser: vi.fn() } as unknown as EntitlementsService,
    config,
    new EmptyModularCatalogProvider(),
    {} as never,
  );
  return { service, prisma };
};
const codeOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'OK',
    (e: { getStatus?: () => number; getResponse?: () => { code: string; details?: unknown } }) =>
      `${e.getStatus?.()} ${e.getResponse?.().code}`,
  );
const refusal = async (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: { getResponse: () => { code: string; details?: { missing?: string[] } } }) =>
      e.getResponse(),
  );

describe('recess-ceiling-v1 (CV2-04g §4.1)', () => {
  it('catalogFor marks the eligible CIRCLE ceiling guest only while RECESS_ENABLED is on', async () => {
    const on = await setup(withSpot, true).service.catalogFor(withSpot);
    expect([...recessedCeilingItemIds(withSpot, on.dims)]).toEqual(['s1']);
    expect(requiredSceneCapabilities(withSpot, recessedCeilingItemIds(withSpot, on.dims))).toEqual([
      'recess-ceiling-v1',
    ]);
    const off = await setup(withSpot, false).service.catalogFor(withSpot);
    expect([...recessedCeilingItemIds(withSpot, off.dims)]).toEqual([]);
    expect(requiredSceneCapabilities(withSpot, recessedCeilingItemIds(withSpot, off.dims))).toEqual(
      [],
    );
  });

  it.each([
    ['stored only', withSpot, without],
    ['submitted only', without, withSpot],
    ['both', withSpot, withSpot],
  ])(
    '409 SCENE_CAPABILITY_REQUIRED for a client that does not declare the key (%s), save and check, nothing written',
    async (_label, stored, submitted) => {
      const { service, prisma } = setup(stored, true);
      const saved = await refusal(
        service.save(
          'u',
          'd',
          { scene: submitted, baseVersion: 1 },
          new Set(['custom-furniture-v1']),
        ),
      );
      expect(saved).toMatchObject({
        code: 'SCENE_CAPABILITY_REQUIRED',
        details: { missing: ['recess-ceiling-v1'] },
      });
      expect(prisma.design.updateMany).not.toHaveBeenCalled();
      expect(await codeOf(service.check('u', 'd', submitted))).toBe(
        '409 SCENE_CAPABILITY_REQUIRED',
      );
    },
  );

  it('a client that declares the key passes the capability guard', async () => {
    const { service } = setup(withSpot, true);
    expect(await codeOf(service.check('u', 'd', withSpot, new Set(['recess-ceiling-v1'])))).toBe(
      'OK',
    );
  });

  it('a scene without a recessed guest needs nothing, and with the flag off nothing is required (rollback)', async () => {
    expect(await codeOf(setup(without, true).service.check('u', 'd', without))).toBe('OK');
    expect(await codeOf(setup(withSpot, false).service.check('u', 'd', withSpot))).toBe('OK');
  });
});
