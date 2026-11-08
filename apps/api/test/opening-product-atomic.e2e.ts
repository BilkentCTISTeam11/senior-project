import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type SceneDocument } from '@keyif/scene-schema';
import { RoomsService } from '../src/rooms/rooms.service';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';

/** CV2-16d0c: `POST /designs/:id/opening-product` applies the opening patch, the fan-out and the product in one transaction. */
describe('atomic opening product pick (CV2-16d0c)', () => {
  let t: TestApp;
  let token: string;
  let userId: string;
  let curtainId: string;
  let windowProduct: string;
  let doorProduct: string;
  const STANDOFF = 0.22; // CURTAIN_RAIL_STANDOFF

  const windowOf = (offset: number, width = 1.2) => ({ wallIndex: 0, type: 'WINDOW', width, height: 1.2, sillHeight: 0.9, offset, swing: 'NONE' });
  const sceneWith = (roomId: string, railOffset: number, curtainX: number): SceneDocument => ({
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
  });
  const patch1500 = { width: 1.5, height: 1.4, offset: 1.25, sillHeight: 0.9 };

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
  const pick = (designId: string, body: Record<string, unknown>) =>
    t.http().post(`/api/v1/designs/${designId}/opening-product`).set(bearer(token)).send(body);
  const sceneOf = async (designId: string) => (await t.prisma.design.findUniqueOrThrow({ where: { id: designId } })).scene as unknown as SceneDocument;
  const roomOf = (roomId: string) => t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });

  beforeAll(async () => {
    t = await createTestApp();
    const user = await registerUser(t);
    token = user.accessToken;
    await t.http().post('/api/v1/users/me/plan').set(bearer(token)).send({ planCode: 'user_premium_monthly' }).expect(201);
    userId = (await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id;
    const vendor = await registerVendor(t);
    const vendorProfile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendor.email } } });
    await t.prisma.vendorProfile.update({ where: { id: vendorProfile.id }, data: { status: 'APPROVED' } });
    const make = async (slug: string, name: string, width: number, height: number, opening?: { openingType: 'DOOR' | 'WINDOW'; operation: 'FIXED' | 'SINGLE_LEAF'; sillHeight?: number }) =>
      (
        await t.prisma.product.create({
          data: {
            vendorId: vendorProfile.id,
            categoryId: (await t.prisma.category.findUniqueOrThrow({ where: { slug } })).id,
            name,
            slug: `${name.toLowerCase().replace(/\W+/g, '-')}-${randomUUID().slice(0, 8)}`,
            price: 1000,
            width,
            depth: 0.1,
            height,
            anchorType: 'WALL',
            status: 'ACTIVE',
            ...(opening ? { opening: { create: opening } } : {}),
          },
        })
      ).id;
    curtainId = await make('perde', 'Atomic perde', 1.4, 2.1);
    windowProduct = await make('pencere', 'Atomic pencere', 1.5, 1.4, { openingType: 'WINDOW', operation: 'FIXED', sillHeight: 0.9 });
    doorProduct = await make('kapi', 'Atomic kapi', 0.9, 2.1, { openingType: 'DOOR', operation: 'SINGLE_LEAF', sillHeight: 0 });
  });
  // The plan caps live rooms: every test builds its own, so the earlier ones are retired first.
  beforeEach(async () => {
    await t.prisma.room.updateMany({ where: { userId, isTemplate: false, deletedAt: null }, data: { deletedAt: new Date() } });
  });
  afterAll(async () => {
    await t?.close();
  });

  it('applies the room patch, the fan-out and the product together; the response carries the design and the room', async () => {
    const room = await newRoom('Atomic success');
    const open = await addDesign(room.id, 'open', sceneWith(room.id, 1.25, 2));
    const other = await addDesign(room.id, 'other', sceneWith(room.id, 1.25, 2));
    const res = await pick(open.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1, baseUpdatedAt: room.updatedAt, patch: patch1500 }).expect(200);

    const opening = res.body.room.document.openings[0];
    expect(opening).toMatchObject({ id: room.openingId, width: 1.5, height: 1.4, offset: 1.25, sillHeight: 0.9 });
    expect(res.body.design.scene.openings).toEqual([{ openingId: room.openingId, productId: windowProduct }]);
    expect(res.body.design.cost.lines).toEqual(expect.arrayContaining([expect.objectContaining({ itemId: `opening:${room.openingId}`, productId: windowProduct })]));
    // the fan-out moved the rail in both designs (window centre 2.0 -> 2.0, width grew by 0.3: the rail lengthens), the other one has no product
    expect((await sceneOf(open.id)).openings).toEqual([{ openingId: room.openingId, productId: windowProduct }]);
    expect((await sceneOf(other.id)).openings ?? []).toEqual([]);
    expect((await sceneOf(other.id)).curtainRails![0]!.length).toBeCloseTo(1.8);
    expect((await sceneOf(open.id)).curtainRails![0]!.length).toBeCloseTo(1.8);
    // the open design was written by the fan-out and by the product step in the same transaction
    expect(res.body.design.version).toBe((await t.prisma.design.findUniqueOrThrow({ where: { id: open.id } })).version);
    expect(res.body.room.designVersions.map((d: { id: string }) => d.id).sort()).toEqual([open.id, other.id].sort());
    expect((await roomOf(room.id)).updatedAt.toISOString()).toBe(res.body.room.updatedAt);
  });

  it('a pick that changes no geometry only sets the product; clearing it removes the finish again', async () => {
    const room = await newRoom('Atomic same size');
    const design = await addDesign(room.id, 'same', emptyScene(room.id));
    const same = { width: 1.2, height: 1.2, offset: 1.4, sillHeight: 0.9 };
    const res = await pick(design.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1, patch: same }).expect(200);
    expect(res.body.design.version).toBe(2);
    const cleared = await pick(design.id, { openingId: room.openingId, productId: null, baseVersion: 2 }).expect(200);
    expect(cleared.body.design.scene.openings ?? []).toEqual([]);
  });

  it('a patch the room refuses (taller than the ceiling) leaves the room and every design unchanged', async () => {
    const room = await newRoom('Atomic ceiling');
    const design = await addDesign(room.id, 'ceil', sceneWith(room.id, 1.25, 2));
    const before = await roomOf(room.id);
    const res = await pick(design.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1, patch: { ...patch1500, height: 2.0 } }).expect(400);
    expect(res.body.code).toBe('OPENING_ABOVE_CEILING');
    expect(await roomOf(room.id)).toEqual(before);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).version).toBe(1);
  });

  it('a product of the wrong type is refused with OPENING_PRODUCT_INVALID before anything is written', async () => {
    const room = await newRoom('Atomic wrong type');
    const design = await addDesign(room.id, 'wrong', sceneWith(room.id, 1.25, 2));
    const before = await roomOf(room.id);
    for (const productId of [doorProduct, '00000000-0000-4000-8000-000000000099']) {
      const res = await pick(design.id, { openingId: room.openingId, productId, baseVersion: 1, patch: patch1500 }).expect(422);
      expect(res.body.code).toBe('OPENING_PRODUCT_INVALID');
    }
    expect(await roomOf(room.id)).toEqual(before);
    expect((await sceneOf(design.id)).curtainRails![0]!.length).toBeCloseTo(1.5);
  });

  it('a failure at the last step (the product write) rolls back the room and the fan-out', async () => {
    const room = await newRoom('Atomic rollback');
    const open = await addDesign(room.id, 'open', sceneWith(room.id, 1.25, 2));
    const other = await addDesign(room.id, 'other', sceneWith(room.id, 1.25, 2));
    const before = await roomOf(room.id);
    // A trigger refuses only the write that stores the product, which runs after the room update and the fan-out.
    await t.prisma.$executeRawUnsafe(`
      CREATE FUNCTION cv216_fail_finish() RETURNS trigger AS $$
      BEGIN
        IF NEW.scene::text LIKE '%"productId": "${windowProduct}"%' AND NEW.scene -> 'openings' IS NOT NULL THEN RAISE EXCEPTION 'forced failure'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await t.prisma.$executeRawUnsafe('CREATE TRIGGER cv216_fail_finish BEFORE UPDATE ON designs FOR EACH ROW EXECUTE FUNCTION cv216_fail_finish()');
    try {
      await pick(open.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1, patch: patch1500 }).expect(500);
    } finally {
      await t.prisma.$executeRawUnsafe('DROP TRIGGER cv216_fail_finish ON designs');
      await t.prisma.$executeRawUnsafe('DROP FUNCTION cv216_fail_finish()');
    }
    expect(await roomOf(room.id)).toEqual(before);
    for (const d of [open, other]) {
      const row = await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } });
      expect(row.version).toBe(1);
      expect((row.scene as unknown as SceneDocument).curtainRails![0]!.length).toBeCloseTo(1.5);
    }
  });

  it('a stale design version (VERSION_CONFLICT) or a stale room (ROOM_CHANGED) writes nothing', async () => {
    const room = await newRoom('Atomic stale');
    const design = await addDesign(room.id, 'stale', sceneWith(room.id, 1.25, 2));
    const before = await roomOf(room.id);
    const stale = await pick(design.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 7, patch: patch1500 }).expect(409);
    expect(stale.body).toMatchObject({ code: 'VERSION_CONFLICT', details: { currentVersion: 1 } });
    const changed = await pick(design.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1, baseUpdatedAt: '2020-01-01T00:00:00.000Z', patch: patch1500 }).expect(409);
    expect(changed.body.code).toBe('ROOM_CHANGED');
    expect(await roomOf(room.id)).toEqual(before);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).version).toBe(1);
  });

  it('a design saved meanwhile (stamp changed) rolls everything back as ROOM_DESIGNS_CHANGED', async () => {
    const room = await newRoom('Atomic stamp');
    const design = await addDesign(room.id, 'stamp', sceneWith(room.id, 1.25, 2));
    const before = await roomOf(room.id);
    const service = t.app.get(RoomsService) as unknown as { reconcileDesigns: (...a: unknown[]) => Promise<unknown> };
    const real = service.reconcileDesigns.bind(service);
    const spy = vi.spyOn(service, 'reconcileDesigns').mockImplementation(async (...a: unknown[]) => {
      const out = await real(...a);
      await t.prisma.design.create({ data: { userId, roomId: room.id, name: 'saved meanwhile', scene: emptyScene(room.id) as never } });
      return out;
    });
    const res = await pick(design.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1, patch: patch1500 }).expect(409);
    spy.mockRestore();
    expect(res.body.code).toBe('ROOM_DESIGNS_CHANGED');
    expect(await roomOf(room.id)).toEqual(before);
    expect((await sceneOf(design.id)).openings ?? []).toEqual([]);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).version).toBe(1);
  });

  it('OPENING_PRODUCT_AS_ITEM: a new door product placed as a wall item is blocked; a stored one still saves (warning)', async () => {
    const room = await newRoom('Atomic as item');
    const asItem = (): SceneDocument => ({
      ...emptyScene(room.id),
      items: [
        { id: randomUUID(), productId: doorProduct, variantId: null, assetVersion: 1, position: { x: 3.4, y: 0, z: 0.05 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' },
      ],
    });
    const fresh = await addDesign(room.id, 'fresh', emptyScene(room.id));
    const blocked = await t.http().put(`/api/v1/designs/${fresh.id}`).set(bearer(token)).send({ baseVersion: 1, scene: asItem() }).expect(400);
    expect(blocked.body.code).toBe('PLACEMENT_BLOCKED');
    expect(JSON.stringify(blocked.body.details)).toContain('OPENING_PRODUCT_AS_ITEM');
    const stored = await addDesign(room.id, 'stored', asItem());
    const saved = await t.http().put(`/api/v1/designs/${stored.id}`).set(bearer(token)).send({ baseVersion: 1, scene: stored.scene }).expect(200);
    expect(saved.body.validation.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OPENING_PRODUCT_AS_ITEM', severity: 'WARNING' })]));
  });

  /** A window or door product of any state, for the refusal tests. */
  async function product(
    over: { status?: 'DRAFT' | 'ACTIVE'; takenDownAt?: Date; vendorId?: string; opening?: Record<string, unknown>; slug?: string; width?: number; height?: number } = {},
  ) {
    const vendor = over.vendorId ?? (await t.prisma.product.findUniqueOrThrow({ where: { id: windowProduct } })).vendorId;
    return t.prisma.product.create({
      data: {
        vendorId: vendor,
        categoryId: (await t.prisma.category.findUniqueOrThrow({ where: { slug: over.slug ?? 'pencere' } })).id,
        name: `Refusal ${randomUUID().slice(0, 6)}`,
        slug: `refusal-${randomUUID().slice(0, 8)}`,
        price: 1000,
        width: over.width ?? 1.5,
        depth: 0.1,
        height: over.height ?? 1.4,
        anchorType: 'WALL',
        status: over.status ?? 'ACTIVE',
        ...(over.takenDownAt ? { takenDownAt: over.takenDownAt } : {}),
        opening: { create: (over.opening ?? { openingType: 'WINDOW', operation: 'FIXED', sillHeight: 0.9 }) as never },
      },
    });
  }

  it('refuses a foreign user\'s design (404) and a design whose room is not the caller\'s (404); nothing is written', async () => {
    const room = await newRoom('Atomic foreign');
    const design = await addDesign(room.id, 'mine', sceneWith(room.id, 1.25, 2));
    const other = await registerUser(t);
    const before = await roomOf(room.id);
    await t.http().post(`/api/v1/designs/${design.id}/opening-product`).set(bearer(other.accessToken))
      .send({ openingId: room.openingId, productId: windowProduct, baseVersion: 1, patch: patch1500 }).expect(404);
    // a design of this user that points at somebody else's room
    const otherUser = await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } });
    const strangerRoom = (await t.http().post('/api/v1/rooms/rect').set(bearer(other.accessToken)).send({ name: 'Stranger', width: 4, depth: 3, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    const crossed = await t.prisma.design.create({ data: { userId, roomId: strangerRoom, name: 'crossed', scene: emptyScene(strangerRoom) as never } });
    await pick(crossed.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1 }).expect(404);
    void otherUser;
    expect(await roomOf(room.id)).toEqual(before);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } })).version).toBe(1);
  });

  it('refuses a DRAFT, a taken-down and an unapproved-vendor product (422) and writes nothing', async () => {
    const room = await newRoom('Atomic states');
    const design = await addDesign(room.id, 'states', sceneWith(room.id, 1.25, 2));
    const pending = await registerVendor(t);
    const pendingProfile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: pending.email } } });
    const draft = await product({ status: 'DRAFT' });
    const down = await product({ takenDownAt: new Date() });
    const unapproved = await product({ vendorId: pendingProfile.id });
    const before = await roomOf(room.id);
    for (const p of [draft, down, unapproved]) {
      const res = await pick(design.id, { openingId: room.openingId, productId: p.id, baseVersion: 1, patch: patch1500 }).expect(422);
      expect(res.body.code).toBe('OPENING_PRODUCT_INVALID');
    }
    expect(await roomOf(room.id)).toEqual(before);
    expect((await sceneOf(design.id)).curtainRails![0]!.length).toBeCloseTo(1.5);
  });

  it('refuses a variant that belongs to another product (422)', async () => {
    const room = await newRoom('Atomic variant');
    const design = await addDesign(room.id, 'variant', emptyScene(room.id));
    const mine = await product();
    const foreign = await product();
    const foreignVariant = await t.prisma.productVariant.create({ data: { productId: foreign.id, name: 'Ceviz', type: 'COLOUR', value: '#654321', priceDelta: 50 } });
    const own = await t.prisma.productVariant.create({ data: { productId: mine.id, name: 'Beyaz', type: 'COLOUR', value: '#ffffff', priceDelta: 0 } });
    const before = await roomOf(room.id);
    const res = await pick(design.id, { openingId: room.openingId, productId: mine.id, variantId: foreignVariant.id, baseVersion: 1, patch: patch1500 }).expect(422);
    expect(res.body.code).toBe('OPENING_PRODUCT_INVALID');
    expect(await roomOf(room.id)).toEqual(before);
    await pick(design.id, { openingId: room.openingId, productId: mine.id, variantId: own.id, baseVersion: 1, patch: patch1500 }).expect(200);
  });

  it('F1: a save that lands between the initial check and the fan-out load is a VERSION_CONFLICT and rolls everything back', async () => {
    const room = await newRoom('Atomic interleave');
    const design = await addDesign(room.id, 'inter', sceneWith(room.id, 1.25, 2));
    const before = await roomOf(room.id);
    const service = t.app.get(RoomsService) as unknown as { loadRoomDesigns: (...a: unknown[]) => Promise<unknown> };
    const real = service.loadRoomDesigns.bind(service);
    const spy = vi.spyOn(service, 'loadRoomDesigns').mockImplementation(async (...a: unknown[]) => {
      await t.prisma.$executeRaw`UPDATE designs SET version = version + 1 WHERE id = ${design.id}`; // another save, before the load
      return real(...a);
    });
    const res = await pick(design.id, { openingId: room.openingId, productId: windowProduct, baseVersion: 1, patch: patch1500 }).expect(409);
    spy.mockRestore();
    expect(res.body).toMatchObject({ code: 'VERSION_CONFLICT', details: { currentVersion: 2 } });
    expect(await roomOf(room.id)).toEqual(before);
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: design.id } });
    expect(row.version).toBe(2);
    expect((row.scene as unknown as SceneDocument).curtainRails![0]!.length).toBeCloseTo(1.5);
  });

  it('F2: a sliding door whose track would block an item is refused (422 OPENING_PRODUCT_BLOCKED) and rolled back; without the item it lands', async () => {
    const created = await t.http().post('/api/v1/rooms/rect').set(bearer(token)).send({ name: 'Atomic slide', width: 4, depth: 3, ceilingHeight: 2.7 }).expect(201);
    const patched = await t.http().patch(`/api/v1/rooms/${created.body.id}`).set(bearer(token))
      .send({ openings: [{ wallIndex: 0, type: 'DOOR', width: 1.6, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' }], baseUpdatedAt: created.body.updatedAt }).expect(200);
    const roomId = created.body.id as string;
    const openingId = patched.body.document.openings[0].id as string;
    const slider = await product({ slug: 'kapi', width: 1.6, height: 2.1, opening: { openingType: 'DOOR', operation: 'SLIDING', sillHeight: 0, slideDepth: 0.1, stackHint: 'LEFT' } });
    const slide = { width: 1.6, height: 2.1, offset: 1, sillHeight: 0, swing: 'INWARD_LEFT' };
    const withItem: SceneDocument = {
      ...emptyScene(roomId),
      items: [{ id: randomUUID(), productId: curtainId, variantId: null, assetVersion: 1, position: { x: 1.4, y: 1, z: 0.05 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' }],
    };
    const blocked = await addDesign(roomId, 'blocked', withItem);
    const before = await roomOf(roomId);
    const res = await pick(blocked.id, { openingId, productId: slider.id, baseVersion: 1, patch: slide }).expect(422);
    expect(res.body.code).toBe('OPENING_PRODUCT_BLOCKED');
    expect(res.body.details.issues[0]).toMatchObject({ code: 'DOOR_SLIDE_CLEARANCE', severity: 'BLOCK' });
    expect(await roomOf(roomId)).toEqual(before);
    expect((await t.prisma.design.findUniqueOrThrow({ where: { id: blocked.id } })).version).toBe(1);
    // the same door on a design without the item is fine
    const free = await addDesign(roomId, 'free', emptyScene(roomId));
    await pick(free.id, { openingId, productId: slider.id, baseVersion: 1, patch: slide }).expect(200);
  });
});
