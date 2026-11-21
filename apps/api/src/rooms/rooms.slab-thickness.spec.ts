import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomsService } from './rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';
import { CapabilityClass, RoomSource, type Room } from '../generated/prisma/client';
import { DesignsService } from './designs.service';
import { ObjectCropsService } from '../capture/object-crops.service';
import { CaptureRoomDto, CreateRectRoomDto, UpdateRoomDto } from './dto/room.dto';
import { toPublicRoom } from '../sharing/sharing.views';
import {
  captureAreaIssue,
  keepStoredCeilingThickness,
  keepStoredFrameThickness,
  sameAreaGeometry,
  sameFrameGeometry,
  stripNullThickness,
} from './room-area-guards';

/**
 * LV-8d-3 (8d-3a): the slab `thickness` on the API: the stale-client guards (markers absent, 4 and 5), `null` clears, the origin flip
 * on a thickness-only change, the capture refusal, the typed 400, the share view and Swagger. Mocked Prisma, no database.
 */
const floor = [[0, 0], [8, 0], [8, 6], [0, 6]];
const baseDoc = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: floor, ceilingHeight: 3 };
const ORIGIN = { source: 'SCAN', confidence: 'MEDIUM', analysis: 'lv2-1' };
const CLOUD = { id: 'cloud', x: 3, z: 2, width: 2, depth: 1.5, elevation: 0.3, thickness: 0.05 };
const COVE = [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }];
const COVE_FRAME = { width: 0.57, elevation: 0.2, profile: COVE, origin: ORIGIN };
const { thickness: _t, ...CLOUD_SOLID } = CLOUD;
const SOLID_COVE = COVE.map(({ run, drop }) => ({ run, drop }));

describe('the pure guards', () => {
  const stored = [CLOUD, { id: 'solid', x: 6, z: 4, width: 1, depth: 1, elevation: 0.2 }];
  it('keepStoredCeilingThickness: below shapes 5 an area without the key keeps the stored thickness by id', () => {
    for (const shapes of [undefined, 2, 4]) {
      expect(keepStoredCeilingThickness([CLOUD_SOLID], stored, shapes)).toEqual([{ ...CLOUD_SOLID, thickness: 0.05 }]);
      // a solid stored area, an unknown id and a non-object are left alone
      expect(keepStoredCeilingThickness([{ id: 'solid', x: 6 }, { id: 'new' }, 7], stored, shapes)).toEqual([{ id: 'solid', x: 6 }, { id: 'new' }, 7]);
    }
  });
  it('a marked client (shapes 5) that omits the key means solid; any sent key, null included, is the client speaking', () => {
    expect(keepStoredCeilingThickness([CLOUD_SOLID], stored, 5)).toEqual([CLOUD_SOLID]);
    expect(keepStoredCeilingThickness([CLOUD_SOLID], stored, 9)).toEqual([CLOUD_SOLID]);
    for (const shapes of [undefined, 4, 5]) {
      expect(keepStoredCeilingThickness([{ ...CLOUD_SOLID, thickness: null }], stored, shapes)).toEqual([{ ...CLOUD_SOLID, thickness: null }]);
      expect(keepStoredCeilingThickness([{ ...CLOUD_SOLID, thickness: 0.08 }], stored, shapes)).toEqual([{ ...CLOUD_SOLID, thickness: 0.08 }]);
    }
    expect(keepStoredCeilingThickness('x', stored, undefined)).toBe('x');
  });
  it('keepStoredFrameThickness: by index where run and drop match at the centimetre; an edited entry keeps nothing; shapes 5 keeps nothing', () => {
    const sent = (profile: unknown[]) => ({ width: 0.57, elevation: 0.2, profile });
    const resent = sent([{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2 }]);
    for (const shapes of [undefined, 3, 4]) {
      expect(keepStoredFrameThickness(resent, COVE_FRAME, shapes)).toEqual(sent(COVE));
      // cm-rounded re-send of a mm-stored lip
      expect(keepStoredFrameThickness(sent([{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2 }]), { profile: [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.073, drop: 0.2, thickness: 0.03 }] }, shapes)).toMatchObject({ profile: [{}, {}, { thickness: 0.03 }] });
      // a changed lip width: the client edited it, the thickness is not carried over
      expect(keepStoredFrameThickness(sent([{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.12, drop: 0.2 }]), COVE_FRAME, shapes)).toEqual(sent([{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.12, drop: 0.2 }]));
      // null and a sent value are the client's own
      expect(keepStoredFrameThickness(sent([{ run: 0.5, drop: 0.2, thickness: null }]), COVE_FRAME, shapes)).toEqual(sent([{ run: 0.5, drop: 0.2, thickness: null }]));
    }
    // a step appended after the lip: the stored lip is no longer the last entry, nothing is restored
    const appended = sent([{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2 }, { run: 0.1, drop: 0.2 }]);
    for (const shapes of [undefined, 4]) expect(keepStoredFrameThickness(appended, COVE_FRAME, shapes)).toEqual(appended);
    expect(keepStoredFrameThickness(resent, COVE_FRAME, 5)).toEqual(resent);
    expect(keepStoredFrameThickness(resent, undefined, undefined)).toEqual(resent);
    expect(keepStoredFrameThickness({ width: 1, elevation: 1 }, COVE_FRAME, undefined)).toEqual({ width: 1, elevation: 1 });
    expect(keepStoredFrameThickness(null, COVE_FRAME, undefined)).toBeNull();
  });
  it('stripNullThickness removes null from areas, a frame object and its profile entries only', () => {
    expect(stripNullThickness([{ id: 'a', thickness: null }, { id: 'b', thickness: 0.05 }, { id: 'c' }])).toEqual([{ id: 'a' }, { id: 'b', thickness: 0.05 }, { id: 'c' }]);
    expect(stripNullThickness({ width: 1, elevation: 1, profile: [{ run: 1, drop: 1, thickness: null }, { run: 1, drop: 1, thickness: 0.03 }, 5] })).toEqual({ width: 1, elevation: 1, profile: [{ run: 1, drop: 1 }, { run: 1, drop: 1, thickness: 0.03 }, 5] });
    expect(stripNullThickness(null)).toBeNull();
    expect(stripNullThickness({ profile: 'x' })).toEqual({ profile: 'x' });
  });
  it('sameAreaGeometry / sameFrameGeometry compare the thickness (null equals absent, a centimetre re-send is the same)', () => {
    expect(sameAreaGeometry({ ...CLOUD }, { ...CLOUD })).toBe(true);
    expect(sameAreaGeometry({ ...CLOUD, thickness: 0.05004 }, CLOUD)).toBe(true);
    expect(sameAreaGeometry({ ...CLOUD, thickness: 0.08 }, CLOUD)).toBe(false);
    expect(sameAreaGeometry(CLOUD_SOLID, CLOUD)).toBe(false);
    expect(sameAreaGeometry({ ...CLOUD, thickness: null }, CLOUD)).toBe(false);
    expect(sameAreaGeometry({ ...CLOUD_SOLID, thickness: null }, CLOUD_SOLID)).toBe(true);
    expect(sameFrameGeometry({ ...COVE_FRAME }, { ...COVE_FRAME })).toBe(true);
    expect(sameFrameGeometry({ ...COVE_FRAME, profile: [COVE[0]!, COVE[1]!, { ...COVE[2]!, thickness: 0.04 }] }, COVE_FRAME)).toBe(false);
    expect(sameFrameGeometry({ ...COVE_FRAME, profile: SOLID_COVE }, COVE_FRAME)).toBe(false);
    expect(sameFrameGeometry({ ...COVE_FRAME, profile: [COVE[0]!, COVE[1]!, { ...COVE[2]!, thickness: null }] }, COVE_FRAME)).toBe(false);
    expect(sameFrameGeometry({ ...COVE_FRAME, profile: SOLID_COVE }, { ...COVE_FRAME, profile: SOLID_COVE })).toBe(true);
  });
  it('captureAreaIssue refuses a thickness on a ceiling area, a raised area and a frame profile entry', () => {
    expect(captureAreaIssue(undefined, [CLOUD_SOLID])).toBeNull();
    expect(captureAreaIssue(undefined, [CLOUD])).toBe('A capture area in ceilingAreas cannot carry a slab thickness.');
    expect(captureAreaIssue([{ ...CLOUD_SOLID, thickness: 0.05 }], undefined)).toBe('A capture area in raisedAreas cannot carry a slab thickness.');
    expect(captureAreaIssue(undefined, undefined, COVE_FRAME)).toBe('A capture ceiling frame cannot carry a slab thickness.');
    expect(captureAreaIssue(undefined, undefined, { ...COVE_FRAME, profile: SOLID_COVE })).toBeNull();
    expect(captureAreaIssue(undefined, undefined, { width: 0.4, elevation: 0.2 })).toBeNull();
  });
});

const record = (document: unknown) => ({
  id: 'room', userId: 'owner', name: 'name', source: RoomSource.CONFIGURATOR_RECT as RoomSource, originClass: CapabilityClass.C,
  document, ceilingHeight: 3, createdAt: new Date(), updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  captureStatus: null, captureReport: null, _count: { designs: 0 },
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

function store(extra: Record<string, unknown> = {}) {
  base = record(RoomDocumentSchema.parse({ ...baseDoc, ...extra }));
  tx.room.findFirst.mockResolvedValue(base);
}
const written = () => tx.room.updateMany.mock.calls.at(-1)?.[0].data.document;
const patch = (dto: Record<string, unknown>) => service.update('owner', 'room', dto as never);
const BASE = '2026-01-01T00:00:00.000Z';
async function rejection(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return error as { status: number; response: { code: string; message: string; details?: { code: string; reason?: string; areaId?: string }[] } };
  }
  throw new Error('expected a refusal');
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
  tx.room.create.mockImplementation(async ({ data }) => ({ ...base, ...data }));
  tx.userConsent.findMany.mockResolvedValue([]);
  prisma.$transaction.mockImplementation(async (fn) => fn(tx));
  homes.lockRoomHome.mockResolvedValue(null);
  homes.createForRoom.mockResolvedValue({ homeId: 'home', spaceId: 'space' });
  tx.design.aggregate.mockResolvedValue({ _max: { updatedAt: null } });
  tx.design.findMany.mockResolvedValue([]);
});

describe('PATCH ceilingAreas with a slab thickness: stale clients (markers absent, 4 and 5)', () => {
  beforeEach(() => store({ ceilingAreas: [{ ...CLOUD, origin: ORIGIN }] }));

  it('no marker: an area sent without the key keeps the stored thickness and the origin', async () => {
    await patch({ ceilingAreas: [CLOUD_SOLID] });
    expect(written().ceilingAreas[0]).toMatchObject({ id: 'cloud', thickness: 0.05, elevation: 0.3, origin: ORIGIN });
  });

  it('marker 4 (full list, knows holes and profiles but not the thickness): the thickness is kept too', async () => {
    await patch({ ceilingAreas: [CLOUD_SOLID], shapes: 4, baseUpdatedAt: BASE });
    expect(written().ceilingAreas[0]).toMatchObject({ thickness: 0.05, origin: ORIGIN });
  });

  it('marker 5: omitting the key means solid (the thickness goes, the origin turns to USER)', async () => {
    await patch({ ceilingAreas: [CLOUD_SOLID], shapes: 5, baseUpdatedAt: BASE });
    expect(written().ceilingAreas[0]).not.toHaveProperty('thickness');
    expect(written().ceilingAreas[0].origin).toEqual({ ...ORIGIN, source: 'USER' });
  });

  it('thickness: null clears it for any client (no marker, 4 and 5), the document never stores the null, the origin turns to USER', async () => {
    for (const marker of [{}, { shapes: 4, baseUpdatedAt: BASE }, { shapes: 5, baseUpdatedAt: BASE }]) {
      await patch({ ceilingAreas: [{ ...CLOUD_SOLID, thickness: null }], ...marker });
      expect(written().ceilingAreas[0]).not.toHaveProperty('thickness');
      expect(written().ceilingAreas[0].origin.source).toBe('USER');
    }
  });

  it('a thickness-only change flips the origin to USER; a centimetre re-send of the same thickness does not', async () => {
    await patch({ ceilingAreas: [{ ...CLOUD, thickness: 0.08 }], shapes: 5, baseUpdatedAt: BASE });
    expect(written().ceilingAreas[0]).toMatchObject({ thickness: 0.08, origin: { ...ORIGIN, source: 'USER' } });
    await patch({ ceilingAreas: [{ ...CLOUD, thickness: 0.05004 }], shapes: 5, baseUpdatedAt: BASE });
    expect(written().ceilingAreas[0].origin).toEqual(ORIGIN);
  });

  it('a new slab area (no stored match) is stored with its thickness and no origin', async () => {
    await patch({ ceilingAreas: [CLOUD, { id: 'two', x: 5.5, z: 3.5, width: 1, depth: 1, elevation: 0.25, thickness: 0.04 }], shapes: 5, baseUpdatedAt: BASE });
    expect(written().ceilingAreas.map((a: { id: string; thickness?: number }) => [a.id, a.thickness])).toEqual([['cloud', 0.05], ['two', 0.04]]);
  });

  it('re-anchoring (a new floor polygon) carries the thickness along', async () => {
    await patch({ floorPolygon: [[0, 0], [8, 0], [8, 6], [0, 6]], ceilingHeight: 3.1 });
    expect(written().ceilingAreas[0]).toMatchObject({ thickness: 0.05, origin: ORIGIN });
  });

  it('typed 400s: range, wall gap, overlap, slope; never a 500', async () => {
    const reason = async (area: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      const e = await rejection(patch({ ceilingAreas: [area], shapes: 5, baseUpdatedAt: BASE, ...extra }));
      expect(e.status).toBe(400);
      expect(e.response.code).toBe('CEILING_AREA_INVALID');
      expect(e.response.details).toEqual([expect.objectContaining({ code: 'CEILING_SLAB_INVALID', areaId: area.id })]);
      return e.response.details![0]!.reason;
    };
    expect(await reason({ ...CLOUD, thickness: 0.29 })).toBe('THICKNESS_RANGE');
    expect(await reason({ ...CLOUD, thickness: 0.5, elevation: 0.9 })).toBe('THICKNESS_RANGE');
    expect(await reason({ ...CLOUD, x: 0.05 })).toBe('SLAB_AT_WALL');
    expect(await reason({ ...CLOUD, transition: { kind: 'CHAMFER', run: 0.2 } })).toBe('SLAB_ON_SLOPE');
    const overlap = await rejection(patch({ ceilingAreas: [CLOUD, { id: 'b', x: 3.5, z: 2.5, width: 1, depth: 1, elevation: 0.2 }], shapes: 5, baseUpdatedAt: BASE }));
    expect(overlap.response.details).toEqual([expect.objectContaining({ code: 'CEILING_SLAB_INVALID', reason: 'SLAB_OVERLAP', areaId: 'cloud' })]);
    // schema garbage: a thickness that is not a positive number is a schema 400
    for (const bad of [-1, 'x', Number.NaN, 0]) {
      const e = await rejection(patch({ ceilingAreas: [{ ...CLOUD, thickness: bad }], shapes: 5, baseUpdatedAt: BASE }));
      expect(e.status).toBe(400);
    }
  });
});

describe('PATCH ceilingFrame with a cove lip: stale clients and the origin', () => {
  beforeEach(() => store({ ceilingFrame: COVE_FRAME }));

  it('an old tab that re-sends the derived width and elevation keeps the profile with its thickness (the profile guard puts it back)', async () => {
    await patch({ ceilingHeight: 3.1, ceilingFrame: { width: 0.57, elevation: 0.2 } });
    expect(written().ceilingFrame).toMatchObject({ profile: COVE, origin: ORIGIN });
  });

  it('marker 4 re-sending the profile entries without thickness (same run and drop): the thickness is restored and the origin kept', async () => {
    await patch({ ceilingFrame: { width: 0, elevation: 0, profile: SOLID_COVE }, shapes: 4 });
    expect(written().ceilingFrame.profile).toEqual(COVE);
    expect(written().ceilingFrame.origin).toEqual(ORIGIN);
  });

  it('marker 4 that appends a step after the cove: no SLAB_NOT_LAST 400, the profile is saved as sent and the thickness is gone', async () => {
    await patch({ ceilingFrame: { width: 0, elevation: 0, profile: [...SOLID_COVE, { run: 0.1, drop: 0.2 }] }, shapes: 4 });
    expect(written().ceilingFrame.profile).toEqual([...SOLID_COVE, { run: 0.1, drop: 0.2 }]);
    expect(written().ceilingFrame.origin.source).toBe('USER');
  });

  it('marker 4 that edited the lip width loses the thickness (the client did not know it)', async () => {
    await patch({ ceilingFrame: { width: 0, elevation: 0, profile: [COVE[0]!, COVE[1]!, { run: 0.12, drop: 0.2 }] }, shapes: 4 });
    expect(written().ceilingFrame.profile[2]).toEqual({ run: 0.12, drop: 0.2 });
    expect(written().ceilingFrame.origin.source).toBe('USER');
  });

  it('marker 5: omitting thickness means solid and turns the origin; a changed value turns it too', async () => {
    await patch({ ceilingFrame: { width: 0, elevation: 0, profile: SOLID_COVE }, shapes: 5 });
    expect(written().ceilingFrame.profile).toEqual(SOLID_COVE);
    expect(written().ceilingFrame.origin.source).toBe('USER');
    await patch({ ceilingFrame: { width: 0, elevation: 0, profile: [COVE[0]!, COVE[1]!, { ...COVE[2]!, thickness: 0.04 }] }, shapes: 5 });
    expect(written().ceilingFrame.profile[2]).toMatchObject({ thickness: 0.04 });
    expect(written().ceilingFrame.origin.source).toBe('USER');
  });

  it('the same thickness re-sent keeps the origin', async () => {
    await patch({ ceilingFrame: { width: 0, elevation: 0, profile: COVE }, shapes: 5 });
    expect(written().ceilingFrame.origin).toEqual(ORIGIN);
  });

  it('thickness: null on an entry clears it for any client and is never stored (no schema 400)', async () => {
    for (const shapes of [undefined, 4, 5]) {
      await patch({ ceilingFrame: { width: 0, elevation: 0, profile: [COVE[0]!, COVE[1]!, { run: 0.07, drop: 0.2, thickness: null }] }, ...(shapes ? { shapes } : {}) });
      expect(written().ceilingFrame.profile).toEqual(SOLID_COVE);
      expect(written().ceilingFrame.origin.source).toBe('USER');
    }
  });

  it('typed 400s for the lip: range, not last, needs a ledge, slope; the reason reaches the client', async () => {
    const reason = async (profile: unknown[]) => {
      const e = await rejection(patch({ ceilingFrame: { width: 0, elevation: 0, profile }, shapes: 5 }));
      expect(e.response.code).toBe('CEILING_AREA_INVALID');
      return e.response.details!.map((d) => [d.code, d.reason]);
    };
    expect(await reason([COVE[0]!, COVE[1]!, { run: 0.07, drop: 0.2, thickness: 0.195 }])).toEqual([['CEILING_SLAB_INVALID', 'THICKNESS_RANGE']]);
    expect(await reason([COVE[0]!, { run: 0.5, drop: 0.2, thickness: 0.03 }, { run: 0.07, drop: 0.2 }])).toEqual([['CEILING_SLAB_INVALID', 'SLAB_NOT_LAST']]);
    expect(await reason([{ run: 0, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }])).toEqual([['CEILING_SLAB_INVALID', 'SLAB_NEEDS_LEDGE']]);
    expect(await reason([COVE[0]!, COVE[1]!, { run: 0.1, drop: 0.3, thickness: 0.03 }])).toEqual([['CEILING_SLAB_INVALID', 'SLAB_ON_SLOPE']]);
    expect(await reason([{ run: 0, drop: 0.2, thickness: 0.03 }, COVE[1]!])).toEqual([['CEILING_SLAB_INVALID', 'SLAB_ON_RISER']]);
    const garbage = await rejection(patch({ ceilingFrame: { width: 0, elevation: 0, profile: [COVE[0]!, COVE[1]!, { run: 0.07, drop: 0.2, thickness: -1 }] }, shapes: 5 }));
    expect(garbage.status).toBe(400);
    expect(garbage.response.details![0]!.code).toBe('CEILING_FRAME_SCHEMA');
  });
});

describe('capture refuses the thickness', () => {
  const capture = (extra: Record<string, unknown>) =>
    service.createCapture('owner', { name: 'scan', consent: true, consentVersion: 3, floorPolygon: floor, ceilingHeight: 3, openings: [], capturedObjects: [], ...extra } as never);
  it('a ceiling area, and a frame profile entry, with a thickness: 400 CAPTURE_AREAS_UNSUPPORTED; without it the same capture is accepted', async () => {
    const area = await rejection(capture({ ceilingAreas: [CLOUD] }));
    expect(area.status).toBe(400);
    expect(area.response.code).toBe('CAPTURE_AREAS_UNSUPPORTED');
    const frame = await rejection(capture({ ceilingFrame: { width: 0.57, elevation: 0.2, profile: COVE, origin: ORIGIN } }));
    expect(frame.response.code).toBe('CAPTURE_AREAS_UNSUPPORTED');
    await expect(capture({ ceilingAreas: [CLOUD_SOLID] })).resolves.toBeDefined();
    await expect(capture({ ceilingFrame: { width: 0.57, elevation: 0.2, profile: SOLID_COVE, origin: ORIGIN } })).resolves.toBeDefined();
  });
});

describe('the share view passes the thickness through', () => {
  it('areas and the frame profile entries keep it; origin, groupId and preset do not', () => {
    const doc = RoomDocumentSchema.parse({ ...baseDoc, ceilingAreas: [{ ...CLOUD, groupId: 'g', preset: { kind: 'CLOUD', params: { width: 2 } }, origin: ORIGIN }], ceilingFrame: COVE_FRAME });
    const shared = toPublicRoom({ id: 'room', name: 'Room', ceilingHeight: 3, document: doc } as unknown as Room).document;
    expect(shared.ceilingAreas).toEqual([CLOUD]);
    expect(shared.ceilingFrame).toEqual({ width: 0.57, elevation: 0.2, profile: COVE });
  });
});

describe('swagger', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const meta = (cls: { prototype: object }, key: string): any => Reflect.getMetadata('swagger/apiModelProperties', cls.prototype, key);
  it('the area item and the profile item gain a nullable thickness (0.01 to 0.3), through the existing allOf frame schema', () => {
    for (const cls of [UpdateRoomDto, CreateRectRoomDto, CaptureRoomDto]) {
      const area = meta(cls, 'ceilingAreas').items.properties.thickness;
      expect(area).toMatchObject({ type: 'number', nullable: true, minimum: 0.01, maximum: 0.3 });
      const frame = meta(cls, 'ceilingFrame').allOf[0];
      // a capture refuses the thickness, so its entry is typed like the document's (not nullable), as the capture profile itself is
      expect(frame.properties.profile.items.properties.thickness).toMatchObject({ type: 'number', nullable: cls !== CaptureRoomDto, minimum: 0.01, maximum: 0.3 });
      expect(frame.properties.profile.items.required).toEqual(['run', 'drop']);
    }
  });
  it('the shapes marker documents 5', () => {
    const shapes = meta(UpdateRoomDto, 'shapes');
    expect(shapes.description).toContain('`5`');
    expect(shapes.description).toContain('thickness');
    expect(shapes.description).toContain('with `2` or no marker a ceiling ring can be neither created nor changed');
    expect(shapes.maximum).toBeGreaterThanOrEqual(5);
  });
});
