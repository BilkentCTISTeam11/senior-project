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
import type { HomesService } from '../homes/homes.service';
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
const ROOM_STAMP = new Date('2026-11-04T10:00:00Z');
const setup = (allowedAnchors: string[], carriesItems = false, isBundle = false, roomDocument: RoomDocument = room) => {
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
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: roomDocument, updatedAt: ROOM_STAMP })) },
    // 61-H review 1: the design-save transaction locks the room row; unchanged room by default.
    $queryRaw: vi.fn(async (..._args: unknown[]) => [{ updated_at: ROOM_STAMP, document: roomDocument }]),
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
          fixtureType: id === 'tv' ? 'NONE' : 'SPOT',
          category: { slug: 'televizyon', placementRule: { allowedAnchors, carriesItems } },
          assets: [],
          name: 'TV',
          price: 100,
          currency: 'TRY',
          status: 'ACTIVE', vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED' },
          variants: [],
          // S5: no catalogue provenance (an ordinary vendor product); the display-only check reads these keys.
          catalogSourceProduct: null,
          catalogSourceModel: null,
        })),
      ),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return new DesignsService(
    prisma as unknown as PrismaService,
    { assertUser: vi.fn(), assertPlacements: vi.fn() } as unknown as EntitlementsService,
    { get: () => false } as unknown as AppConfigService, // recess gate off
    new EmptyModularCatalogProvider(),
    {} as HomesService,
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
    internals.prisma.vendorProfile.findMany.mockResolvedValue([{ id: 'v', slug: 'v', contactPrefs }]);
    const result = await service.get('u', 'd');
    expect(result.cost.vendors.length).toBeGreaterThan(0);
    for (const vendor of result.cost.vendors) expect(vendor).toMatchObject({ vendorId: 'v', acceptsInquiries: expected });
  });
});

describe('room height change on save (task 61)', () => {
  // The 0.7 m TV in a room whose ceiling is lower than the TV: it fits nowhere in the room.
  const low: RoomDocument = { ...room, ceilingHeight: 0.6 };
  const at = (y: number): SceneDocument => ({ ...scene, items: [{ ...scene.items[0]!, position: { ...scene.items[0]!.position, y } }] });

  it('refuses a design with an item taller than the room (61-H: TOO_TALL_FOR_ROOM is a BLOCK), naming it', async () => {
    const service = setup(['FLOOR', 'WALL'], false, false, low);
    await expect(service.save('u', 'd', { scene: at(0), baseVersion: 1 })).rejects.toMatchObject({
      response: {
        code: 'PLACEMENT_BLOCKED',
        details: { issues: expect.arrayContaining([expect.objectContaining({ code: 'TOO_TALL_FOR_ROOM', severity: 'BLOCK' })]) },
      },
    });
  });

  it('still refuses VERTICAL_BOUNDARY (the same item lifted off its lowest position)', async () => {
    const service = setup(['FLOOR', 'WALL'], false, false, low);
    await expect(service.save('u', 'd', { scene: at(0.1), baseVersion: 1 })).rejects.toMatchObject({
      response: { code: 'PLACEMENT_BLOCKED' },
    });
  });
});

describe('fixture type reaches the engine dims (task 61 review C2)', () => {
  it('catalogFor passes the product row fixtureType, so the server tells flush fixtures from rod-hung ones like the web', async () => {
    const { dims } = await setup(['FLOOR', 'WALL']).catalogFor({
      ...scene,
      items: [...scene.items, { ...scene.items[0]!, id: 'o', productId: 'other' }],
    });
    expect(dims.get('tv')?.fixtureType).toBe('NONE');
    expect(dims.get('other')?.fixtureType).toBe('SPOT');
  });
});

describe('design save vs a concurrent room edit (61-H review 1)', () => {
  // Unit test with mocks (no database): it checks that the save transaction takes the row lock and re-validates against
  // the locked room. The lock semantics themselves (a room PATCH holds the row while it writes, FOR SHARE waits) are
  // PostgreSQL's; an integration test would need a second connection racing on keyif_editor_light, not done here.
  const internals = (service: DesignsService) =>
    service as unknown as { prisma: { $queryRaw: ReturnType<typeof vi.fn>; design: { updateMany: ReturnType<typeof vi.fn> } } };

  it('locks the room row FOR SHARE inside the save transaction', async () => {
    const service = setup(['FLOOR', 'WALL']);
    await service.save('u', 'd', { scene, baseVersion: 1 });
    const call = internals(service).prisma.$queryRaw.mock.calls[0]!;
    expect((call[0] as TemplateStringsArray).join('?')).toMatch(/FROM rooms WHERE id = \? FOR SHARE/);
    expect(call[1]).toBe('room');
  });

  it('a room lowered after the check: the save is validated again and refused', async () => {
    const service = setup(['FLOOR', 'WALL']);
    internals(service).prisma.$queryRaw.mockResolvedValueOnce([
      { updated_at: new Date('2026-11-04T10:00:05Z'), document: { ...room, ceilingHeight: 1.5 } },
    ]);
    await expect(service.save('u', 'd', { scene, baseVersion: 1 })).rejects.toMatchObject({
      response: { code: 'PLACEMENT_BLOCKED' },
    });
    expect(internals(service).prisma.design.updateMany).not.toHaveBeenCalled();
  });

  it('a room changed after the check that still fits: the save goes through', async () => {
    const service = setup(['FLOOR', 'WALL']);
    internals(service).prisma.$queryRaw.mockResolvedValueOnce([
      { updated_at: new Date('2026-11-04T10:00:05Z'), document: { ...room, ceilingHeight: 2.5 } },
    ]);
    await service.save('u', 'd', { scene, baseVersion: 1 });
    expect(internals(service).prisma.design.updateMany).toHaveBeenCalledTimes(1);
  });
});
