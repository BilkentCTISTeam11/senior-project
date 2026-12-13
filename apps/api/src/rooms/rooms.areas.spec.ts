import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { Logger } from '@nestjs/common';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomsService } from './rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';
import { DesignsService } from './designs.service';
import { ObjectCropsService } from '../capture/object-crops.service';

/**
 * LV-8a step 2: the area lists of a room PATCH (caps, the `shapes` marker and its old-client table, re-anchoring of the new
 * carriers, display-only keys). Mocked Prisma, no database. The API e2e (`keyif_roomplan_e2e`) is a separate step.
 */
const SIZE = 10;
const floor = [[0, 0], [SIZE, 0], [SIZE, SIZE], [0, SIZE]];
const baseDoc = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: floor, ceilingHeight: 3 };

const rect = (id: string, x: number, z: number, w = 1, d = 1, elevation = 0.1) => ({ id, x, z, width: w, depth: d, elevation });
const square = (x: number, z: number, s = 1): number[][] => [[x, z], [x + s, z], [x + s, z + s], [x, z + s]];

// Three disjoint raised areas: a rectangle, a ring (outline + hole) and a band-free free polygon (triangle).
const A = rect('A', 0.5, 0.5, 1, 1, 0.1);
const RING = {
  id: 'RING', x: 3, z: 3, width: 3, depth: 3, elevation: 0.2,
  polygon: square(3, 3, 3), holes: [square(4, 4, 1).reverse()], // stored clockwise
  groupId: 'g1', preset: { kind: 'TEST_RING', params: { n: 2, anchor: [3, 3] } },
};
const TRI = { id: 'TRI', x: 7, z: 7, width: 2, depth: 2, elevation: 0.3, polygon: [[7, 7], [9, 7], [7, 9]] };
// A band (two vertical lines at x = 7 and x = 9, region between them) standing 0.15 above the floor, away from the others.
const BAND = {
  id: 'BAND', x: 7, z: 0, width: 2, depth: SIZE, elevation: 0.15,
  polygon: [[7, 0], [9, 0], [9, SIZE], [7, SIZE]],
  bandSplit: {
    first: { a: [7, 0], b: [7, SIZE], side: -1 },
    second: { a: [9, 0], b: [9, SIZE], side: 1 },
  },
};

const record = (document: unknown) => ({
  id: 'room',
  userId: 'owner',
  name: 'name',
  source: RoomSource.CONFIGURATOR_RECT as RoomSource,
  originClass: CapabilityClass.C,
  document,
  ceilingHeight: 3,
  createdAt: new Date(),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  captureStatus: null,
  captureReport: null,
  _count: { designs: 0 },
});

const queue = { add: vi.fn() };
const tx = {
  room: { create: vi.fn(), update: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  userConsent: { findMany: vi.fn(), create: vi.fn() },
  roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() },
  design: { aggregate: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
};
const prisma = { ...tx, $transaction: vi.fn() };
const homes = { lockRoomHome: vi.fn(), afterRoomDocument: vi.fn(), afterRoomDeleted: vi.fn(), createForRoom: vi.fn(), ensureHomeNow: vi.fn() };
const consentState = { allows: vi.fn(), isCurrent: vi.fn(), required: vi.fn(), count: vi.fn() };
let service: RoomsService;
let base: ReturnType<typeof record>;

/** Stores `extra` areas (and the rest of the document) in the mocked room row. */
function store(extra: Record<string, unknown> = {}, source: RoomSource = RoomSource.CONFIGURATOR_RECT) {
  base = { ...record(RoomDocumentSchema.parse({ ...baseDoc, ...extra })), source };
  tx.room.findFirst.mockResolvedValue(base);
}
const writtenData = () => tx.room.updateMany.mock.calls.at(-1)?.[0].data;
const written = () => writtenData().document;
const baseUpdatedAt = () => base.updatedAt.toISOString();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Area = { id: string } & Record<string, any>;
const byId = (areas: Area[], id: string): Area => areas.find((a) => a.id === id) ?? { id: 'MISSING' };
/** Resolves the rejection of a PATCH (the response body). */
async function rejection(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return error as { status: number; response: { code: string; message: string; details?: { code: string }[] } };
  }
  throw new Error('expected the PATCH to be refused');
}

beforeEach(async () => {
  vi.resetAllMocks();
  consentState.allows.mockResolvedValue(true);
  consentState.required.mockReturnValue(1);
  const module = await Test.createTestingModule({
    providers: [
      RoomsService,
      { provide: PrismaService, useValue: prisma },
      { provide: EntitlementsService, useValue: { assertUser: vi.fn(), assertRoomCreate: vi.fn() } },
      { provide: HomesService, useValue: homes },
      { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 3 },
      { provide: ConsentStateService, useValue: consentState },
      { provide: getQueueToken(ROOM_CAPTURE_QUEUE), useValue: queue },
      { provide: DesignsService, useValue: { catalogFor: vi.fn() } },
      { provide: ObjectCropsService, useValue: { purgeRoomBestEffort: vi.fn() } },
    ],
  }).compile();
  service = module.get(RoomsService);
  store();
  tx.room.update.mockImplementation(async ({ data }) => ({ ...base, ...data }));
  tx.room.updateMany.mockResolvedValue({ count: 1 });
  tx.room.findUniqueOrThrow.mockImplementation(async () => ({ ...base, ...tx.room.updateMany.mock.calls.at(-1)?.[0].data }));
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  homes.lockRoomHome.mockResolvedValue(null);
  homes.createForRoom.mockResolvedValue({ homeId: 'home', spaceId: 'space' });
  tx.design.aggregate.mockResolvedValue({ _max: { updatedAt: null } });
  tx.design.findMany.mockResolvedValue([]);
});

describe('LV-8a caps: 32 raised / 64 ceiling areas, checked before any derive', () => {
  // A grid of small disjoint squares: no overlap, no shared edges, no headroom conflict.
  const grid = (n: number, size: number, step: number, dx = 0.2) =>
    Array.from({ length: n }, (_, i) => rect(`a${i}`, dx + (i % 8) * step, dx + Math.floor(i / 8) * step, size, size, 0.1));

  it('accepts 32 raised areas and refuses the 33rd with TOO_MANY_RAISED_AREAS (count and text name the cap)', async () => {
    await service.update('owner', 'room', { raisedAreas: grid(32, 1, 1.2), shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(written().raisedAreas).toHaveLength(32);
    const refused = await rejection(
      service.update('owner', 'room', { raisedAreas: grid(33, 1, 1.2), shapes: 2, baseUpdatedAt: baseUpdatedAt() }),
    );
    expect(refused.status).toBe(400);
    expect(refused.response).toMatchObject({
      code: 'RAISED_AREA_INVALID',
      message: 'At most 32 raised floor areas are supported.',
      details: [expect.objectContaining({ code: 'TOO_MANY_RAISED_AREAS' })],
    });
  });

  it('accepts 64 ceiling areas and refuses the 65th with TOO_MANY_CEILING_AREAS', async () => {
    await service.update('owner', 'room', { ceilingAreas: grid(64, 0.8, 1.2), shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(written().ceilingAreas).toHaveLength(64);
    const refused = await rejection(
      service.update('owner', 'room', { ceilingAreas: grid(65, 0.8, 1.2), shapes: 2, baseUpdatedAt: baseUpdatedAt() }),
    );
    expect(refused.response).toMatchObject({
      code: 'CEILING_AREA_INVALID',
      message: 'At most 64 dropped ceiling areas are supported.',
      details: [expect.objectContaining({ code: 'TOO_MANY_CEILING_AREAS' })],
    });
  });

  it('refuses over the cap BEFORE parsing or deriving (malformed items still answer the cap, not a schema error)', async () => {
    const garbage = Array.from({ length: 33 }, () => ({ nonsense: true }));
    const refused = await rejection(service.update('owner', 'room', { raisedAreas: garbage, shapes: 2, baseUpdatedAt: baseUpdatedAt() }));
    expect(refused.response.details?.[0]?.code).toBe('TOO_MANY_RAISED_AREAS');
    const ceiling = await rejection(
      service.update('owner', 'room', { ceilingAreas: Array.from({ length: 65 }, () => 7), shapes: 2, baseUpdatedAt: baseUpdatedAt() }),
    );
    expect(ceiling.response.details?.[0]?.code).toBe('TOO_MANY_CEILING_AREAS');
  });

  it('refuses a list whose outlines and holes exceed the vertex budget (counted as sent) with a "corners in total" text', async () => {
    const circle = (i: number) => Array.from({ length: 64 }, (_, k) => [i + Math.cos(k), Math.sin(k)]);
    const heavy = Array.from({ length: 17 }, (_, i) => ({ id: `p${i}`, x: 0, z: 0, width: 1, depth: 1, elevation: 0.1, polygon: circle(i) }));
    const refused = await rejection(service.update('owner', 'room', { raisedAreas: heavy, shapes: 2, baseUpdatedAt: baseUpdatedAt() }));
    expect(refused.response.message).toMatch(/1088 corners in total; at most 1024/);
  });

  it('free polygons and rings validate at the new caps; the old RAISED_POLYGON_UNSUPPORTED is gone', async () => {
    await service.update('owner', 'room', { raisedAreas: [A, RING, TRI], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(written().raisedAreas.map((a: { id: string }) => a.id)).toEqual(['A', 'RING', 'TRI']);
    expect(written().raisedAreas[1].holes).toHaveLength(1);
  });
});

describe('LV-8a §9: the unmarked old-client table (a room that stores several areas)', () => {
  const sorted = (poly: number[][]) => [...poly].sort((p, q) => p[0]! - q[0]! || p[1]! - q[1]!);

  describe('raised list', () => {
    beforeEach(() => store({ raisedAreas: [A, RING, TRI] }));

    it('a payload of one item replaces stored[0]; the other stored areas are kept in order', async () => {
      await service.update('owner', 'room', { raisedAreas: [rect('A', 0.5, 0.5, 1, 1, 0.12)] });
      expect(written().raisedAreas.map((a: { id: string; elevation: number }) => [a.id, a.elevation])).toEqual([['A', 0.12], ['RING', 0.2], ['TRI', 0.3]]);
      // the kept ring still has its outline, hole, group and preset
      expect(byId(written().raisedAreas, 'RING')).toMatchObject({ groupId: 'g1', preset: RING.preset });
      expect(byId(written().raisedAreas, 'RING').holes).toHaveLength(1);
    });

    it('a new rectangle (new id) from an old client replaces stored[0], not the whole list', async () => {
      await service.update('owner', 'room', { raisedAreas: [rect('N', 0.5, 0.5, 1, 1, 0.25)] });
      expect(written().raisedAreas.map((a: { id: string }) => a.id)).toEqual(['N', 'RING', 'TRI']);
    });

    it('one item with the id of stored[k] replaces that area in place: [A,B,C] + [B\'] -> [A,B\',C]', async () => {
      await service.update('owner', 'room', { raisedAreas: [{ ...TRI, elevation: 0.35 }] });
      expect(written().raisedAreas.map((a: { id: string; elevation: number }) => [a.id, a.elevation])).toEqual([['A', 0.1], ['RING', 0.2], ['TRI', 0.35]]);
      await service.update('owner', 'room', { raisedAreas: [{ ...A, elevation: 0.12 }] });
      expect(written().raisedAreas.map((a: { id: string }) => a.id)).toEqual(['A', 'RING', 'TRI']);
      expect(written().raisedAreas[0].elevation).toBe(0.12);
    });

    it('a ring in a many-area room with a non-matching rectangle payload becomes that rectangle; the others stay', async () => {
      await service.update('owner', 'room', { raisedAreas: [{ id: 'RING', x: 3, z: 3, width: 2, depth: 2, elevation: 0.2 }] });
      expect(written().raisedAreas.map((a: { id: string }) => a.id)).toEqual(['A', 'RING', 'TRI']);
      expect(written().raisedAreas[1]).not.toHaveProperty('holes');
      expect(written().raisedAreas[1]).toMatchObject({ width: 2, depth: 2 });
      expect(written().raisedAreas[2].polygon).toEqual(TRI.polygon);
    });

    it('an empty list (the old "no raised floor" save) deletes only the first area', async () => {
      await service.update('owner', 'room', { raisedAreas: [] });
      expect(written().raisedAreas.map((a: { id: string }) => a.id)).toEqual(['RING', 'TRI']);
    });

    it('more than one item is the full list (a list-aware client forgot the marker): logged', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await service.update('owner', 'room', { raisedAreas: [A, rect('B', 2, 0.5)] });
      expect(written().raisedAreas.map((a: { id: string }) => a.id)).toEqual(['A', 'B']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('without the shapes marker'));
      warn.mockRestore();
    });

    it('the kept areas follow a new polygon frame like the "list not sent" path (no jump by the new minimum corner)', async () => {
      await service.update('owner', 'room', {
        floorPolygon: [[5, 6], [5 + SIZE, 6], [5 + SIZE, 6 + SIZE], [5, 6 + SIZE]],
        raisedAreas: [rect('A', 5.5, 6.5, 1, 1, 0.12)], // the client translated everything
      });
      expect(byId(written().raisedAreas, 'A')).toMatchObject({ x: 0.5, z: 0.5, elevation: 0.12 });
      expect(byId(written().raisedAreas, 'RING')).toMatchObject({ x: 3, z: 3 });
      expect(byId(written().raisedAreas, 'TRI').polygon).toEqual(TRI.polygon);
    });

    it('a ring re-sent as its bounding rectangle (id + rectangle equal at 1 cm) keeps its polygon, holes, group and preset; elevation wins', async () => {
      await service.update('owner', 'room', { raisedAreas: [{ id: 'RING', x: 3, z: 3, width: 3, depth: 3, elevation: 0.25 }] });
      const ring = byId(written().raisedAreas, 'RING');
      expect(ring.elevation).toBe(0.25);
      expect(ring.polygon).toEqual(RING.polygon);
      expect(ring.holes).toHaveLength(1);
      expect(ring.groupId).toBe('g1');
      expect(ring.preset).toEqual(RING.preset);
    });

    it('also when the old web rounded the rectangle to centimetres', async () => {
      store({ raisedAreas: [{ ...RING, x: 3.004, width: 2.996, polygon: [[3.004, 3], [6, 3], [6, 6], [3.004, 6]], holes: [] }, TRI, A] });
      await service.update('owner', 'room', { raisedAreas: [{ id: 'RING', x: 3, z: 3, width: 3, depth: 3, elevation: 0.2 }] });
      expect(byId(written().raisedAreas, 'RING').polygon).toBeDefined();
    });

    it('a real edit of the rectangle is a user edit: nothing is restored and groupId / preset are dropped', async () => {
      await service.update('owner', 'room', { raisedAreas: [{ id: 'RING', x: 3, z: 3, width: 2, depth: 2, elevation: 0.2, groupId: 'g1', preset: RING.preset }] });
      const ring = byId(written().raisedAreas, 'RING');
      expect(ring).not.toHaveProperty('polygon');
      expect(ring).not.toHaveProperty('holes');
      expect(ring).not.toHaveProperty('groupId');
      expect(ring).not.toHaveProperty('preset');
    });

    it('split: null on an unchanged ring/free polygon of an old web keeps polygon and holes (and never strips groupId, preset, holes)', async () => {
      await service.update('owner', 'room', { raisedAreas: [{ ...RING, split: null }, TRI] });
      const ring = byId(written().raisedAreas, 'RING');
      expect(ring.polygon).toEqual(RING.polygon);
      expect(ring.holes).toHaveLength(1);
      expect(ring.groupId).toBe('g1');
      expect(ring.preset).toEqual(RING.preset);
      expect(ring).not.toHaveProperty('split');
    });

    it('split: null on an unchanged band keeps its polygon and bandSplit', async () => {
      store({ raisedAreas: [A, BAND] });
      await service.update('owner', 'room', { raisedAreas: [A, { ...BAND, split: null }] });
      const band = byId(written().raisedAreas, 'BAND');
      expect(band.bandSplit).toEqual(BAND.bandSplit);
      expect(sorted(band.polygon)).toEqual(sorted(BAND.polygon));
    });

    it('split: null with no stored match removes split and polygon (a plain rectangle), like today', async () => {
      await service.update('owner', 'room', { raisedAreas: [{ id: 'NEW', x: 1, z: 1, width: 2, depth: 2, elevation: 0.2, polygon: square(1, 1, 2), split: null }] });
      expect(byId(written().raisedAreas, 'NEW')).not.toHaveProperty('polygon');
      expect(byId(written().raisedAreas, 'NEW')).not.toHaveProperty('split');
    });

    it('a polygon equal to the stored one at 1 cm but without holes / group / preset gets them back', async () => {
      await service.update('owner', 'room', { raisedAreas: [{ id: 'RING', x: 3, z: 3, width: 3, depth: 3, elevation: 0.2, polygon: RING.polygon }] });
      const ring = byId(written().raisedAreas, 'RING');
      expect(ring.holes).toHaveLength(1);
      expect(ring.groupId).toBe('g1');
      expect(ring.preset).toEqual(RING.preset);
    });

    it('a band re-sent as a rectangle plus its polygon gets bandSplit back (and the server re-derives it)', async () => {
      store({ raisedAreas: [A, BAND] });
      await service.update('owner', 'room', { raisedAreas: [A, { id: 'BAND', x: 7, z: 0, width: 2, depth: SIZE, elevation: 0.15, polygon: BAND.polygon }] });
      expect(byId(written().raisedAreas, 'BAND').bandSplit).toEqual(BAND.bandSplit);
    });
  });

  describe('ceiling list', () => {
    const C = (id: string, x: number, z: number) => rect(id, x, z, 1, 1, 0.1);
    const frame = { width: 0.5, elevation: 0.1 };
    beforeEach(() => store({ ceilingAreas: [C('c1', 2, 2), C('c2', 4, 2), C('c3', 6, 2)] }));
    const ids = () => written().ceilingAreas.map((a: { id: string }) => a.id);

    it('no ceilingFrame key (old phone): one item replaces stored[0]; [] deletes only the first', async () => {
      await service.update('owner', 'room', { ceilingAreas: [{ ...C('c1', 2, 2), elevation: 0.15 }] });
      expect(written().ceilingAreas.map((a: { id: string; elevation: number }) => [a.id, a.elevation])).toEqual([['c1', 0.15], ['c2', 0.1], ['c3', 0.1]]);
      await service.update('owner', 'room', { ceilingAreas: [] });
      expect(ids()).toEqual(['c2', 'c3']);
    });

    it('ceilingFrame object (old web frame mode sends ceilingAreas: []): every stored area is kept and the frame is updated', async () => {
      await service.update('owner', 'room', { ceilingAreas: [], ceilingFrame: frame });
      expect(ids()).toEqual(['c1', 'c2', 'c3']);
      expect(written().ceilingFrame).toEqual(frame);
    });

    it('ceilingFrame null while a frame is stored (old web removed the frame): stored areas kept entirely', async () => {
      store({ ceilingAreas: [C('c1', 2, 2), C('c2', 4, 2), C('c3', 6, 2)], ceilingFrame: frame });
      await service.update('owner', 'room', { ceilingAreas: [], ceilingFrame: null });
      expect(ids()).toEqual(['c1', 'c2', 'c3']);
      expect(written().ceilingFrame).toBeUndefined();
    });

    it('ceilingFrame null and no stored frame (old web, area mode): the payload replaces stored[0]', async () => {
      await service.update('owner', 'room', { ceilingAreas: [], ceilingFrame: null });
      expect(ids()).toEqual(['c2', 'c3']);
    });

    it('a room with at most one area behaves as today: an old web in frame mode with [] DELETES the area', async () => {
      store({ ceilingAreas: [C('c1', 2, 2)] });
      await service.update('owner', 'room', { ceilingAreas: [], ceilingFrame: frame });
      expect(written().ceilingAreas).toEqual([]);
    });

    it('ceilingFrame null with a stored frame and a NON-empty payload: the item replaces its stored area in place, the frame is removed', async () => {
      store({ ceilingAreas: [C('c1', 2, 2), C('c2', 4, 2), C('c3', 6, 2)], ceilingFrame: frame });
      await service.update('owner', 'room', { ceilingAreas: [{ ...C('c2', 4, 2), elevation: 0.2 }], ceilingFrame: null });
      expect(written().ceilingAreas.map((a: { id: string; elevation: number }) => [a.id, a.elevation])).toEqual([['c1', 0.1], ['c2', 0.2], ['c3', 0.1]]);
      expect(written().ceilingFrame).toBeUndefined();
    });

    it('more than one item is the full list', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await service.update('owner', 'room', { ceilingAreas: [C('x', 1, 1), C('y', 3, 1)] });
      expect(ids()).toEqual(['x', 'y']);
      warn.mockRestore();
    });

    it('the transition guard still runs: a kept or replaced area without the key keeps its slope', async () => {
      const slope = { kind: 'CHAMFER', run: 0.3 };
      store({ ceilingAreas: [{ ...C('c1', 2, 2), transition: slope }, C('c2', 4, 2)] });
      await service.update('owner', 'room', { ceilingAreas: [C('c1', 2, 2)] });
      expect(byId(written().ceilingAreas, 'c1').transition).toEqual(slope);
    });
  });

  describe('0 and 1 area rooms (regression): nothing changes', () => {
    it('the payload is the list, no new keys are written, the marker is never stored', async () => {
      store({ raisedAreas: [A] });
      await service.update('owner', 'room', { raisedAreas: [rect('A', 0.5, 0.5, 1, 1, 0.12), rect('B', 3, 3)] });
      expect(JSON.stringify(written().raisedAreas)).toBe(
        JSON.stringify([rect('A', 0.5, 0.5, 1, 1, 0.12), rect('B', 3, 3)]),
      );
      await service.update('owner', 'room', { raisedAreas: [] });
      expect(written().raisedAreas).toEqual([]);
      store();
      await service.update('owner', 'room', { raisedAreas: [A] });
      expect(JSON.stringify(written().raisedAreas)).toBe(JSON.stringify([A]));
      expect(JSON.stringify(written())).not.toContain('shapes');
    });

    it('a one-area stale rectangle for a stored free ceiling polygon still replaces the polygon (the LV-5c behaviour)', async () => {
      store({ ceilingAreas: [{ id: 'f', x: 2, z: 2, width: 2, depth: 2, elevation: 0.1, polygon: [[2, 2], [4, 2], [2, 4]] }] });
      await service.update('owner', 'room', { ceilingAreas: [{ id: 'f', x: 2, z: 2, width: 2, depth: 2, elevation: 0.1 }] });
      expect(written().ceilingAreas[0]).not.toHaveProperty('polygon');
    });
  });
});

describe('LV-8a: duplicate ids and the capture routes', () => {
  it('two areas with one id are refused with AREA_ID_DUPLICATE (raised and ceiling)', async () => {
    const r = await rejection(service.update('owner', 'room', { raisedAreas: [A, { ...TRI, id: 'A' }], shapes: 2, baseUpdatedAt: baseUpdatedAt() }));
    expect(r.response).toMatchObject({ code: 'RAISED_AREA_INVALID', details: [expect.objectContaining({ code: 'AREA_ID_DUPLICATE' })] });
    const c = await rejection(service.update('owner', 'room', { ceilingAreas: [rect('x', 1, 1), rect('x', 4, 4)], shapes: 2, baseUpdatedAt: baseUpdatedAt() }));
    expect(c.response).toMatchObject({ code: 'CEILING_AREA_INVALID', details: [expect.objectContaining({ code: 'AREA_ID_DUPLICATE' })] });
  });

  const capture = (extra: Record<string, unknown>) =>
    service.createCapture('owner', { name: 'scan', consent: true, consentVersion: 3, floorPolygon: floor, ceilingHeight: 3, openings: [], capturedObjects: [], ...extra } as never);
  it('a capture carries at most one raised and one ceiling area, without holes, preset or group (CAPTURE_AREAS_UNSUPPORTED); editor routes keep 32/64', async () => {
    tx.userConsent.findMany.mockResolvedValue([]);
    for (const extra of [
      { raisedAreas: [A, TRI] },
      { ceilingAreas: [rect('c1', 2, 2), rect('c2', 4, 2)] },
      { raisedAreas: [RING] },
      { raisedAreas: [{ ...A, preset: RING.preset, groupId: 'g' }] },
      { ceilingAreas: [{ ...rect('c1', 2, 2), groupId: 'g' }] },
    ]) {
      const refused = await rejection(capture(extra));
      expect(refused.status).toBe(400);
      expect(refused.response.code).toBe('CAPTURE_AREAS_UNSUPPORTED');
    }
    expect(tx.room.create).not.toHaveBeenCalled();
  });
});

describe('LV-8a: the marked path (shapes >= 2)', () => {
  beforeEach(() => store({ raisedAreas: [A, RING, TRI], ceilingAreas: [rect('c1', 2, 2), rect('c2', 4, 2)], ceilingFrame: { width: 0.5, elevation: 0.1 } }));

  it('the payload is the FULL list: it may shrink the list to one item or empty it', async () => {
    await service.update('owner', 'room', { raisedAreas: [rect('A', 0.5, 0.5)], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(written().raisedAreas.map((a: { id: string }) => a.id)).toEqual(['A']);
    await service.update('owner', 'room', { ceilingAreas: [], ceilingFrame: { width: 0.5, elevation: 0.1 }, shapes: 3, baseUpdatedAt: baseUpdatedAt() });
    expect(written().ceilingAreas).toEqual([]);
  });

  it('no key-restore: a ring sent as a rectangle becomes a rectangle', async () => {
    await service.update('owner', 'room', { raisedAreas: [{ id: 'RING', x: 3, z: 3, width: 3, depth: 3, elevation: 0.2 }], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(written().raisedAreas).toEqual([expect.not.objectContaining({ polygon: expect.anything() })]);
    expect(written().raisedAreas[0]).not.toHaveProperty('holes');
  });

  it('groupId: null / preset: null detach (stripped); split: null still keeps the outline of a stored area without a split', async () => {
    await service.update('owner', 'room', {
      raisedAreas: [A, { ...RING, groupId: null, preset: null, split: null }, TRI],
      shapes: 2,
      baseUpdatedAt: baseUpdatedAt(),
    });
    const ring = byId(written().raisedAreas, 'RING');
    expect(ring).not.toHaveProperty('groupId');
    expect(ring).not.toHaveProperty('preset');
    expect(ring.polygon).toEqual(RING.polygon);
    expect(ring.holes).toHaveLength(1);
  });

  it('a marked list needs baseUpdatedAt: 400 BASE_REQUIRED (nothing is read or written)', async () => {
    const refused = await rejection(service.update('owner', 'room', { raisedAreas: [A], shapes: 2 }));
    expect(refused.status).toBe(400);
    expect(refused.response.code).toBe('BASE_REQUIRED');
    const ceiling = await rejection(service.update('owner', 'room', { ceilingAreas: [], shapes: 2 }));
    expect(ceiling.response.code).toBe('BASE_REQUIRED');
    expect(tx.room.updateMany).not.toHaveBeenCalled();
    // after the ownership lookup: another user's room answers 404 first
    tx.room.findFirst.mockResolvedValue(null);
    expect((await rejection(service.update('owner', 'room', { raisedAreas: [A], shapes: 2 }))).response.code).toBe('NOT_FOUND');
  });

  it('a stale baseUpdatedAt is the existing 409 ROOM_CHANGED', async () => {
    const refused = await rejection(service.update('owner', 'room', { raisedAreas: [A], shapes: 2, baseUpdatedAt: '2025-01-01T00:00:00.000Z' }));
    expect(refused.status).toBe(409);
    expect(refused.response.code).toBe('ROOM_CHANGED');
  });

  it('{ name, shapes } is a rename (the marker is in the fast path and carries no list)', async () => {
    tx.room.updateMany.mockResolvedValue({ count: 1 });
    await service.update('owner', 'room', { name: 'renamed', shapes: 2 });
    expect(tx.room.updateMany.mock.calls[0]?.[0].data).toEqual({ name: 'renamed' });
    // Review 2 item 6: the rename itself is a home write (one transaction with the home lock); it still writes nothing but the name.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(homes.afterRoomDocument).not.toHaveBeenCalled();
  });

  it('shapes is never stored in the document or written to the row', async () => {
    await service.update('owner', 'room', { raisedAreas: [A], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(JSON.stringify(writtenData())).not.toContain('shapes');
  });
});

describe('LV-8a §10: re-anchoring the new carriers', () => {
  const origin = [10, 20];
  const move = (poly: number[][]) => poly.map(([x, z]) => [x! + origin[0]!, z! + origin[1]!]);
  const moveLine = (l: { a: number[]; b: number[]; side: number }) => ({ ...l, a: move([l.a])[0], b: move([l.b])[0] });
  const newFloor = move(floor) as [number, number][];
  const at = (a: Record<string, unknown>) => ({ ...a, x: (a.x as number) + origin[0]!, z: (a.z as number) + origin[1]! });
  const TILE = { id: 'T', x: 1, z: 1, width: 2, depth: 2, elevation: 0.1 };
  const ringShift = {
    ...RING,
    polygon: move(RING.polygon),
    holes: RING.holes.map(move),
    preset: { ...RING.preset, params: { ...RING.preset.params, anchor: [3 + origin[0]!, 3 + origin[1]!] } },
  };
  const bandShift = { ...at(BAND), polygon: move(BAND.polygon), bandSplit: { first: moveLine(BAND.bandSplit.first), second: moveLine(BAND.bandSplit.second) } };

  it('a PATCH at a non-zero origin (areas in the new polygon frame) stores every carrier relative to the new minimum corner', async () => {
    await service.update('owner', 'room', {
      floorPolygon: newFloor,
      raisedAreas: [at(A), at(ringShift), bandShift],
      ceilingAreas: [{ ...at(TILE), groupId: 'cg', preset: { kind: 'GRID_X', params: { anchor: [11, 21], gap: 0.1 } } }, { ...bandShift, id: 'CB' }],
      shapes: 2,
      baseUpdatedAt: baseUpdatedAt(),
    });
    const doc = written();
    const ring = byId(doc.raisedAreas, 'RING');
    expect(ring).toMatchObject({ x: 3, z: 3 });
    expect(ring.polygon).toEqual(RING.polygon);
    expect(ring.holes[0]).toHaveLength(4);
    expect(Math.min(...ring.holes[0].map((p: number[]) => p[0]!))).toBe(4);
    expect(ring.preset.params).toEqual({ n: 2, anchor: [3, 3] });
    expect(ring.groupId).toBe('g1');
    const band = byId(doc.raisedAreas, 'BAND');
    expect(band.bandSplit).toEqual(BAND.bandSplit);
    expect(band).toMatchObject({ x: 7, z: 0, width: 2, depth: SIZE });
    const tile = byId(doc.ceilingAreas, 'T');
    expect(tile.preset.params).toEqual({ anchor: [1, 1], gap: 0.1 });
    expect(byId(doc.ceilingAreas, 'CB').bandSplit).toEqual(BAND.bandSplit);
  });

  it('a PATCH with only floorPolygon translated keeps every carrier identical (shiftIntoNewFrame and back)', async () => {
    store({ raisedAreas: [A, RING, BAND], ceilingAreas: [{ ...rect('T', 1, 1, 2, 2), preset: { kind: 'GRID_X', params: { anchor: [1, 1] } }, groupId: 'cg' }] });
    await service.update('owner', 'room', { floorPolygon: newFloor });
    const doc = written();
    expect(byId(doc.raisedAreas, 'RING')).toMatchObject({ polygon: RING.polygon, groupId: 'g1', preset: RING.preset });
    expect(byId(doc.raisedAreas, 'RING').holes).toHaveLength(1);
    expect(byId(doc.raisedAreas, 'BAND').bandSplit).toEqual(BAND.bandSplit);
    expect(byId(doc.ceilingAreas, 'T').preset.params.anchor).toEqual([1, 1]);
  });

  it('the server derives a band polygon from its lines (the client polygon is replaced) and accepts a client polygon rounded to cm', async () => {
    const wobbly = { ...BAND, polygon: [[7.004, 0], [8.996, 0], [8.996, SIZE], [7.004, SIZE]] };
    await service.update('owner', 'room', { raisedAreas: [A, wobbly], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(sortedPolygon(byId(written().raisedAreas, 'BAND').polygon)).toEqual(sortedPolygon(BAND.polygon));
    const wrong = { ...BAND, polygon: [[1, 1], [2, 1], [2, 2], [1, 2]], x: 1, z: 1, width: 1, depth: 1 };
    await service.update('owner', 'room', { raisedAreas: [A, wrong], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(byId(written().raisedAreas, 'BAND')).toMatchObject({ x: 7, z: 0, width: 2, depth: SIZE });
  });

  it('a band whose lines no longer cut after a wall edit keeps its lines and fails as RAISED_BAND_INVALID', async () => {
    store({ raisedAreas: [A, BAND] });
    const refused = await rejection(service.update('owner', 'room', { floorPolygon: [[0, 0], [5, 0], [5, SIZE], [0, SIZE]] }));
    expect(refused.response.code).toBe('RAISED_AREA_INVALID');
    expect(refused.response.details).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'RAISED_BAND_INVALID' })]));
  });

  it('holes are normalised to clockwise whichever winding the client used', async () => {
    const ccw = square(4, 4, 1); // counter-clockwise
    await service.update('owner', 'room', { raisedAreas: [{ ...RING, holes: [ccw] }], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    const signed = (p: number[][]) => p.reduce((s, [x, z], i) => s + (p[(i + 1) % p.length]![0]! - x!) * (p[(i + 1) % p.length]![1]! + z!), 0);
    expect(signed(written().raisedAreas[0].holes[0])).toBeGreaterThan(0); // clockwise
  });

  it('ceiling holes are refused (CEILING_HOLES_UNSUPPORTED until 8d)', async () => {
    const refused = await rejection(
      service.update('owner', 'room', { ceilingAreas: [{ ...RING, holes: [square(4, 4, 1)] }], shapes: 2, baseUpdatedAt: baseUpdatedAt() }),
    );
    expect(refused.response.details).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'CEILING_HOLES_UNSUPPORTED' })]));
  });

  it('a preset anchor moves only when it is a point; other parameters and a non-point anchor stay', async () => {
    await service.update('owner', 'room', {
      floorPolygon: newFloor,
      ceilingAreas: [{ ...at(TILE), groupId: 'cg', preset: { kind: 'GRID_X', params: { anchor: 'center', gap: 0.1 } } }],
      shapes: 2,
      baseUpdatedAt: baseUpdatedAt(),
    });
    expect(written().ceilingAreas[0].preset.params).toEqual({ anchor: 'center', gap: 0.1 });
    await service.update('owner', 'room', {
      floorPolygon: newFloor,
      ceilingAreas: [{ ...at(TILE), groupId: 'cg', preset: { kind: 'GRID_X', params: { anchor: [11.5, 21.5], gap: 0.1 } } }],
      shapes: 2,
      baseUpdatedAt: baseUpdatedAt(),
    });
    expect(written().ceilingAreas[0].preset.params).toEqual({ anchor: [1.5, 1.5], gap: 0.1 });
  });

});

function sortedPolygon(poly: number[][]) {
  return [...poly].sort((p, q) => p[0]! - q[0]! || p[1]! - q[1]!);
}

describe('LV-8a: display-only keys are not geometry', () => {
  const scanned = (doc: Record<string, unknown>) => {
    store({ ...doc, source: 'CAPTURE' }, RoomSource.CAPTURE);
    base.captureStatus = 'VALIDATED' as never;
  };

  it('a groupId / preset edit does not load the designs of the room (ceilingShapeChanged) and does not re-queue the capture check', async () => {
    scanned({ raisedAreas: [A, RING], ceilingAreas: [rect('c1', 2, 2)] });
    await service.update('owner', 'room', {
      raisedAreas: [A, { ...RING, groupId: 'other', preset: { kind: 'TEST_RING', params: { n: 5 } } }],
      ceilingAreas: [{ ...rect('c1', 2, 2), groupId: 'cg' }],
      shapes: 2,
      baseUpdatedAt: baseUpdatedAt(),
    });
    expect(byId(written().raisedAreas, 'RING').groupId).toBe('other');
    expect(tx.design.findMany).not.toHaveBeenCalled();
    expect(writtenData()).not.toHaveProperty('captureStatus');
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('a geometry change (elevation) does both', async () => {
    scanned({ raisedAreas: [A, RING] });
    await service.update('owner', 'room', { raisedAreas: [A, { ...RING, elevation: 0.25 }], shapes: 2, baseUpdatedAt: baseUpdatedAt() });
    expect(tx.design.findMany).toHaveBeenCalled();
    expect(writtenData()).toMatchObject({ captureStatus: 'PENDING' });
  });
});

/**
 * LV-8b step 2 (spec §5, §7): ceiling rings (a dropped area with `holes`) and the `shapes: 3` marker. Mocked Prisma, no database.
 */
describe('LV-8b: ceiling rings and the shapes: 3 marker', () => {
  // A ring ceiling: outline 3 x 3 m at (3, 3), a 1 m hole at (4, 4), stored clockwise.
  const CRING = { id: 'CR', x: 3, z: 3, width: 3, depth: 3, elevation: 0.3, polygon: square(3, 3, 3), holes: [square(4, 4, 1).reverse()] };
  const holeSigned = (p: number[][]) => p.reduce((s, [x, z], i) => s + (p[(i + 1) % p.length]![0]! - x!) * (p[(i + 1) % p.length]![1]! + z!), 0);
  const patch = (ceilingAreas: unknown[], shapes?: number) =>
    service.update('owner', 'room', { ceilingAreas, ...(shapes === undefined ? {} : { shapes }), baseUpdatedAt: baseUpdatedAt() });

  it('shapes: 3 stores a ceiling ring, holes normalised to clockwise whichever winding the client used (round-trip)', async () => {
    await patch([{ ...CRING, holes: [square(4, 4, 1)] }], 3); // counter-clockwise input
    const stored = byId(written().ceilingAreas, 'CR');
    expect(stored.holes).toHaveLength(1);
    expect(holeSigned(stored.holes[0])).toBeGreaterThan(0); // clockwise
    expect(stored.polygon).toEqual(CRING.polygon);
    // the stored ring comes back unchanged through a second marked PATCH
    store({ ceilingAreas: [CRING] });
    await patch([CRING], 3);
    expect(byId(written().ceilingAreas, 'CR').holes).toEqual(stored.holes);
  });

  it('shapes: 3 shifts the holes with a non-zero origin (a PATCH with a translated floorPolygon and the areas in the new frame)', async () => {
    const o = [10, 20];
    const move = (poly: number[][]) => poly.map(([x, z]) => [x! + o[0]!, z! + o[1]!]);
    await service.update('owner', 'room', {
      floorPolygon: move(floor) as [number, number][],
      ceilingAreas: [{ ...CRING, x: 3 + o[0]!, z: 3 + o[1]!, polygon: move(CRING.polygon), holes: CRING.holes.map(move) }],
      shapes: 3,
      baseUpdatedAt: baseUpdatedAt(),
    });
    const ring = byId(written().ceilingAreas, 'CR');
    expect(ring).toMatchObject({ x: 3, z: 3 });
    expect(Math.min(...ring.holes[0].map((p: number[]) => p[0]!))).toBe(4);
    expect(Math.min(...ring.holes[0].map((p: number[]) => p[1]!))).toBe(4);
    // only the floorPolygon translated: the stored ring keeps its holes
    store({ ceilingAreas: [CRING] });
    await service.update('owner', 'room', { floorPolygon: move(floor) as [number, number][] });
    expect(byId(written().ceilingAreas, 'CR').holes).toHaveLength(1);
  });

  it('shapes: 2 (an 8a client) and no marker cannot create a ring: 400 CEILING_HOLES_UNSUPPORTED; shapes: 3 can', async () => {
    for (const shapes of [2, undefined]) {
      const refused = await rejection(patch([CRING], shapes));
      expect(refused.status).toBe(400);
      expect(refused.response.code).toBe('CEILING_AREA_INVALID');
      expect(refused.response.details).toEqual([expect.objectContaining({ code: 'CEILING_HOLES_UNSUPPORTED', areaId: 'CR' })]);
    }
    await patch([CRING], 3);
    expect(byId(written().ceilingAreas, 'CR').holes).toHaveLength(1);
  });

  describe('a stored ring and a client below shapes: 3', () => {
    beforeEach(() => store({ ceilingAreas: [CRING] }));

    it('shapes: 2, unchanged geometry sent without holes: the holes are restored by id', async () => {
      await patch([{ id: 'CR', x: 3, z: 3, width: 3, depth: 3, elevation: 0.35, polygon: square(3, 3, 3) }], 2);
      const ring = byId(written().ceilingAreas, 'CR');
      expect(ring.elevation).toBe(0.35); // the payload's elevation wins
      expect(ring.holes).toHaveLength(1);
    });

    it('shapes: 2, the ring re-sent as its bounding rectangle: polygon and holes are restored', async () => {
      await patch([{ id: 'CR', x: 3, z: 3, width: 3, depth: 3, elevation: 0.3 }], 2);
      expect(byId(written().ceilingAreas, 'CR')).toMatchObject({ polygon: square(3, 3, 3) });
      expect(byId(written().ceilingAreas, 'CR').holes).toHaveLength(1);
    });

    it('shapes: 2, unchanged geometry sent WITH its holes (an 8a draft row): kept', async () => {
      await patch([{ ...CRING, holes: [square(4, 4, 1)], elevation: 0.2 }], 2);
      expect(byId(written().ceilingAreas, 'CR')).toMatchObject({ elevation: 0.2 });
      expect(byId(written().ceilingAreas, 'CR').holes).toHaveLength(1);
    });

    it('shapes: 2, a changed outline drops the holes (a user edit); changed holes are refused', async () => {
      const grown = { id: 'CR', x: 3, z: 3, width: 3.5, depth: 3, elevation: 0.3, polygon: [[3, 3], [6.5, 3], [6.5, 6], [3, 6]] };
      await patch([grown], 2);
      expect(byId(written().ceilingAreas, 'CR').holes).toBeUndefined();
      const refused = await rejection(patch([{ ...CRING, holes: [square(4.2, 4.2, 1)] }], 2));
      expect(refused.response.details).toEqual([expect.objectContaining({ code: 'CEILING_HOLES_UNSUPPORTED' })]);
    });

    it('unmarked: a rectangle-equal re-send restores the ring (old behaviour); a changed rectangle replaces it without holes', async () => {
      await service.update('owner', 'room', { ceilingAreas: [{ id: 'CR', x: 3, z: 3, width: 3, depth: 3, elevation: 0.3 }] });
      expect(byId(written().ceilingAreas, 'CR').holes).toHaveLength(1);
      await service.update('owner', 'room', { ceilingAreas: [{ id: 'CR', x: 3, z: 3, width: 2, depth: 2, elevation: 0.3 }] });
      expect(byId(written().ceilingAreas, 'CR').holes).toBeUndefined();
    });

    it('shapes: 3 may remove the ring or its holes (the payload is the list)', async () => {
      await patch([{ id: 'CR', x: 3, z: 3, width: 3, depth: 3, elevation: 0.3, polygon: square(3, 3, 3) }], 3);
      expect(byId(written().ceilingAreas, 'CR').holes).toBeUndefined();
    });
  });

  it('a ring that breaks a hole rule is CEILING_HOLE_INVALID (a hole 1 cm from the outline), a ring with a split is CEILING_SHAPE_CONFLICT', async () => {
    const outer = await rejection(patch([{ ...CRING, holes: [[[3.01, 4], [4, 4], [4, 5], [3.01, 5]]] }], 3));
    expect(outer.response.details).toEqual([expect.objectContaining({ code: 'CEILING_HOLE_INVALID' })]);
    const conflict = await rejection(patch([{ ...CRING, split: { a: [4.5, 3], b: [4.5, 6], side: 1 } }], 3));
    expect(conflict.response.details).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'CEILING_SHAPE_CONFLICT' })]));
  });

  it('the vertex budget counts ceiling holes as sent, before any derive', async () => {
    const circle = (n: number, i: number) => Array.from({ length: n }, (_, k) => [i + Math.cos(k), Math.sin(k)]);
    const heavy = Array.from({ length: 64 }, (_, i) => ({ id: `p${i}`, x: 0, z: 0, width: 1, depth: 1, elevation: 0.1, polygon: circle(32, i), ...(i === 0 ? { holes: [circle(3, 0)] } : {}) }));
    const refused = await rejection(patch(heavy, 3));
    expect(refused.response.message).toMatch(/2051 corners in total; at most 2048/);
  });

  it('ceilingShapeChanged: a hole edit loads the designs (and re-queues a scanned room), a groupId edit does not', async () => {
    store({ ceilingAreas: [CRING], source: 'CAPTURE' }, RoomSource.CAPTURE);
    base.captureStatus = 'VALIDATED' as never;
    await patch([{ ...CRING, groupId: 'cg' }], 3);
    expect(tx.design.findMany).not.toHaveBeenCalled();
    await patch([{ ...CRING, holes: [square(4, 4, 1.2).reverse()] }], 3);
    expect(tx.design.findMany).toHaveBeenCalled();
    expect(writtenData()).toMatchObject({ captureStatus: 'PENDING' });
  });

  it('malformed holes (1, [null], [[null]]) answer 400, never 500, marked and unmarked, on raised and ceiling lists', async () => {
    store({ raisedAreas: [RING], ceilingAreas: [CRING] });
    for (const holes of [[1], [null], [[null]]]) {
      for (const shapes of [undefined, 2, 3]) {
        const c = await rejection(patch([{ ...CRING, holes }], shapes));
        expect(c.status).toBe(400);
        const r = await rejection(
          service.update('owner', 'room', { raisedAreas: [{ ...RING, holes }], ...(shapes === undefined ? {} : { shapes }), baseUpdatedAt: baseUpdatedAt() }),
        );
        expect(r.status).toBe(400);
      }
    }
  });
});

/**
 * LV-3s provenance (`origin`) on areas and the ceiling frame.
 */
describe('LV-3s: provenance (`origin`) on areas and the ceiling frame', () => {
  const ORIGIN = { source: 'SCAN', confidence: 'MEDIUM', scanElevation: 0.304, analysis: 'lv2-1' };
  const SCAN_A = { ...rect('A', 0.5, 0.5, 1.003, 1.004, 0.304), origin: ORIGIN };
  const SPLIT_C = {
    id: 'S', x: 0, z: 0, width: 10, depth: 4, elevation: 0.2,
    split: { a: [0, 4], b: [10, 4], side: -1 }, origin: { source: 'SCAN', analysis: 'lv2-1' },
  };
  const FRAME = { width: 0.4, elevation: 0.15, origin: { source: 'SCAN', scanElevation: 0.151, analysis: 'lv2-1' } };
  const patch = (dto: Record<string, unknown>, marked = true) =>
    service.update('owner', 'room', { ...dto, ...(marked ? { shapes: 2 } : {}), baseUpdatedAt: baseUpdatedAt() } as never);
  const stripOrigin = ({ origin: _o, ...rest }: Record<string, unknown>) => rest;
  const cm = (n: number) => Math.round(n * 100) / 100;
  const centimetred = (a: typeof SCAN_A) => ({ ...a, x: cm(a.x), z: cm(a.z), width: cm(a.width), depth: cm(a.depth), elevation: cm(a.elevation) });

  it('a PATCH with the geometry rounded to the centimetre (the web editor) keeps SCAN, marked and unmarked', async () => {
    store({ raisedAreas: [SCAN_A] });
    await patch({ raisedAreas: [stripOrigin(centimetred(SCAN_A))] }, true);
    expect(written().raisedAreas[0].origin).toEqual(ORIGIN);
    await patch({ raisedAreas: [stripOrigin(centimetred(SCAN_A))] }, false);
    expect(written().raisedAreas[0].origin).toEqual(ORIGIN);
  });

  it('a 1 cm change of the height, a polygon vertex, the transition or a split line turns the origin to USER and keeps the reading', async () => {
    const user = { ...ORIGIN, source: 'USER' };
    store({ raisedAreas: [SCAN_A] });
    await patch({ raisedAreas: [stripOrigin({ ...centimetred(SCAN_A), elevation: 0.31 })] });
    expect(written().raisedAreas[0].origin).toEqual(user);
    expect(written().raisedAreas[0].origin.scanElevation).toBe(0.304);

    const poly = { id: 'P', x: 1, z: 1, width: 2, depth: 2, elevation: 0.1, polygon: [[1, 1], [3, 1], [1, 3]], origin: ORIGIN };
    store({ ceilingAreas: [poly] });
    await patch({ ceilingAreas: [stripOrigin({ ...poly, polygon: [[1, 1], [3, 1], [1, 3.01]], depth: 2.01 })] });
    expect(written().ceilingAreas[0].origin).toEqual(user);

    const chamfered = { ...rect('T', 1, 1, 2, 2, 0.2), transition: { kind: 'CHAMFER', run: 0.1 }, origin: ORIGIN };
    store({ ceilingAreas: [chamfered] });
    await patch({ ceilingAreas: [stripOrigin({ ...chamfered, transition: { kind: 'CHAMFER', run: 0.11 } })] });
    expect(written().ceilingAreas[0].origin).toEqual(user);

    store({ ceilingAreas: [SPLIT_C] });
    await patch({ ceilingAreas: [stripOrigin({ ...SPLIT_C, split: { a: [0, 4.01], b: [10, 4.01], side: -1 } })] });
    expect(written().ceilingAreas[0].origin).toMatchObject({ source: 'USER', analysis: 'lv2-1' });
  });

  it('bandSplit chords and hole vertices count as geometry', async () => {
    const band = { ...BAND, origin: ORIGIN };
    store({ raisedAreas: [band] });
    await patch({ raisedAreas: [stripOrigin({ ...band, bandSplit: { ...BAND.bandSplit, second: { a: [9.02, 0], b: [9.02, SIZE], side: 1 } } })] });
    expect(written().raisedAreas[0].origin.source).toBe('USER');
    const ring = { ...RING, origin: ORIGIN };
    store({ raisedAreas: [ring] });
    await patch({ raisedAreas: [stripOrigin({ ...ring, holes: [square(4, 4, 1).reverse()] })] }); // same hole
    expect(written().raisedAreas[0].origin.source).toBe('SCAN');
    await patch({ raisedAreas: [stripOrigin({ ...ring, holes: [square(4, 4, 1.05).reverse()] })] });
    expect(written().raisedAreas[0].origin.source).toBe('USER');
  });

  it('a name-only, ceiling-height-only or another-area-only change flips nothing', async () => {
    store({ raisedAreas: [SCAN_A, RING] });
    await patch({ ceilingHeight: 3.1, raisedAreas: [stripOrigin(SCAN_A), RING] });
    expect(written().raisedAreas.find((a: Area) => a.id === 'A').origin).toEqual(ORIGIN);
    await patch({ raisedAreas: [stripOrigin(SCAN_A), { ...RING, elevation: 0.25 }] });
    expect(written().raisedAreas.find((a: Area) => a.id === 'A').origin).toEqual(ORIGIN);
    await service.update('owner', 'room', { name: 'renamed' } as never);
    expect(writtenData()).not.toHaveProperty('document');
  });

  it('an unchanged frame keeps SCAN and a changed one turns USER; sending the frame without origin keeps it', async () => {
    store({ ceilingFrame: FRAME });
    await patch({ ceilingFrame: { width: 0.4, elevation: 0.15 } });
    expect(written().ceilingFrame.origin).toEqual(FRAME.origin);
    await patch({ ceilingFrame: { width: 0.41, elevation: 0.15 } });
    expect(written().ceilingFrame.origin).toEqual({ ...FRAME.origin, source: 'USER' });
    await patch({ ceilingFrame: null });
    expect(written().ceilingFrame).toBeUndefined();
  });

  it('the room frame origin moving (new polygon) is not a geometry change', async () => {
    store({ raisedAreas: [{ ...SCAN_A, x: 2, z: 2 }], ceilingFrame: FRAME });
    // the new polygon's minimum corner is (1, 1): the client sends the area in the new frame or leaves the list out
    await patch({ floorPolygon: [[1, 1], [11, 1], [11, 11], [1, 11]], raisedAreas: [stripOrigin({ ...SCAN_A, x: 3, z: 3 })] });
    expect(written().raisedAreas[0].origin).toEqual(ORIGIN);
    await patch({ floorPolygon: [[1, 1], [11, 1], [11, 11], [1, 11]] });
    expect(written().raisedAreas[0].origin).toEqual(ORIGIN);
    expect(written().ceilingFrame.origin).toEqual(FRAME.origin);
  });

  it('a client origin on PATCH is ignored: not stored for a new id, not taking over a stored one', async () => {
    store({ raisedAreas: [SCAN_A] });
    const forged = { source: 'SCAN', scanElevation: 4 };
    await patch({ raisedAreas: [{ ...stripOrigin(centimetred(SCAN_A)), origin: forged }, { ...rect('N', 5, 5), origin: forged }] });
    expect(written().raisedAreas[0].origin).toEqual(ORIGIN);
    expect(byId(written().raisedAreas, 'N')).not.toHaveProperty('origin');
    store({ raisedAreas: [A], ceilingFrame: { width: 0.4, elevation: 0.15 } });
    await patch({ raisedAreas: [{ ...A, origin: forged }], ceilingFrame: { width: 0.4, elevation: 0.15, origin: forged } }, false);
    expect(written().raisedAreas[0]).not.toHaveProperty('origin');
    expect(written().ceilingFrame).not.toHaveProperty('origin');
  });

  it('a new id has no origin; deleting and re-adding an area loses it', async () => {
    store({ raisedAreas: [SCAN_A] });
    await patch({ raisedAreas: [stripOrigin({ ...SCAN_A, id: 'A2' })] });
    expect(written().raisedAreas[0]).not.toHaveProperty('origin');
    await patch({ raisedAreas: [] });
    expect(written().raisedAreas).toEqual([]);
    store({ raisedAreas: [SCAN_A] });
    await patch({ raisedAreas: [] });
    store({ raisedAreas: [] });
    await patch({ raisedAreas: [stripOrigin(SCAN_A)] });
    expect(written().raisedAreas[0]).not.toHaveProperty('origin');
  });

  it('an old client that drops `split` (the guard restores it) and one that re-sends a ring as its rectangle change nothing', async () => {
    store({ ceilingAreas: [SPLIT_C, { ...rect('c2', 1, 6, 1, 1), origin: ORIGIN }] });
    // unmarked, several stored: the one item replaces SPLIT_C in place, sent as the rounded rectangle without the split
    await patch({ ceilingAreas: [{ id: 'S', x: 0, z: 0, width: 10, depth: 4, elevation: 0.2 }] }, false);
    const s = byId(written().ceilingAreas, 'S');
    expect(s.split).toBeDefined();
    expect(s.origin).toEqual(SPLIT_C.origin);
    const ring = { ...RING, origin: ORIGIN };
    store({ raisedAreas: [ring, A] });
    await patch({ raisedAreas: [{ id: 'RING', x: 3, z: 3, width: 3, depth: 3, elevation: 0.2 }] }, false);
    expect(byId(written().raisedAreas, 'RING').origin).toEqual(ORIGIN);
    expect(byId(written().raisedAreas, 'RING').holes).toBeDefined();
  });

  it('create routes ignore a client origin; capture routes keep it (SCAN or USER) and accept a ceilingFrame', async () => {
    tx.room.create.mockImplementation(async ({ data }) => ({ ...base, ...data }));
    tx.userConsent.findMany.mockResolvedValue([]);
    const forged = { source: 'SCAN', analysis: 'lv2-1' };
    await service.createRect('owner', {
      name: 'r', width: 4, depth: 4, ceilingHeight: 2.6,
      raisedAreas: [{ ...rect('A', 0.5, 0.5), origin: forged }], ceilingAreas: [{ ...rect('c', 2, 2), origin: forged }], ceilingFrame: { width: 0.3, elevation: 0.1, origin: forged },
    } as never);
    const doc = () => tx.room.create.mock.calls.at(-1)?.[0].data.document;
    expect(doc().raisedAreas[0]).not.toHaveProperty('origin');
    expect(doc().ceilingAreas[0]).not.toHaveProperty('origin');
    expect(doc().ceilingFrame).not.toHaveProperty('origin');

    const capture = (extra: Record<string, unknown>) =>
      service.createCapture('owner', { name: 'scan', consent: true, consentVersion: 3, floorPolygon: floor, ceilingHeight: 3, openings: [], capturedObjects: [], ...extra } as never);
    await capture({ raisedAreas: [{ ...rect('A', 0.5, 0.5), origin: ORIGIN }], ceilingAreas: [{ ...rect('c', 2, 2), origin: { source: 'USER', scanElevation: 0.2 } }] });
    expect(doc().raisedAreas[0].origin).toEqual(ORIGIN);
    expect(doc().ceilingAreas[0].origin).toEqual({ source: 'USER', scanElevation: 0.2 });
    await capture({ ceilingFrame: FRAME });
    expect(doc().ceilingFrame).toMatchObject({ width: 0.4, origin: FRAME.origin });
    // validated: a bad origin is refused like any bad area
    const bad = await rejection(capture({ raisedAreas: [{ ...rect('A', 0.5, 0.5), origin: { source: 'SCAN', scanElevation: 9 } }] }));
    expect(bad.response.code).toBe('RAISED_AREA_INVALID');
    const badAnalysis = await rejection(capture({ ceilingFrame: { width: 0.4, elevation: 0.1, origin: { source: 'SCAN', analysis: 'Bad Value' } } }));
    expect(badAnalysis.response.code).toBe('CEILING_AREA_INVALID');
  });

  it('copyDocument drops origin from the areas and the frame', async () => {
    tx.room.create.mockImplementation(async ({ data }) => ({ ...base, ...data }));
    store({ raisedAreas: [SCAN_A], ceilingAreas: [SPLIT_C], ceilingFrame: FRAME });
    await service.copyDocument(tx as never, 'owner', base as never, new Map());
    const copy = tx.room.create.mock.calls.at(-1)?.[0].data.document;
    expect(copy.raisedAreas[0]).not.toHaveProperty('origin');
    expect(copy.ceilingAreas[0]).not.toHaveProperty('origin');
    expect(copy.ceilingFrame).not.toHaveProperty('origin');
    expect(copy.raisedAreas[0].elevation).toBe(0.304);
  });

  it('malformed holes or numbers on a stored scanned area are a 400, never a 500 (marked and unmarked)', async () => {
    const ring = { ...RING, origin: ORIGIN };
    for (const holes of [[1], [[null]], 'x']) {
      for (const marked of [true, false]) {
        store({ raisedAreas: [ring, A] });
        const refused = await rejection(patch({ raisedAreas: [stripOrigin({ ...ring, holes })] }, marked));
        expect(refused.status).toBe(400);
      }
    }
    store({ ceilingAreas: [{ ...rect('c', 2, 2), origin: ORIGIN }] });
    expect((await rejection(patch({ ceilingAreas: [{ ...rect('c', 2, 2), holes: [1] }] }))).status).toBe(400);
    store({ ceilingFrame: FRAME });
    expect((await rejection(patch({ ceilingFrame: { width: 'x', elevation: 0.15, transition: 5 } }))).status).toBe(400);
  });

  it('values 0.2 mm apart across a centimetre rounding boundary are not an edit', async () => {
    store({ raisedAreas: [{ ...SCAN_A, x: 1.2349 }] });
    await patch({ raisedAreas: [stripOrigin({ ...SCAN_A, x: 1.2351 })] });
    expect(written().raisedAreas[0].origin.source).toBe('SCAN');
  });

  it('a new polygon frame with a restored split (unmarked) keeps origin', async () => {
    store({ ceilingAreas: [SPLIT_C, { ...rect('c2', 1, 6, 1, 1), origin: ORIGIN }] });
    await patch({
      floorPolygon: [[1, 1], [11, 1], [11, 11], [1, 11]],
      ceilingAreas: [{ id: 'S', x: 1, z: 1, width: 10, depth: 4, elevation: 0.2 }],
    }, false);
    expect(byId(written().ceilingAreas, 'S').split).toBeDefined();
    expect(byId(written().ceilingAreas, 'S').origin).toEqual(SPLIT_C.origin);
  });

  it('a capture with a frame and a ceiling area is refused', async () => {
    tx.userConsent.findMany.mockResolvedValue([]);
    const refused = await rejection(service.createCapture('owner', { name: 's', consent: true, consentVersion: 3, floorPolygon: floor, ceilingHeight: 3, openings: [], capturedObjects: [], ceilingAreas: [rect('c', 2, 2)], ceilingFrame: FRAME } as never));
    expect(refused.response.code).toBe('CAPTURE_AREAS_UNSUPPORTED');
  });
});
