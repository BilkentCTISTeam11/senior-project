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

describe('S6 §4.5 placements on the save path', () => {
  const entitlementsOf = (service: DesignsService, headroom = { perRoom: 1, total: null, others: 0 }) => {
    const e = { assertUser: vi.fn(), assertPlacements: vi.fn(async () => null), placementHeadroom: vi.fn(async () => headroom) };
    (service as unknown as { entitlements: unknown }).entitlements = e;
    return e;
  };

  it('a home-design member not created yet (`new:<roomId>`) leaves no row out of the total (exceptId null); a real design leaves itself out', async () => {
    const { service } = setup(emptyScene('r'));
    const e = entitlementsOf(service);
    const design = await service.owned('u', 'd');
    await service.prepareSave('u', { ...design, id: 'new:r' }, { scene: proposed, baseVersion: 1 });
    expect(e.assertPlacements).toHaveBeenLastCalledWith('u', null, { before: 0, after: 2 });
    await service.prepareSave('u', design, { scene: proposed, baseVersion: 1 });
    expect(e.assertPlacements).toHaveBeenLastCalledWith('u', 'd', { before: 0, after: 2 });
  });

  it('a save re-normalised under a room changed meanwhile is re-checked: a higher count above the limit is QUOTA_EXCEEDED and nothing is written', async () => {
    const { service, prisma } = setup(emptyScene('r'));
    const e = entitlementsOf(service);
    const design = await service.owned('u', 'd');
    const prepared = await service.prepareSave('u', design, { scene: proposed, baseVersion: 1 });
    // The room row changed after the check (another updated_at under the lock): the commit counts the scene again.
    prisma.$queryRaw.mockImplementation(async () => [{ updated_at: new Date(0), document: room }] as never);
    // As if the checked count had been lower (a moved default-spot cap): 2 under the locked room, over a per-room limit of 1.
    const lowered = { ...prepared, roomUpdatedAt: new Date(1), placementCount: 0, placedBefore: 0, placementHeadroom: null };
    await expect(prisma.$transaction((tx: unknown) => service.commitPrepared(tx as never, 'u', lowered, { baseVersion: 1 }))).rejects.toMatchObject({
      response: { code: 'QUOTA_EXCEEDED', scope: 'perRoom', used: 2, limit: 1 },
    });
    expect(e.placementHeadroom).toHaveBeenCalledWith('u', 'd', prisma);
    expect(prisma.design.updateMany).not.toHaveBeenCalled();
    // With the headroom carried from prepareSave no second read is made; within the limit the write goes through.
    e.placementHeadroom.mockClear();
    const carried = { ...prepared, roomUpdatedAt: new Date(1), placementCount: 0, placedBefore: 0, placementHeadroom: { perRoom: 5, total: null, others: 0 } };
    await prisma.$transaction((tx: unknown) => service.commitPrepared(tx as never, 'u', carried, { baseVersion: 1 }));
    expect(e.placementHeadroom).not.toHaveBeenCalled();
    expect(prisma.design.updateMany.mock.calls[0]![0].data).toMatchObject({ placementCount: 2 });
  });
});

describe("UT-DSG-05 another user's design", () => {
  /** User `u` owns design `d`; the lookup answers by its `where`, as the database would. */
  const asStranger = () => {
    const t = setup(emptyScene('r'));
    const mine = t.prisma.design.findFirst;
    t.prisma.design.findFirst = vi.fn(async (args: { where: { userId?: string } }) => (args.where.userId === 'u' ? mine() : null)) as never;
    return t;
  };

  it.each([
    ['reading', (s: DesignsService) => s.get('stranger', 'd')],
    ['saving', (s: DesignsService) => s.save('stranger', 'd', { scene: proposed, baseVersion: 1 })],
  ])('UT-DSG-05 %s it is 404 NOT_FOUND, not 403, and nothing is written', async (_label, act) => {
    const { service, prisma } = asStranger();
    await expect(act(service)).rejects.toMatchObject({ status: 404, response: { code: 'NOT_FOUND', message: 'Design not found.' } });
    expect(writes(prisma)).toBe(0);
  });
});

describe('UT-DSG-01 and UT-DSG-03: a refused save changes nothing', () => {
  it('UT-DSG-01 saving over version 4 while the design is at 5 is 409 VERSION_CONFLICT with currentVersion 5', async () => {
    const { service, prisma } = setup(emptyScene('r'));
    const current = await service.owned('u', 'd');
    prisma.design.findFirst = vi.fn(async () => ({ ...current, version: 5 })) as never;
    await expect(service.save('u', 'd', { scene: proposed, baseVersion: 4 })).rejects.toMatchObject({
      status: 409,
      response: { code: 'VERSION_CONFLICT', details: { currentVersion: 5 } },
    });
    expect(writes(prisma)).toBe(0);
  });

  it('UT-DSG-03 an item outside the room is 400 PLACEMENT_BLOCKED and the version stays', async () => {
    const { service, prisma } = setup(emptyScene('r'));
    // The room is 6 x 6 m; the table stands 3 m past its far wall.
    const outside: SceneDocument = { ...proposed, items: [{ ...proposed.items[0]!, position: { x: 9, y: 0, z: 3 } }] };
    await expect(service.save('u', 'd', { scene: outside, baseVersion: 1 })).rejects.toMatchObject({
      status: 400,
      response: { code: 'PLACEMENT_BLOCKED' },
    });
    expect(writes(prisma)).toBe(0);
    expect((await service.owned('u', 'd')).version).toBe(1);
  });
});
