import { emptyScene, rectangularRoomPolygon, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { HomesService } from '../homes/homes.service';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

const room = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const proposed: SceneDocument = {
  ...emptyScene('r'),
  items: [
    {
      id: 'host',
      productId: 'table',
      variantId: null,
      assetVersion: 1,
      position: { x: 3, y: 0, z: 3 },
      rotationY: 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
    },
    {
      id: 'guest',
      productId: 'lamp',
      variantId: null,
      assetVersion: 1,
      position: { x: 3, y: 1, z: 3 },
      rotationY: 0,
      anchor: 'SURFACE',
      parentItemId: 'host',
      origin: 'MANUAL',
    },
  ],
};
function setup(saved = proposed, enabled = true) {
  let stored = {
    id: 'd',
    roomId: 'r',
    userId: 'u',
    name: 'Surface',
    scene: saved,
    version: 1,
    itemCount: saved.items.length,
    thumbnailUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  let map: unknown = undefined;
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
    $queryRaw: vi.fn(async () => []), // 61-H: the save transaction's room row lock (no row: no recheck)
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async () =>
        ['table', 'lamp', 'other', 'replacement-table'].map((id) => ({
          id,
          kind: 'OBJECT',
          isBundle: false,
          name: id,
          width: id === 'table' || id === 'replacement-table' ? 2 : 0.2,
          depth: id === 'table' || id === 'replacement-table' ? 2 : 0.2,
          height: id === 'table' || id === 'replacement-table' ? 1 : 0.3,
          anchorType: id === 'table' || id === 'replacement-table' ? 'FLOOR' : 'SURFACE',
          category: {
            slug: id,
            placementRule: {
              allowedAnchors:
                id === 'table' || id === 'replacement-table' ? ['FLOOR', 'WALL'] : ['SURFACE'],
              carriesItems: id === 'table' && enabled,
            },
          },
          assets: id === 'table' ? [{ heightMap: map }] : [],
          price: 10,
          currency: 'TRY',
          status: 'ACTIVE', vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED' },
          variants: [],
        })),
      ),
      updateMany: vi.fn(),
    },
    interactionEvent: { createMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const service = new DesignsService(
    prisma as unknown as PrismaService,
    { assertUser: vi.fn(), assertPlacements: vi.fn() } as unknown as EntitlementsService,
    { get: () => false } as unknown as AppConfigService, // recess gate off
    new EmptyModularCatalogProvider(),
    {} as HomesService,
  );
  return {
    service,
    prisma,
    setMap: (value: unknown) => {
      map = value;
    },
  };
}

describe('server saved surface binding boundary with real validator', () => {
  it('ignores a caller-supplied saved binding inside proposed scene JSON', async () => {
    const { service } = setup(emptyScene('r'), false);
    const forged = {
      ...proposed,
      previousSurfaceBindings: [
        [
          'guest',
          {
            productId: 'lamp',
            parentItemId: 'host',
            hostProductId: 'table',
          },
        ],
      ],
    };
    expect((await service.check('u', 'd', forged)).validation.issues).toEqual([
      expect.objectContaining({ code: 'ANCHOR_SURFACE', details: { reason: 'host-disabled' } }),
    ]);
    await expect(service.save('u', 'd', { scene: forged, baseVersion: 1 })).rejects.toThrow();
  });

  it('saves a valid new relationship, bumps version and returns persisted validation', async () => {
    const { service } = setup(emptyScene('r'));
    expect((await service.check('u', 'd', proposed)).validation.ok).toBe(true);
    expect(await service.save('u', 'd', { scene: proposed, baseVersion: 1 })).toMatchObject({
      version: 2,
      scene: proposed,
      validation: { ok: true },
    });
    expect(await service.get('u', 'd')).toMatchObject({
      version: 2,
      scene: proposed,
      validation: { ok: true },
    });
  });
  it('uses stored state for get/check/save, never the proposed new identity', async () => {
    const { service } = setup(proposed, false);
    for (const result of [
      await service.get('u', 'd'),
      await service.check('u', 'd', proposed),
      await service.save('u', 'd', { scene: proposed, baseVersion: 1 }),
    ]) {
      expect(result.validation.ok).toBe(true);
      expect(result.validation.issues).toEqual([
        expect.objectContaining({ code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING' }),
      ]);
    }
    const changedHost = {
      ...proposed,
      items: [{ ...proposed.items[0]!, productId: 'replacement-table' }, proposed.items[1]!],
    };
    expect((await service.check('u', 'd', changedHost)).validation.issues).toEqual([
      expect.objectContaining({ code: 'ANCHOR_SURFACE', details: { reason: 'host-disabled' } }),
    ]);
    await expect(service.save('u', 'd', { scene: changedHost, baseVersion: 2 })).rejects.toThrow();
    for (const patch of [{ id: 'new' }, { productId: 'other' }, { parentItemId: 'missing' }]) {
      const changed = {
        ...proposed,
        items: [proposed.items[0]!, { ...proposed.items[1]!, ...patch }],
      };
      expect((await service.check('u', 'd', changed)).validation.ok).toBe(false);
      await expect(service.save('u', 'd', { scene: changed, baseVersion: 2 })).rejects.toThrow();
    }
  });
  it('reads current asset geometry and never exempts a persisted pair from holes or invalid Y', async () => {
    const { service, setMap } = setup(proposed, false);
    setMap({ n: 1, min: [null], max: [null] });
    expect((await service.get('u', 'd')).validation.ok).toBe(false); // remains readable
    await expect(service.save('u', 'd', { scene: proposed, baseVersion: 1 })).rejects.toThrow();
    setMap(undefined);
    const floating = {
      ...proposed,
      items: [proposed.items[0]!, { ...proposed.items[1]!, position: { x: 3, y: 1.1, z: 3 } }],
    };
    expect((await service.check('u', 'd', floating)).validation.issues).toContainEqual(
      expect.objectContaining({ details: { reason: 'base-height' } }),
    );
  });
});
