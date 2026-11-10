import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { emptyScene, type SceneDocument } from '@keyif/scene-schema';
import { RoomsService } from '../src/rooms/rooms.service';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';

/** CV2-16d0b: a room PATCH that moves or resizes a window moves the rail and curtains of every design of the room. */
describe('room PATCH reconciles the openings of every design (CV2-16d0b)', () => {
  let t: TestApp;
  let token: string;
  let userId: string;
  let curtainId: string;
  const STANDOFF = 0.22; // CURTAIN_RAIL_STANDOFF

  const windowOf = (offset: number, width = 1.2) => ({ wallIndex: 0, type: 'WINDOW', width, height: 1.2, sillHeight: 0.9, offset, swing: 'NONE' });
  const sceneWith = (roomId: string, railOffset: number, curtainX: number, extra: Partial<SceneDocument> = {}): SceneDocument => ({
    ...emptyScene(roomId),
    curtainRails: [{ id: 'rail-1', wallIndex: 0, offset: railOffset, length: 1.5, height: 2.25, mount: 'WALL' }],
    items: [
      {
        id: randomUUID(),
        productId: curtainId,
        variantId: null,
        assetVersion: 1,
        position: { x: curtainX, y: 0.15, z: STANDOFF },
        rotationY: 0,
        anchor: 'WALL',
        wallIndex: 0,
        origin: 'MANUAL',
      },
    ],
    ...extra,
  });

  async function newRoom(name: string) {
    const created = await t.http().post('/api/v1/rooms/rect').set(bearer(token)).send({ name, width: 4, depth: 3, ceilingHeight: 2.7 }).expect(201);
    const patched = await t
      .http()
      .patch(`/api/v1/rooms/${created.body.id}`)
      .set(bearer(token))
      .send({ openings: [windowOf(1.4)], baseUpdatedAt: created.body.updatedAt })
      .expect(200);
    return { id: created.body.id as string, updatedAt: patched.body.updatedAt as string, openingId: patched.body.document.openings[0].id as string };
  }
  const addDesign = (roomId: string, name: string, scene: SceneDocument) =>
    t.prisma.design.create({ data: { userId, roomId, name, scene: scene as never, itemCount: scene.items.length } });
  const move = (roomId: string, updatedAt: string, openingId: string, offset: number, width = 1.2) =>
    t
      .http()
      .patch(`/api/v1/rooms/${roomId}`)
      .set(bearer(token))
      .send({ openings: [{ id: openingId, ...windowOf(offset, width) }], baseUpdatedAt: updatedAt });
  const railOf = async (designId: string) => ((await t.prisma.design.findUniqueOrThrow({ where: { id: designId } })).scene as unknown as SceneDocument).curtainRails![0]!;
  const curtainXOf = async (designId: string) => ((await t.prisma.design.findUniqueOrThrow({ where: { id: designId } })).scene as unknown as SceneDocument).items[0]!.position.x;

  beforeAll(async () => {
    t = await createTestApp();
    const user = await registerUser(t);
    token = user.accessToken;
    await t.http().post('/api/v1/users/me/plan').set(bearer(token)).send({ planCode: 'user_premium_monthly' }).expect(201);
    userId = (await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id;
    const vendor = await registerVendor(t);
    const vendorProfile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendor.email } } });
    const category = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'perde' } });
    const product = await t.prisma.product.create({
      data: {
        vendorId: vendorProfile.id,
        categoryId: category.id,
        name: 'Reconcile perde',
        slug: `reconcile-perde-${randomUUID().slice(0, 8)}`,
        price: 900,
        width: 1.4,
        depth: 0.1,
        height: 2.1,
        anchorType: 'WALL',
        status: 'ACTIVE',
      },
    });
    curtainId = product.id;
  });
  afterAll(async () => {
    await t?.close();
  });

  it('moves the rail and curtain in the open design and in the room\'s other design; an unchanged design is not written', async () => {
    const room = await newRoom('Reconcile fan-out');
    const open = await addDesign(room.id, 'open', sceneWith(room.id, 1.25, 2));
    const other = await addDesign(room.id, 'other', sceneWith(room.id, 1.25, 2));
    const bare = await addDesign(room.id, 'bare', emptyScene(room.id)); // no rail: nothing to follow
    const log = vi.spyOn((t.app.get(RoomsService) as unknown as { log: { log: (x: unknown) => void } }).log, 'log');

    const res = await move(room.id, room.updatedAt, room.openingId, 2).expect(200); // window centre 2.0 -> 2.6
    expect((await railOf(open.id)).offset).toBeCloseTo(1.85);
    expect((await railOf(other.id)).offset).toBeCloseTo(1.85);
    expect(await curtainXOf(open.id)).toBeCloseTo(2.6);
    expect(await curtainXOf(other.id)).toBeCloseTo(2.6);
    // versions increment once; the response lists exactly the rewritten designs
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: open.id } })).version).toBe(2);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: bare.id } })).version).toBe(1);
    expect(res.body.designVersions).toEqual(expect.arrayContaining([{ id: open.id, version: 2 }, { id: other.id, version: 2 }]));
    expect(res.body.designVersions).toHaveLength(2);
    // count and duration are logged
    const line = log.mock.calls.map((c) => c[0] as Record<string, unknown>).find((x) => x.event === 'room.openings_reconcile');
    expect(line).toMatchObject({ roomId: room.id, designs: 3, rewritten: 2 });
    expect(typeof line!.durationMs).toBe('number');
    log.mockRestore();
  });

  it('narrowing the window with a curtain keeps the curtain on the rail (no CURTAIN_NOT_ON_RAIL after the PATCH)', async () => {
    const room = await newRoom('Reconcile narrowing');
    const design = await addDesign(room.id, 'narrow', sceneWith(room.id, 1.25, 2));
    await move(room.id, room.updatedAt, room.openingId, 1.8, 0.4).expect(200);
    const rail = await railOf(design.id);
    expect(rail.length).toBeCloseTo(0.7);
    const x = await curtainXOf(design.id);
    expect(x).toBeGreaterThanOrEqual(rail.offset - 1e-9);
    expect(x).toBeLessThanOrEqual(rail.offset + rail.length + 1e-9);
  });

  it('refuses a room with more than 50 designs (nothing written), but still renames it', async () => {
    const room = await newRoom('Reconcile cap');
    await t.prisma.design.createMany({
      data: Array.from({ length: 51 }, (_, i) => ({ userId, roomId: room.id, name: `d${i}`, scene: emptyScene(room.id) as never })),
    });
    const before = await t.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    const res = await move(room.id, room.updatedAt, room.openingId, 2).expect(422);
    expect(res.body).toMatchObject({ code: 'ROOM_TOO_MANY_DESIGNS', details: { count: 51, limit: 50 } });
    expect(await t.prisma.room.findUniqueOrThrow({ where: { id: room.id } })).toEqual(before);
    await t.http().patch(`/api/v1/rooms/${room.id}`).set(bearer(token)).send({ name: 'Renamed' }).expect(200);
  });

  it('an openings-only PATCH is stamp-guarded: a design saved meanwhile rolls everything back (ROOM_DESIGNS_CHANGED)', async () => {
    const room = await newRoom('Reconcile stamp');
    const design = await addDesign(room.id, 'stamp', sceneWith(room.id, 1.25, 2));
    const before = await t.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    const service = t.app.get(RoomsService) as unknown as { reconcileDesigns: (...a: unknown[]) => Promise<unknown> };
    const real = service.reconcileDesigns.bind(service);
    const spy = vi.spyOn(service, 'reconcileDesigns').mockImplementation(async (...a: unknown[]) => {
      const out = await real(...a);
      await t.prisma.design.update({ where: { id: design.id }, data: { name: 'saved meanwhile' } }); // a concurrent save bumps updatedAt
      return out;
    });
    const res = await move(room.id, room.updatedAt, room.openingId, 2).expect(409);
    expect(res.body.code).toBe('ROOM_DESIGNS_CHANGED');
    spy.mockRestore();
    expect(await t.prisma.room.findUniqueOrThrow({ where: { id: room.id } })).toEqual(before);
    expect((await railOf(design.id)).offset).toBeCloseTo(1.25);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).version).toBe(1);
    await move(room.id, room.updatedAt, room.openingId, 2).expect(200); // the client retries
  });

  it('a design version bumped in between (same updatedAt) fails the compare-and-set and rolls the room back', async () => {
    const room = await newRoom('Reconcile cas');
    const design = await addDesign(room.id, 'cas', sceneWith(room.id, 1.25, 2));
    const before = await t.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    const service = t.app.get(RoomsService) as unknown as { reconcileDesigns: (...a: unknown[]) => Promise<unknown> };
    const real = service.reconcileDesigns.bind(service);
    const spy = vi.spyOn(service, 'reconcileDesigns').mockImplementation(async (...a: unknown[]) => {
      const out = await real(...a);
      await t.prisma.$executeRaw`UPDATE designs SET version = version + 1 WHERE id = ${design.id}`; // updatedAt untouched
      return out;
    });
    const res = await move(room.id, room.updatedAt, room.openingId, 2).expect(409);
    expect(res.body.code).toBe('ROOM_DESIGNS_CHANGED');
    spy.mockRestore();
    expect(await t.prisma.room.findUniqueOrThrow({ where: { id: room.id } })).toEqual(before);
    expect((await railOf(design.id)).offset).toBeCloseTo(1.25);
  });

  it('a scene without new keys needs no X-Scene-Capabilities header', async () => {
    const room = await newRoom('Reconcile caps');
    await addDesign(room.id, 'caps', sceneWith(room.id, 1.25, 2));
    // the helper above sends no capabilities header at all
    await move(room.id, room.updatedAt, room.openingId, 2.2).expect(200);
  });

  it('the ceiling check still refuses an item that no longer fits, through the shared loader', async () => {
    const room = await newRoom('Reconcile ceiling');
    const tall = await t.prisma.product.create({
      data: {
        vendorId: (await t.prisma.product.findUniqueOrThrow({ where: { id: curtainId } })).vendorId,
        categoryId: (await t.prisma.category.findUniqueOrThrow({ where: { slug: 'perde' } })).id,
        name: 'Reconcile tall',
        slug: `reconcile-tall-${randomUUID().slice(0, 8)}`,
        price: 100,
        width: 0.5,
        depth: 0.5,
        height: 2.5,
        anchorType: 'FLOOR',
        status: 'ACTIVE',
      },
    });
    const base = sceneWith(room.id, 1.25, 2);
    const design = await addDesign(room.id, 'ceiling', {
      ...base,
      items: [
        ...base.items,
        { id: randomUUID(), productId: tall.id, variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1.5 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
      ],
    });
    const res = await t
      .http()
      .patch(`/api/v1/rooms/${room.id}`)
      .set(bearer(token))
      .send({ ceilingHeight: 2.2, baseUpdatedAt: room.updatedAt })
      .expect(400);
    expect(res.body.code).toBe('ROOM_ITEMS_ABOVE_CEILING');
    expect(res.body.details.count).toBe(1);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).version).toBe(1);
    await t.http().patch(`/api/v1/rooms/${room.id}`).set(bearer(token)).send({ ceilingHeight: 3, baseUpdatedAt: room.updatedAt }).expect(200);
  });

  it('a draft-keyed finish survives the fan-out (the editor re-keys it on confirm)', async () => {
    const room = await newRoom('Reconcile draft');
    const design = await addDesign(room.id, 'draft', sceneWith(room.id, 1.25, 2, { openings: [{ openingId: 'draft-local-id', color: 'white' }] }));
    await move(room.id, room.updatedAt, room.openingId, 2).expect(200);
    const scene = (await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).scene as unknown as SceneDocument;
    expect(scene.openings).toEqual([{ openingId: 'draft-local-id', color: 'white' }]);
    expect(scene.curtainRails![0]!.offset).toBeCloseTo(1.85);
  });
});
