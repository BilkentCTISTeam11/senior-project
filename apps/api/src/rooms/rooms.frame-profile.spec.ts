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
import { CapabilityClass, RoomSource } from '../generated/prisma/client';
import { DesignsService } from './designs.service';
import { ObjectCropsService } from '../capture/object-crops.service';
import { CaptureRoomDto, UpdateRoomDto } from './dto/room.dto';
import { deriveFrameFromProfile, guardFrameProfile, sameFrameGeometry } from './room-area-guards';

/**
 * LV-8d (8d-1b): the ceiling frame profile on the API. The pure guard and derivation (room-area-guards.ts) and the service paths
 * (create, capture, PATCH) with mocked Prisma, no database.
 */
const floor = [[0, 0], [8, 0], [8, 6], [0, 6]];
const baseDoc = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: floor, ceilingHeight: 3 };
const step = (run: number, drop: number) => ({ run, drop });
const SALON = [step(0.4, 0.2), step(0.3, 0.2)];
const DOUBLE = [step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)];
const ORIGIN = { source: 'SCAN', confidence: 'MEDIUM', analysis: 'lv2-1' };
/** A stored profile frame: width and elevation derived (0.7, 0.2). */
const STORED = { width: 0.7, elevation: 0.2, profile: SALON, origin: ORIGIN };

describe('guardFrameProfile (§10.11), pure', () => {
  const stored = { width: 0.7, elevation: 0.2, profile: SALON };
  it('an old tab that re-sends the derived width and elevation (centimetres) keeps the stored profile', () => {
    expect(guardFrameProfile({ width: 0.7, elevation: 0.2 }, stored, undefined)).toEqual({ width: 0.7, elevation: 0.2, profile: SALON });
    expect(guardFrameProfile({ width: 0.7, elevation: 0.2 }, stored, 3)).toMatchObject({ profile: SALON });
    expect(guardFrameProfile({ width: 0.7004, elevation: 0.2, transition: null }, stored, 2)).toMatchObject({ profile: SALON }); // null is no transition
  });
  it('an old tab that changed width or elevation, or sent a transition, loses the profile', () => {
    expect(guardFrameProfile({ width: 0.5, elevation: 0.2 }, stored, undefined)).toEqual({ width: 0.5, elevation: 0.2 });
    expect(guardFrameProfile({ width: 0.7, elevation: 0.25 }, stored, 3)).toEqual({ width: 0.7, elevation: 0.25 });
    expect(guardFrameProfile({ width: 0.7, elevation: 0.2, transition: { kind: 'FULL' } }, stored, 2)).toEqual({ width: 0.7, elevation: 0.2, transition: { kind: 'FULL' } });
  });
  it('a marked client (shapes 4) that omits the key keeps the profile whatever width and elevation it sends', () => {
    expect(guardFrameProfile({ width: 1, elevation: 0.9 }, stored, 4)).toEqual({ width: 1, elevation: 0.9, profile: SALON });
    expect(guardFrameProfile({ width: 1, elevation: 0.9 }, stored, 9)).toMatchObject({ profile: SALON });
  });
  it('profile null clears it for any client; a sent profile is kept as sent; no stored profile passes through', () => {
    for (const shapes of [undefined, 2, 4]) expect(guardFrameProfile({ width: 0.7, elevation: 0.2, profile: null }, stored, shapes)).toEqual({ width: 0.7, elevation: 0.2 });
    expect(guardFrameProfile({ width: 1, elevation: 1, profile: DOUBLE }, stored, 4)).toEqual({ width: 1, elevation: 1, profile: DOUBLE });
    expect(guardFrameProfile({ width: 0.4, elevation: 0.2 }, { width: 0.4, elevation: 0.2 }, undefined)).toEqual({ width: 0.4, elevation: 0.2 });
    expect(guardFrameProfile({ width: 0.4, elevation: 0.2 }, undefined, 4)).toEqual({ width: 0.4, elevation: 0.2 });
    expect(guardFrameProfile(null, stored, 4)).toBeNull();
  });
});

describe('deriveFrameFromProfile (§10.10), pure', () => {
  it('width is the sum of the runs, elevation the largest drop; the client values are ignored', () => {
    expect(deriveFrameFromProfile({ width: 9, elevation: 9, profile: DOUBLE })).toEqual({ width: 0.6, elevation: 0.25, profile: DOUBLE });
    expect(deriveFrameFromProfile({ width: 1, elevation: 1, profile: [step(0.1, 0.1), step(0.2, 0.1)] })).toMatchObject({ width: 0.3, elevation: 0.1 }); // no 0.30000000000000004
  });
  it('an all-zero or empty profile gets a stand-in so the typed validator reason reaches the client; null is removed; others pass', () => {
    expect(deriveFrameFromProfile({ width: 1, elevation: 1, profile: [step(0, 0)] })).toMatchObject({ width: 0.01, elevation: 0.01 });
    expect(deriveFrameFromProfile({ width: 1, elevation: 1, profile: [] })).toMatchObject({ width: 0.01, elevation: 0.01 });
    expect(deriveFrameFromProfile({ width: 1, elevation: 1, profile: null })).toEqual({ width: 1, elevation: 1 });
    expect(deriveFrameFromProfile({ width: 1, elevation: 1 })).toEqual({ width: 1, elevation: 1 });
    expect(deriveFrameFromProfile(null)).toBeNull();
    expect(deriveFrameFromProfile({ width: 1, elevation: 1, profile: 'x' })).toEqual({ width: 1, elevation: 1, profile: 'x' });
  });
});

describe('LV-8d review fixes, pure', () => {
  it('both sides with a profile: only the profile is geometry (a cm re-send of a mm profile keeps the origin)', () => {
    const stored = { width: 0.738, elevation: 0.2, profile: [step(0.434, 0.2), step(0.304, 0.2)] };
    // the derived sum of the re-sent values is 0.73, 8 mm away from the stored one, yet the profile is the same at cm precision
    expect(sameFrameGeometry({ width: 0.73, elevation: 0.2, profile: [step(0.43, 0.2), step(0.3, 0.2)] }, stored)).toBe(true);
    expect(sameFrameGeometry({ width: 0.738, elevation: 0.2, profile: [step(0.43, 0.2), step(0.32, 0.2)] }, stored)).toBe(false);
  });
  it('the derivation stand-in applies whenever the rounded value is not positive', () => {
    expect(deriveFrameFromProfile({ width: 1, elevation: 1, profile: [step(1e-9, 0.3)] })).toMatchObject({ width: 0.01, elevation: 0.3 });
    expect(deriveFrameFromProfile({ width: 1, elevation: 1, profile: [step(0.3, 1e-9)] })).toMatchObject({ width: 0.3, elevation: 0.01 });
  });
});

describe('sameFrameGeometry compares the profile at centimetre precision', () => {
  const a = { width: 0.7, elevation: 0.2, profile: SALON };
  it('the same profile within a centimetre is the same geometry; an edit or a removed profile is not', () => {
    expect(sameFrameGeometry({ ...a, profile: [step(0.4004, 0.2), step(0.3, 0.2)] }, a)).toBe(true);
    expect(sameFrameGeometry({ ...a, profile: [{ ...SALON[0]!, extra: 1 }, SALON[1]!] }, a)).toBe(true);
    expect(sameFrameGeometry({ ...a, profile: [step(0.45, 0.2), step(0.3, 0.2)] }, a)).toBe(false);
    expect(sameFrameGeometry({ ...a, profile: [step(0.4, 0.2), step(0.3, 0.2), step(0.1, 0.2)] }, a)).toBe(false);
    expect(sameFrameGeometry({ width: 0.7, elevation: 0.2 }, a)).toBe(false);
    expect(sameFrameGeometry({ width: 0.7, elevation: 0.2 }, { width: 0.7, elevation: 0.2 })).toBe(true);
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
async function rejection(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return error as { status: number; response: { code: string; message: string; details?: { code: string; reason?: string }[] } };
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

describe('PATCH ceilingFrame with a profile (§3, §10.10 to 10.11)', () => {
  beforeEach(() => store({ ceilingFrame: STORED }));

  it('derives width and elevation from the profile and stores the profile (the client values are ignored)', async () => {
    await patch({ ceilingFrame: { width: 9, elevation: 0.9, profile: DOUBLE }, shapes: 4 });
    expect(written().ceilingFrame).toMatchObject({ width: 0.6, elevation: 0.25, profile: DOUBLE });
  });

  it('an old tab editing the height only (frame re-sent as {width, elevation}) keeps the profile and the origin', async () => {
    await patch({ ceilingHeight: 3.1, ceilingFrame: { width: 0.7, elevation: 0.2 } });
    expect(written().ceilingFrame).toMatchObject({ width: 0.7, elevation: 0.2, profile: SALON, origin: ORIGIN });
    expect(written().ceilingHeight).toBe(3.1);
  });

  it('an old tab that changed the width or elevation drops the profile; the frame is what it sent', async () => {
    await patch({ ceilingFrame: { width: 0.5, elevation: 0.2 } });
    expect(written().ceilingFrame).toEqual({ width: 0.5, elevation: 0.2, origin: { ...ORIGIN, source: 'USER' } });
    await patch({ ceilingFrame: { width: 0.7, elevation: 0.25 }, shapes: 3 });
    expect(written().ceilingFrame).not.toHaveProperty('profile');
    expect(written().ceilingFrame.origin.source).toBe('USER');
  });

  it('an old tab that sent a non-null transition drops the profile; transition: null does not', async () => {
    await patch({ ceilingFrame: { width: 0.7, elevation: 0.2, transition: { kind: 'FULL' } } });
    expect(written().ceilingFrame).toMatchObject({ transition: { kind: 'FULL' } });
    expect(written().ceilingFrame).not.toHaveProperty('profile');
    await patch({ ceilingFrame: { width: 0.7, elevation: 0.2, transition: null } });
    expect(written().ceilingFrame).toMatchObject({ profile: SALON });
    expect(written().ceilingFrame).not.toHaveProperty('transition');
  });

  it('a marked client (shapes 4) with the key absent keeps the profile even with other width and elevation', async () => {
    await patch({ ceilingFrame: { width: 1, elevation: 0.5 }, shapes: 4 });
    expect(written().ceilingFrame).toMatchObject({ width: 0.7, elevation: 0.2, profile: SALON });
    expect(written().ceilingFrame.origin.source).toBe('SCAN'); // derived values equal the stored ones: nothing changed
  });

  it('profile: null clears the profile (any client); the simple frame it sent is stored', async () => {
    await patch({ ceilingFrame: { width: 0.7, elevation: 0.2, profile: null }, shapes: 4 });
    expect(written().ceilingFrame).toMatchObject({ width: 0.7, elevation: 0.2 });
    expect(written().ceilingFrame).not.toHaveProperty('profile');
    expect(written().ceilingFrame.origin.source).toBe('USER');
    await patch({ ceilingFrame: { width: 0.3, elevation: 0.1, profile: null } });
    expect(written().ceilingFrame).toMatchObject({ width: 0.3, elevation: 0.1 });
  });

  it('a dummy width from the client does not turn the origin; a profile edit does', async () => {
    await patch({ ceilingFrame: { width: 0.01, elevation: 0.01, profile: SALON }, shapes: 4 });
    expect(written().ceilingFrame.origin).toEqual(ORIGIN);
    await patch({ ceilingFrame: { width: 0.01, elevation: 0.01, profile: [step(0.4, 0.2), step(0.35, 0.2)] }, shapes: 4 });
    expect(written().ceilingFrame).toMatchObject({ width: 0.75, profile: [step(0.4, 0.2), step(0.35, 0.2)] });
    expect(written().ceilingFrame.origin).toEqual({ ...ORIGIN, source: 'USER' });
  });

  it('a profile sent over a stored slope frame replaces it (no WITH_TRANSITION from the kept stored slope)', async () => {
    store({ ceilingFrame: { width: 0.5, elevation: 0.2, transition: { kind: 'FULL' } } });
    await patch({ ceilingFrame: { width: 0.7, elevation: 0.2, profile: SALON }, shapes: 4 });
    expect(written().ceilingFrame).toMatchObject({ profile: SALON });
    expect(written().ceilingFrame).not.toHaveProperty('transition');
  });

  it('typed errors: an all-zero profile is NO_WIDTH and a flat-zero one NO_DROP, 400 CEILING_AREA_INVALID with the reason in details', async () => {
    const zero = await rejection(patch({ ceilingFrame: { width: 0.5, elevation: 0.5, profile: [step(0, 0)] }, shapes: 4 }));
    expect(zero.status).toBe(400);
    expect(zero.response.code).toBe('CEILING_AREA_INVALID');
    expect(zero.response.details).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'NO_WIDTH' })]);
    const flat = await rejection(patch({ ceilingFrame: { width: 0.5, elevation: 0.5, profile: [step(0.3, 0)] }, shapes: 4 }));
    expect(flat.response.details).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'NO_DROP' })]);
    const empty = await rejection(patch({ ceilingFrame: { width: 0.5, elevation: 0.5, profile: [] }, shapes: 4 }));
    expect(empty.response.details).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'EMPTY' })]);
    const trailing = await rejection(patch({ ceilingFrame: { width: 0.5, elevation: 0.5, profile: [step(0.3, 0.2), step(0, 0.4)] }, shapes: 4 }));
    expect(trailing.response.details).toEqual([expect.objectContaining({ reason: 'TRAILING_RISER' })]);
    expect(trailing.response.message).toBe('The profile cannot end with a vertical step; it closes to the main ceiling by itself.');
  });

  it('a profile that does not fit the room is CEILING_FRAME_TOO_WIDE with its ring reason', async () => {
    store({ floorPolygon: [[0, 0], [1, 0], [1, 6], [0, 6]], ceilingFrame: undefined });
    const refused = await rejection(patch({ ceilingFrame: { width: 1, elevation: 0.2, profile: [step(0.8, 0.2), step(0.1, 0.2)] }, shapes: 4 }));
    expect(refused.response.details).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_TOO_WIDE', reason: 'MITRE_TOO_LONG' })]);
  });

  it('garbage entries stay a schema 400 (CEILING_FRAME_SCHEMA), never a 500', async () => {
    const refused = await rejection(patch({ ceilingFrame: { width: 0.5, elevation: 0.5, profile: [{ run: 'x', drop: 1 }] }, shapes: 4 }));
    expect(refused.status).toBe(400);
    expect(refused.response.details![0]!.code).toBe('CEILING_FRAME_SCHEMA');
    const negative = await rejection(patch({ ceilingFrame: { width: 0.5, elevation: 0.5, profile: [{ run: -1, drop: 1 }] }, shapes: 4 }));
    expect(negative.response.details![0]!.code).toBe('CEILING_FRAME_SCHEMA');
  });

  it('a PATCH without a ceilingFrame key leaves the stored profile untouched (old phone)', async () => {
    await patch({ ceilingHeight: 3.2 });
    expect(written().ceilingFrame).toMatchObject({ profile: SALON, origin: ORIGIN });
  });
});

describe('create and capture derive the frame from a profile', () => {
  const doc = () => tx.room.create.mock.calls.at(-1)?.[0].data.document;
  it('createRect derives width and elevation and refuses the typed reasons', async () => {
    await service.createRect('owner', { name: 'r', width: 6, depth: 5, ceilingHeight: 2.7, ceilingFrame: { width: 9, elevation: 9, profile: SALON } } as never);
    expect(doc().ceilingFrame).toMatchObject({ width: 0.7, elevation: 0.2, profile: SALON });
    const refused = await rejection(service.createRect('owner', { name: 'r', width: 6, depth: 5, ceilingHeight: 2.7, ceilingFrame: { width: 1, elevation: 1, profile: [step(0, 0)] } } as never));
    expect(refused.response.details).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'NO_WIDTH' })]);
  });

  it('a capture accepts a profile with its origin; the profile is derived and validated like any frame', async () => {
    const capture = (frame: Record<string, unknown>) =>
      service.createCapture('owner', { name: 'scan', consent: true, consentVersion: 3, floorPolygon: floor, ceilingHeight: 3, openings: [], capturedObjects: [], ceilingFrame: frame } as never);
    await capture({ width: 0.01, elevation: 0.01, profile: DOUBLE, origin: ORIGIN });
    expect(doc().ceilingFrame).toMatchObject({ width: 0.6, elevation: 0.25, profile: DOUBLE, origin: ORIGIN });
    const refused = await rejection(capture({ width: 0.4, elevation: 0.2, profile: [step(0.3, 0.2), step(0, 0.4)] }));
    expect(refused.response.details).toEqual([expect.objectContaining({ reason: 'TRAILING_RISER' })]);
  });

  it('copyDocument keeps the profile and drops only the origin', async () => {
    store({ ceilingFrame: STORED });
    await service.copyDocument(tx as never, 'owner', base as never, new Map());
    expect(doc().ceilingFrame).toEqual({ width: 0.7, elevation: 0.2, profile: SALON });
  });
});

describe('LV-8d review fixes: PATCH and create paths', () => {
  const ORIGIN_MM = { source: 'SCAN', confidence: 'MEDIUM', analysis: 'lv2-1' };
  const MM = [step(0.434, 0.2), step(0.304, 0.2)];
  const details = (e: { response: { details?: { code: string; reason?: string }[] } }) => e.response.details;

  it('F1: a centimetre re-send of a millimetre profile keeps the SCAN origin', async () => {
    store({ ceilingFrame: { width: 0.738, elevation: 0.2, profile: MM, origin: ORIGIN_MM } });
    await patch({ ceilingFrame: { width: 0.01, elevation: 0.01, profile: [step(0.43, 0.2), step(0.3, 0.2)] }, shapes: 4 });
    expect(written().ceilingFrame.origin).toEqual(ORIGIN_MM);
    expect(written().ceilingFrame.profile).toEqual([step(0.43, 0.2), step(0.3, 0.2)]);
    await patch({ ceilingFrame: { width: 0.01, elevation: 0.01, profile: [step(0.43, 0.2), step(0.35, 0.2)] }, shapes: 4 });
    expect(written().ceilingFrame.origin.source).toBe('USER');
  });

  it('F2: a run that rounds to zero is the typed RUN_RANGE, not a schema 400', async () => {
    store({ ceilingFrame: STORED });
    const refused = await rejection(patch({ ceilingFrame: { width: 1, elevation: 1, profile: [step(1e-9, 0.3)] }, shapes: 4 }));
    expect(refused.response.code).toBe('CEILING_AREA_INVALID');
    expect(details(refused)).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'RUN_RANGE' })]);
  });

  it('F4: ceilingFrame null on a stored profile removes the frame (the existing null rule)', async () => {
    store({ ceilingFrame: STORED });
    await patch({ ceilingFrame: null, shapes: 4 });
    expect(written().ceilingFrame).toBeUndefined();
    await patch({ ceilingFrame: null });
    expect(written().ceilingFrame).toBeUndefined();
  });

  it('F4: garbage profiles are a 400, never a 500', async () => {
    store({ ceilingFrame: STORED });
    for (const profile of ['x', [null], [{ run: 'a', drop: 1 }], [{ run: 1 }], 5, {}]) {
      const refused = await rejection(patch({ ceilingFrame: { width: 1, elevation: 1, profile }, shapes: 4 }));
      expect(refused.status, JSON.stringify(profile)).toBe(400);
      expect(refused.response.code).toBe('CEILING_AREA_INVALID');
    }
  });

  it('F4: more than 8 entries is TOO_MANY', async () => {
    store({ ceilingFrame: STORED });
    const nine = Array.from({ length: 9 }, (_, i) => step(0.1, 0.1 * ((i % 2) + 1)));
    const refused = await rejection(patch({ ceilingFrame: { width: 1, elevation: 1, profile: nine }, shapes: 4 }));
    expect(details(refused)).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'TOO_MANY' })]);
  });

  it('F4: a profile together with a transition is WITH_TRANSITION; so is a marked client that omits the profile and sends a transition (pinned)', async () => {
    store({ ceilingFrame: STORED });
    const both = await rejection(patch({ ceilingFrame: { width: 1, elevation: 1, profile: SALON, transition: { kind: 'FULL' } }, shapes: 4 }));
    expect(details(both)).toEqual([expect.objectContaining({ reason: 'WITH_TRANSITION' })]);
    // The marked client keeps the stored profile whatever it sends, so a transition then meets it: refused, the stored frame stays.
    const marked = await rejection(patch({ ceilingFrame: { width: 0.7, elevation: 0.2, transition: { kind: 'FULL' } }, shapes: 4 }));
    expect(details(marked)).toEqual([expect.objectContaining({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'WITH_TRANSITION' })]);
  });

  it('F4: createPolygon and a template create derive width and elevation from a profile', async () => {
    const doc = () => tx.room.create.mock.calls.at(-1)?.[0].data.document;
    await service.createPolygon('owner', { name: 'p', floorPolygon: floor, ceilingHeight: 2.7, ceilingFrame: { width: 9, elevation: 9, profile: DOUBLE } } as never);
    expect(doc().ceilingFrame).toMatchObject({ width: 0.6, elevation: 0.25, profile: DOUBLE });
    store({ ceilingFrame: { width: 9, elevation: 0.9, profile: SALON } });
    await service.createFromTemplate('owner', { templateKey: 'k' } as never);
    expect(doc().ceilingFrame).toMatchObject({ width: 0.7, elevation: 0.2, profile: SALON });
  });
});

describe('swagger: the frame schema carries the profile through allOf', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const frameOf = (cls: { prototype: object }): any => Reflect.getMetadata('swagger/apiModelProperties', cls.prototype, 'ceilingFrame');
  it('PATCH: allOf [frame] with a nullable profile of {run, drop}, both required', () => {
    const frame = frameOf(UpdateRoomDto).allOf[0];
    expect(frame.required).toEqual(['width', 'elevation']);
    expect(frame.properties.profile).toMatchObject({ type: 'array', nullable: true, items: { required: ['run', 'drop'], properties: { run: { type: 'number' }, drop: { type: 'number' } } } });
  });
  it('capture: a profile that is not nullable, next to origin', () => {
    const frame = frameOf(CaptureRoomDto).allOf[0];
    expect(frame.properties.profile).toMatchObject({ type: 'array', nullable: false, items: { required: ['run', 'drop'] } });
    expect(frame.properties.origin).toBeDefined();
  });
  it('the shapes marker allows 4 and its description names the profile', () => {
    const shapes = Reflect.getMetadata('swagger/apiModelProperties', UpdateRoomDto.prototype, 'shapes');
    expect(shapes.maximum).toBeGreaterThanOrEqual(4);
    expect(shapes.description).toContain('`4`');
    // the clause about 4 does not swallow the 2-or-no-marker clause
    expect(shapes.description).toContain('with `2` or no marker a ceiling ring can be neither created nor changed');
  });
});
