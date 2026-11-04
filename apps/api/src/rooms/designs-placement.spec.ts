import {
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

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
const scene: SceneDocument = {
  ...emptyScene('room'),
  items: [
    {
      id: 'item',
      productId: 'tv',
      variantId: null,
      assetVersion: 1,
      position: { x: 2.5, y: 1, z: 0.05 },
      rotationY: 0,
      anchor: 'WALL',
      wallIndex: 0,
      origin: 'MANUAL',
    },
  ],
};
const setup = (allowedAnchors: string[], carriesItems = false, isBundle = false) => {
  let stored = {
    id: 'd',
    roomId: 'room',
    userId: 'u',
    name: 'TV',
    version: 1,
    scene,
    itemCount: 1,
    thumbnailUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    design: {
      findFirst: vi.fn(async () => stored),
      updateMany: vi.fn(async ({ where, data }: { where: { version: number }; data: { scene: SceneDocument } }) => {
        if (where.version !== stored.version) return { count: 0 };
        stored = { ...stored, scene: data.scene, version: stored.version + 1 };
        return { count: 1 };
      }),
      findUniqueOrThrow: vi.fn(async () => stored),
    },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: room })) },
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async () =>
        ['tv', 'other'].map((id) => ({
          id,
          kind: 'OBJECT',
          isBundle,
          width: 1.2,
          depth: 0.1,
          height: 0.7,
          anchorType: 'FLOOR',
          category: { slug: 'televizyon', placementRule: { allowedAnchors, carriesItems } },
          assets: [],
          name: 'TV',
          price: 100,
          currency: 'TRY',
          vendor: { id: 'v', slug: 'v', companyName: 'V' },
          variants: [],
        })),
      ),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return new DesignsService(
    prisma as unknown as PrismaService,
    { assertUser: vi.fn() } as unknown as EntitlementsService,
    { get: () => false } as unknown as AppConfigService, // recess gate off
    new EmptyModularCatalogProvider(),
  );
};

describe('design placement rule/baseline wiring (CV2-07a)', () => {
  it.each([[true, false, true], [false, false, false], [true, true, false]])(
    'passes resolved support to ProductDims (flag=%s bundle=%s)', async (flag, bundle, expected) => {
      const { dims } = await setup(['FLOOR', 'WALL'], flag, bundle).catalogFor(scene);
      expect(dims.get('tv')?.carriesItems).toBe(expected);
      expect(dims.get('tv')?.allowedAnchors).toEqual(['FLOOR', 'WALL']);
    },
  );

  it('uses category anchors on check and save (a floor TV may mount on a wall)', async () => {
    const service = setup(['FLOOR', 'WALL']);
    expect((await service.check('u', 'd', scene)).validation.ok).toBe(true);
    expect((await service.save('u', 'd', { scene, baseVersion: 1 })).validation.issues).toEqual([]);
  });

  it('uses the stored baseline for get, check and save after narrowing', async () => {
    const service = setup(['FLOOR']);
    for (const result of [
      await service.get('u', 'd'),
      await service.check('u', 'd', scene),
      await service.save('u', 'd', { scene, baseVersion: 1 }),
    ]) {
      expect(result.validation.ok).toBe(true);
      expect(result.validation.issues).toEqual([
        expect.objectContaining({ code: 'ANCHOR_NO_LONGER_ALLOWED', severity: 'WARNING' }),
      ]);
    }
  });

  it.each([{ id: 'new' }, { productId: 'other' }, { anchor: 'CEILING' }])(
    'blocks changes to the stored tuple: %j',
    async (change) => {
      const service = setup(['FLOOR']);
      const changed = { ...scene, items: [{ ...scene.items[0]!, ...change }] };
      const checked = await service.check('u', 'd', changed);
      expect(checked.validation.issues).toContainEqual(
        expect.objectContaining({ code: 'ANCHOR_SURFACE', severity: 'BLOCK' }),
      );
      await expect(service.save('u', 'd', { scene: changed, baseVersion: 1 })).rejects.toThrow();
    },
  );
});

describe('design cost vendors carry the inquiry flag (CV2-05g F15)', () => {
  it.each([
    [{ inquiry: false }, false],
    [null, true],
    [{ inquiry: true }, true],
  ])('get() marks a vendor with contactPrefs %j as acceptsInquiries=%s', async (contactPrefs, expected) => {
    const service = setup(['FLOOR']);
    const internals = service as unknown as { prisma: { vendorProfile: { findMany: ReturnType<typeof vi.fn> } } };
    internals.prisma.vendorProfile.findMany.mockResolvedValue([{ id: 'v', contactPrefs }]);
    const result = await service.get('u', 'd');
    expect(result.cost.vendors.length).toBeGreaterThan(0);
    for (const vendor of result.cost.vendors) expect(vendor).toMatchObject({ vendorId: 'v', acceptsInquiries: expected });
  });
});
