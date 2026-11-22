import { emptyScene, rectangularRoomPolygon, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { HomesService } from '../homes/homes.service';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

/**
 * P3-7 S6 (spec §6.5): `prepareSave` + `commitPrepared` are `save` taken apart. The single-design save is unchanged (the whole of designs-*.spec.ts
 * and the e2e suite run through it); these tests pin the two halves: the prepare half writes nothing, and prepare + commit in a caller's
 * transaction gives exactly what `save` gives.
 */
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
      findUnique: vi.fn(async () => ({ version: stored.version })),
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
          vendor: { id: 'v', slug: 'v', companyName: 'V' },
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
    { assertUser: vi.fn() } as unknown as EntitlementsService,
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


const writes = (p: { design: { updateMany: ReturnType<typeof vi.fn> }; interactionEvent: { createMany: ReturnType<typeof vi.fn> } }) =>
  p.design.updateMany.mock.calls.length + p.interactionEvent.createMany.mock.calls.length;

describe('prepareSave / commitPrepared', () => {
  it('prepare + commit in a caller transaction equals save (version, scene, validation, cost, written row, place events)', async () => {
    const a = setup(emptyScene('r'));
    const b = setup(emptyScene('r'));
    const saved = await a.service.save('u', 'd', { scene: proposed, baseVersion: 1, name: 'Yeni' });
    const design = await b.service.owned('u', 'd');
    const prepared = await b.service.prepareSave('u', design, { scene: proposed, baseVersion: 1 });
    const row = (await b.prisma.$transaction((tx: unknown) => b.service.commitPrepared(tx as never, 'u', prepared, { baseVersion: 1, name: 'Yeni' }))) as { version: number; scene: unknown; name: string };
    expect(row.version).toBe(saved.version);
    expect(row.scene).toEqual(saved.scene);
    expect(row.name).toBe(saved.name);
    expect(prepared.validation).toEqual(saved.validation);
    expect(prepared.cost).toEqual(saved.cost);
    expect(b.prisma.design.updateMany.mock.calls).toEqual(a.prisma.design.updateMany.mock.calls);
    expect(b.prisma.interactionEvent.createMany.mock.calls).toEqual(a.prisma.interactionEvent.createMany.mock.calls);
  });

  it('prepare writes nothing; a stale base version is 409 VERSION_CONFLICT before the scene is looked at', async () => {
    const { service, prisma } = setup(emptyScene('r'));
    const design = await service.owned('u', 'd');
    await service.prepareSave('u', design, { scene: proposed, baseVersion: 1 });
    expect(writes(prisma)).toBe(0);
    await expect(service.prepareSave('u', design, { scene: 'not a scene', baseVersion: 7 })).rejects.toMatchObject({
      response: { code: 'VERSION_CONFLICT', details: { currentVersion: 1 } },
    });
  });

  it('a BLOCK is 400 PLACEMENT_BLOCKED from prepare, with nothing written', async () => {
    const { service, prisma } = setup(emptyScene('r'), false); // surface host disabled: the guest has no valid host
    const design = await service.owned('u', 'd');
    await expect(service.prepareSave('u', design, { scene: proposed, baseVersion: 1 })).rejects.toMatchObject({
      response: { code: 'PLACEMENT_BLOCKED' },
    });
    expect(writes(prisma)).toBe(0);
  });

  it('commit is the compare-and-set: a base version that moved is 409 and writes no event', async () => {
    const { service, prisma } = setup(emptyScene('r'));
    const design = await service.owned('u', 'd');
    const prepared = await service.prepareSave('u', design, { scene: proposed, baseVersion: 1 });
    await prisma.$transaction((tx: unknown) => service.commitPrepared(tx as never, 'u', prepared, { baseVersion: 1 }));
    const events = prisma.interactionEvent.createMany.mock.calls.length;
    await expect(prisma.$transaction((tx: unknown) => service.commitPrepared(tx as never, 'u', prepared, { baseVersion: 1 }))).rejects.toMatchObject({
      response: { code: 'VERSION_CONFLICT' },
    });
    expect(prisma.interactionEvent.createMany.mock.calls.length).toBe(events);
  });
});
