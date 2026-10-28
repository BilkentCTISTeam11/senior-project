import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/** Task 50-A: door/window products fitted into a room's openings ("Ürünle değiştir"). */
describe('opening products in designs', () => {
  let t: TestApp;
  let user: string;
  let doorOpeningId: string;
  let doorProduct: { id: string; price: number };
  let windowProductId: string;
  let design: { id: string; scene: Record<string, unknown> };

  beforeAll(async () => {
    t = await createTestApp();
    user = (await registerUser(t)).accessToken;
    // The seed's demo doors and windows (46a) — ACTIVE, with an opening spec.
    const seeded = async (openingType: 'DOOR' | 'WINDOW') =>
      t.prisma.product.findFirstOrThrow({
        where: { status: 'ACTIVE', deletedAt: null, opening: { openingType } },
        orderBy: { createdAt: 'asc' },
      });
    const door = await seeded('DOOR');
    doorProduct = { id: door.id, price: Number(door.price) };
    windowProductId = (await seeded('WINDOW')).id;
    const room = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(user))
      .send({ name: 'Opening products room', width: 4, depth: 3, ceilingHeight: 2.6 })
      .expect(201);
    const patched = await t
      .http()
      .patch(`/api/v1/rooms/${room.body.id}`)
      .set(bearer(user))
      .send({
        openings: [
          { wallIndex: 0, type: 'DOOR', width: Number(door.width), height: Number(door.height), sillHeight: 0, offset: 1, swing: 'NONE' },
        ],
      })
      .expect(200);
    doorOpeningId = patched.body.document.openings[0].id;
    const created = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(user))
      .send({ roomId: room.body.id, name: 'Opening products' })
      .expect(201);
    design = created.body;
  });
  afterAll(async () => {
    await t?.close();
  });

  it('saves a door product on a door and prices it like a placed item', async () => {
    const saved = await t
      .http()
      .put(`/api/v1/designs/${design.id}`)
      .set(bearer(user))
      .send({
        baseVersion: 1,
        scene: { ...design.scene, openings: [{ openingId: doorOpeningId, productId: doorProduct.id }] },
      })
      .expect(200);
    expect(saved.body.cost.lines).toEqual([
      expect.objectContaining({ itemId: `opening:${doorOpeningId}`, productId: doorProduct.id, unitPrice: doorProduct.price }),
    ]);
    expect(saved.body.cost.total).toBe(doorProduct.price);
    design = saved.body;
  });

  it('rejects a window product on a door, and an unknown product', async () => {
    for (const productId of [windowProductId, '00000000-0000-4000-8000-000000000099']) {
      const wrong = await t
        .http()
        .put(`/api/v1/designs/${design.id}`)
        .set(bearer(user))
        .send({ baseVersion: 2, scene: { ...design.scene, openings: [{ openingId: doorOpeningId, productId }] } })
        .expect(422);
      expect(wrong.body.code).toBe('OPENING_PRODUCT_INVALID');
    }
  });

  it('keeps saving an unchanged door product after it is delisted, and stops pricing it', async () => {
    await t.prisma.product.update({ where: { id: doorProduct.id }, data: { status: 'INACTIVE' } });
    try {
      const saved = await t
        .http()
        .put(`/api/v1/designs/${design.id}`)
        .set(bearer(user))
        .send({ baseVersion: 2, scene: design.scene })
        .expect(200);
      expect(saved.body.cost.lines).toEqual([]);
      expect(saved.body.cost.unpriced).toEqual([`opening:${doorOpeningId}`]);
    } finally {
      await t.prisma.product.update({ where: { id: doorProduct.id }, data: { status: 'ACTIVE' } });
    }
  });
});
