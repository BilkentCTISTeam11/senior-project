import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type ProductDims } from '@keyif/scene-engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectCropsService } from '../capture/object-crops.service';
import { RoomsService } from './rooms.service';
import { DesignsService } from './designs.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';

/** Task 61-H: a room edit that puts anything above the ceiling is refused (doors/windows, every design's products). */

const door = { id: 'door', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' as const };
const roomDoc = (extra: Partial<RoomDocument> = {}) =>
  RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ],
    ceilingHeight: 2.85,
    openings: [],
    ...extra,
  });
const record = (document: RoomDocument) => ({
  id: 'room',
  userId: 'owner',
  name: 'name',
  source: RoomSource.CONFIGURATOR_RECT,
  originClass: CapabilityClass.C,
  document,
  ceilingHeight: document.ceilingHeight,
  createdAt: new Date(),
  updatedAt: new Date('2026-11-04T10:00:00Z'),
  captureStatus: null,
  captureReport: null,
  _count: { designs: 1 },
});

const dims = new Map<string, ProductDims>([
  ['wardrobe', { productId: 'wardrobe', width: 1.2, depth: 0.6, height: 2.4, anchorType: 'FLOOR' }],
  ['tall', { productId: 'tall', width: 1.2, depth: 0.6, height: 2.1, anchorType: 'FLOOR' }],
  ['sofa', { productId: 'sofa', width: 2, depth: 0.9, height: 0.8, anchorType: 'FLOOR' }],
]);
const item = (id: string, productId: string, position = { x: 2, y: 0, z: 2 }): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position,
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
});
const sceneOf = (items: PlacedItem[], extra: Partial<SceneDocument> = {}): SceneDocument => ({ ...emptyScene('room'), items, ...extra });
const design = (id: string, name: string, items: PlacedItem[], extra: Partial<SceneDocument> = {}) => ({ id, name, scene: sceneOf(items, extra) });

const tx = {
  room: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn() },
  roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() },
  design: { aggregate: vi.fn(), findMany: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
const catalogFor = vi.fn();
// P3-0 (merge): every room write takes the home lock and keeps its space; these specs have no home.
const homes = { lockRoomHome: vi.fn(), afterRoomDocument: vi.fn(), afterRoomDeleted: vi.fn(), createForRoom: vi.fn(), ensureHomeNow: vi.fn() };
let service: RoomsService;

function given(document: RoomDocument, designs: ReturnType<typeof design>[] = []) {
  const row = record(document);
  tx.room.findFirst.mockResolvedValue(row);
  tx.room.findUniqueOrThrow.mockImplementation(async () => ({ ...row, ...tx.room.updateMany.mock.calls.at(-1)?.[0].data }));
  tx.design.findMany.mockResolvedValue(designs);
}
const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { getStatus(): number; getResponse(): { code: string; details?: Record<string, unknown> } };
  }
  throw new Error('expected a refusal');
};

beforeEach(async () => {
  vi.resetAllMocks();
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: prisma },
      { provide: EntitlementsService, useValue: { assertUser: vi.fn() } },
      { provide: HomesService, useValue: homes },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: ConsentStateService, useValue: { isCurrent: vi.fn(async () => true), required: vi.fn(() => 1) } },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: { add: vi.fn() } },
      { provide: DesignsService, useValue: { catalogFor } },
      { provide: ObjectCropsService, useValue: { purgeRoomBestEffort: vi.fn() } },
    ],
  }).compile();
  service = module.get(RoomsService);
  homes.lockRoomHome.mockResolvedValue(null);
  homes.createForRoom.mockResolvedValue({ homeId: 'home', spaceId: 'space' });
  tx.room.updateMany.mockResolvedValue({ count: 1 });
  tx.design.aggregate.mockResolvedValue({ _max: { updatedAt: new Date('2026-11-04T09:00:00Z') } });
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  catalogFor.mockImplementation(async () => ({ dims, priced: new Map(), recess: new Map() }));
});

describe('room save: products of every design (owner Q1)', () => {
  it('285 -> 200 is refused while another design has the wardrobe; the error names that design', async () => {
    given(roomDoc(), [design('d1', 'Salon A', [item('s', 'sofa')]), design('d2', 'Salon B', [item('w', 'wardrobe')])]);
    const error = await errorOf(service.update('owner', 'room', { ceilingHeight: 2.0 }));
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'ROOM_ITEMS_ABOVE_CEILING',
      details: { count: 1, designs: [{ id: 'd2', name: 'Salon B', itemIds: ['w'], capturedIds: [] }] },
    });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    // One catalogue query for all designs, narrowed to their item products (architect 2); only id, name, scene read.
    expect(catalogFor).toHaveBeenCalledTimes(1);
    expect([...catalogFor.mock.calls[0]![1]].sort()).toEqual(['sofa', 'wardrobe']);
    expect(tx.design.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { roomId: 'room', deletedAt: null }, select: { id: true, name: true, version: true, scene: true } }),
    );
  });

  it('a PATCH from another client (no form, no base stamp) is refused the same way', async () => {
    given(roomDoc(), [design('d2', 'Salon B', [item('w', 'wardrobe')])]);
    const error = await errorOf(service.update('owner', 'room', { ceilingHeight: 2.0, floorPolygon: roomDoc().floorPolygon }));
    expect(error.getResponse().code).toBe('ROOM_ITEMS_ABOVE_CEILING');
  });

  it('a wardrobe on a raised-area podium in another design is refused', async () => {
    const podium = { id: 'podium', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 };
    given(roomDoc({ raisedAreas: [podium] }), [design('d2', 'Podyum', [item('t', 'tall', { x: 2, y: 0.3, z: 2 })])]);
    const error = await errorOf(service.update('owner', 'room', { ceilingHeight: 2.3 }));
    expect(error.getResponse()).toMatchObject({ code: 'ROOM_ITEMS_ABOVE_CEILING', details: { designs: [{ itemIds: ['t'] }] } });
  });

  it('saves once the wardrobe is gone; a lower ceiling the products fit under saves', async () => {
    given(roomDoc(), [design('d2', 'Salon B', [item('s', 'sofa')])]);
    await service.update('owner', 'room', { ceilingHeight: 2.0 });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('a legacy offender is not refused for an edit that does not make it worse', async () => {
    given(roomDoc({ ceilingHeight: 2.2 }), [design('d2', 'Eski', [item('w', 'wardrobe')])]);
    await service.update('owner', 'room', { ceilingHeight: 2.3 });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('a scanned object above the new ceiling is refused (owner Q2), unless that design hides it', async () => {
    const capturedObjects = [
      { id: 'cap', category: 'storage', position: { x: 1, y: 0, z: 1 }, width: 0.8, depth: 0.5, height: 2.3, rotationY: 0 },
    ];
    given(roomDoc({ capturedObjects } as Partial<RoomDocument>), [design('d1', 'Taranan', [])]);
    const error = await errorOf(service.update('owner', 'room', { ceilingHeight: 2.0 }));
    expect(error.getResponse()).toMatchObject({ details: { designs: [{ id: 'd1', capturedIds: ['cap'] }] } });
    given(roomDoc({ capturedObjects } as Partial<RoomDocument>), [
      design('d1', 'Taranan', [], { capturedEdits: [{ capturedId: 'cap', hidden: true }] }),
    ]);
    await service.update('owner', 'room', { ceilingHeight: 2.0 });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('CV2-04g S2b: removing or shrinking the drop under a placed deep recessed spot is refused, naming the spot', async () => {
    const deepSpot: ProductDims = {
      productId: 'deep',
      width: 0.106,
      depth: 0.106,
      height: 0.108,
      anchorType: 'CEILING',
      allowedAnchors: ['CEILING'],
      fixtureType: 'SPOT',
      resolvedRecessDepth: 0.105,
      recessEligible: true,
      recessShape: 'CIRCLE',
      recessPlacementReason: null,
    };
    catalogFor.mockImplementation(async () => ({ dims: new Map([...dims, ['deep', deepSpot]]), priced: new Map(), recess: new Map() }));
    const drop = { id: 'drop', x: 0.5, z: 0.5, width: 3, depth: 3, elevation: 0.03 };
    const spot: PlacedItem = { ...item('g', 'deep', { x: 2, y: 2.85 - 0.03 - 0.108 + 0.105, z: 2 }), anchor: 'CEILING' };
    given(roomDoc({ ceilingAreas: [drop] }), [design('d2', 'Spot', [spot])]);
    for (const ceilingAreas of [[], [{ ...drop, elevation: 0.02 }]]) {
      const error = await errorOf(service.update('owner', 'room', { ceilingAreas }));
      expect(error.getResponse()).toMatchObject({
        code: 'ROOM_ITEMS_ABOVE_CEILING',
        details: { designs: [{ id: 'd2', itemIds: [], recessSpotIds: ['g'] }] },
      });
    }
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    // A deeper drop keeps the spot; nothing is clamped.
    await service.update('owner', 'room', { ceilingAreas: [{ ...drop, elevation: 0.05 }] });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('LV-8d-3: turning the area under a placed recessed spot into a thin slab is refused the same way (recessSpotIds); the solid area passes', async () => {
    const spotDims: ProductDims = {
      productId: 'deep',
      width: 0.106,
      depth: 0.106,
      height: 0.108,
      anchorType: 'CEILING',
      allowedAnchors: ['CEILING'],
      fixtureType: 'SPOT',
      resolvedRecessDepth: 0.105,
      recessEligible: true,
      recessShape: 'CIRCLE',
      recessPlacementReason: null,
    };
    catalogFor.mockImplementation(async () => ({ dims: new Map([...dims, ['deep', spotDims]]), priced: new Map(), recess: new Map() }));
    const drop = { id: 'drop', x: 0.5, z: 0.5, width: 3, depth: 3, elevation: 0.2 };
    const spot: PlacedItem = { ...item('g', 'deep', { x: 2, y: 2.85 - 0.2 - 0.108 + 0.105, z: 2 }), anchor: 'CEILING' };
    given(roomDoc({ ceilingAreas: [drop] }), [design('d2', 'Spot', [spot])]);
    const error = await errorOf(service.update('owner', 'room', { ceilingAreas: [{ ...drop, thickness: 0.05 }] }));
    expect(error.getResponse()).toMatchObject({
      code: 'ROOM_ITEMS_ABOVE_CEILING',
      details: { designs: [{ id: 'd2', itemIds: [], recessSpotIds: ['g'] }] },
    });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    await service.update('owner', 'room', { ceilingAreas: [{ ...drop, elevation: 0.25 }] });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('CV2-04g S2b: a design without a recessed spot does not trip the drop gate', async () => {
    const drop = { id: 'drop', x: 0.5, z: 0.5, width: 3, depth: 3, elevation: 0.03 };
    given(roomDoc({ ceilingAreas: [drop] }), [design('d1', 'Salon', [item('s', 'sofa')])]);
    await service.update('owner', 'room', { ceilingAreas: [] });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('CV2-04g S2b: a recessed spot whose recess depth resolves to 0 (RECESS_ENABLED off) is not refused when the drop shrinks', async () => {
    const flat: ProductDims = {
      productId: 'deep',
      width: 0.106,
      depth: 0.106,
      height: 0.108,
      anchorType: 'CEILING',
      allowedAnchors: ['CEILING'],
      fixtureType: 'SPOT',
      resolvedRecessDepth: 0,
      recessEligible: true,
      recessShape: 'CIRCLE',
      recessPlacementReason: null,
    };
    catalogFor.mockImplementation(async () => ({ dims: new Map([...dims, ['deep', flat]]), priced: new Map(), recess: new Map() }));
    const drop = { id: 'drop', x: 0.5, z: 0.5, width: 3, depth: 3, elevation: 0.03 };
    const spot: PlacedItem = { ...item('g', 'deep', { x: 2, y: 2.85 - 0.03 - 0.108, z: 2 }), anchor: 'CEILING' };
    given(roomDoc({ ceilingAreas: [drop] }), [design('d2', 'Spot', [spot])]);
    await service.update('owner', 'room', { ceilingAreas: [{ ...drop, elevation: 0.02 }] });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });

  it('names at most 10 designs; count has the total', async () => {
    given(
      roomDoc(),
      Array.from({ length: 12 }, (_, k) => design(`d${k}`, `Tasarım ${k}`, [item('w', 'wardrobe')])),
    );
    const error = await errorOf(service.update('owner', 'room', { ceilingHeight: 2.0 }));
    const details = error.getResponse().details as { count: number; designs: unknown[] };
    expect(details.count).toBe(12);
    expect(details.designs).toHaveLength(10);
    expect(catalogFor).toHaveBeenCalledTimes(1);
  });

  it('race (architect 3): a design saved after the check refuses the room write with 409 ROOM_DESIGNS_CHANGED', async () => {
    given(roomDoc(), [design('d2', 'Salon B', [item('s', 'sofa')])]);
    tx.design.aggregate
      .mockResolvedValueOnce({ _max: { updatedAt: new Date('2026-11-04T09:00:00Z') } })
      .mockResolvedValueOnce({ _max: { updatedAt: new Date('2026-11-04T09:00:05Z') } });
    const error = await errorOf(service.update('owner', 'room', { ceilingHeight: 2.0 }));
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse().code).toBe('ROOM_DESIGNS_CHANGED');
  });

  it('an edit that leaves the ceiling and floor shape alone does not read the designs; a rename never checks', async () => {
    given(roomDoc(), [design('d2', 'Salon B', [item('w', 'wardrobe')])]);
    await service.update('owner', 'room', { structures: [] });
    await service.update('owner', 'room', { name: 'yeni' });
    expect(tx.design.findMany).not.toHaveBeenCalled();
    expect(catalogFor).not.toHaveBeenCalled();
  });
});

describe('room save: doors and windows (ceilingHeight only)', () => {
  it('285 -> 200 with a 210 cm door is refused with OPENING_ABOVE_CEILING', async () => {
    given(roomDoc({ openings: [door] }));
    const error = await errorOf(service.update('owner', 'room', { ceilingHeight: 2.0 }));
    expect(error.getResponse()).toMatchObject({
      code: 'OPENING_ABOVE_CEILING',
      details: { ceilingCm: 200, openings: [{ id: 'door', type: 'DOOR', wallIndex: 0, headCm: 210 }] },
    });
    expect(tx.room.updateMany).not.toHaveBeenCalled();
  });

  it('an openings-tab PATCH that makes a door taller than the ceiling is refused', async () => {
    given(roomDoc({ ceilingHeight: 2.2, openings: [door] }));
    const { id: _id, ...rest } = door;
    const error = await errorOf(service.update('owner', 'room', { openings: [{ ...rest, id: 'door', height: 2.3 }] }));
    expect(error.getResponse().code).toBe('OPENING_ABOVE_CEILING');
  });

  it('a legacy door already above the ceiling does not block an unrelated edit or a re-sent opening list', async () => {
    const tall = { ...door, height: 2.3 };
    given(roomDoc({ ceilingHeight: 2.2, openings: [tall] }));
    await service.update('owner', 'room', { ceilingHeight: 2.25 });
    // Re-sent without its id: the server gives it a fresh id; it is matched by its geometry.
    const { id: _id, ...rest } = tall;
    await service.update('owner', 'room', { openings: [rest] });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(2);
  });

  it('a ceiling frame does not flag a fitting door (stated exception)', async () => {
    given(roomDoc({ openings: [door] }));
    await service.update('owner', 'room', { ceilingFrame: { width: 0.3, elevation: 0.8 } });
    expect(tx.room.updateMany).toHaveBeenCalledTimes(1);
  });
});
