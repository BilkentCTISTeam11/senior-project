import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminToken,
  bearer,
  createTestApp,
  loginAs,
  registerUser,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/** Share parity (owner-approved 2026-11-07): a shared design prices its surface materials like the owner's cost list. */
describe('a shared design prices its surface materials', () => {
  let t: TestApp;
  let productId: string;
  let owner: string;
  let designId: string;
  let token: string;
  const stamp = unique('sharesurf');
  const api = '/api/v1';
  const shared = async () => (await t.http().get(`${api}/public/shares/${token}`).expect(200)).body;

  beforeAll(async () => {
    t = await createTestApp();
    const v = await registerVendor(t, `ShareSurf ${stamp}`);
    const admin = await adminToken(t);
    const me = await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200);
    await t.http().post(`${api}/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    const vendor = await loginAs(t, v.email, v.password);
    owner = (await registerUser(t)).accessToken;
    const leaf = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'fayans' } });
    const photo = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#b39977' } }).png().toBuffer();
    const created = await t
      .http()
      .post(`${api}/vendor/products`)
      .set(bearer(vendor))
      .send({
        name: `Fayans ${stamp}`,
        kind: 'SURFACE',
        categoryId: leaf.id,
        price: 100,
        width: 1,
        depth: 1,
        height: 0.01,
        anchorType: 'FLOOR',
        surface: { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1 },
      })
      .expect(201);
    productId = created.body.id;
    await t.http().post(`${api}/vendor/products/${productId}/images`).set(bearer(vendor)).attach('file', photo, 'p.png').expect(201);
    await t.http().post(`${api}/vendor/products/${productId}/surface-textures/color`).set(bearer(vendor)).attach('file', photo, 'c.png').expect(201);
    await t.http().post(`${api}/vendor/products/${productId}/activate`).set(bearer(vendor)).send({}).expect(201);
    const room = await t.http().post(`${api}/rooms/rect`).set(bearer(owner)).send({ name: 'Share room', width: 4, depth: 2, ceilingHeight: 2.5 }).expect(201);
    const design = await t.http().post(`${api}/designs`).set(bearer(owner)).send({ roomId: room.body.id, name: 'ShareSurf' }).expect(201);
    designId = design.body.id;
    await t
      .http()
      .put(`${api}/designs/${designId}`)
      .set(bearer(owner))
      .send({ baseVersion: 1, scene: { ...design.body.scene, floor: { key: 'floor/fayans', productId } } })
      .expect(200);
    const s = await t.http().post(`${api}/designs/${designId}/shares`).set(bearer(owner)).send({}).expect(201);
    token = s.body.token;
  });
  afterAll(async () => {
    await t?.close();
  });

  it('lists the floor surface line with the owner cost wastePct, quantity and total', async () => {
    const own = (await t.http().get(`${api}/designs/${designId}`).set(bearer(owner)).expect(200)).body.cost.surfaceLines;
    expect(own[0]).toMatchObject({ wastePct: 10, quantity: 8.8, total: 880 });
    const pub = (await shared()).design.cost.surfaceLines;
    expect(pub).toHaveLength(1);
    for (const key of ['area', 'wastePct', 'wasteSource', 'quantity', 'total'] as const) expect(pub[0][key]).toEqual(own[0][key]);
  });

  it('a hidden surface product is neither priced nor leaked on the share', async () => {
    await t.prisma.product.update({ where: { id: productId }, data: { takenDownAt: new Date() } });
    try {
      const body = await shared();
      expect(body.design.cost.surfaceLines).toEqual([]);
      expect(body.products.map((p: { id: string }) => p.id)).not.toContain(productId);
      expect(JSON.stringify(body.design.cost)).not.toContain(productId);
    } finally {
      await t.prisma.product.update({ where: { id: productId }, data: { takenDownAt: null } });
    }
  });
});
