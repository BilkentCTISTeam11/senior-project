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

/** CV2-18 §6.2: designs.service prices an M2 surface with the CATEGORY default (fayans 10 %), then the vendor override, and an inquiry snapshot carries `wastePct`. */
describe('CV2-18 waste factor in the design cost and the inquiry snapshot', () => {
  let t: TestApp;
  let vendor: string;
  let user: string;
  let productId: string;
  let designId: string;
  let scene: Record<string, unknown>;
  const stamp = unique('waste');
  const api = '/api/v1';

  beforeAll(async () => {
    t = await createTestApp();
    const v = await registerVendor(t, `Waste ${stamp}`);
    const admin = await adminToken(t);
    const me = await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200);
    await t
      .http()
      .post(`${api}/admin/vendors/${me.body.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    vendor = await loginAs(t, v.email, v.password);
    user = (await registerUser(t)).accessToken;
    const leaf = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'fayans' } });
    const photo = await sharp({
      create: { width: 32, height: 16, channels: 3, background: '#b39977' },
    })
      .png()
      .toBuffer();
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
    await t
      .http()
      .post(`${api}/vendor/products/${productId}/images`)
      .set(bearer(vendor))
      .attach('file', photo, 'p.png')
      .expect(201);
    await t
      .http()
      .post(`${api}/vendor/products/${productId}/surface-textures/color`)
      .set(bearer(vendor))
      .attach('file', photo, 'c.png')
      .expect(201);
    await t
      .http()
      .post(`${api}/vendor/products/${productId}/activate`)
      .set(bearer(vendor))
      .send({})
      .expect(201);
    const room = await t
      .http()
      .post(`${api}/rooms/rect`)
      .set(bearer(user))
      .send({ name: 'Waste room', width: 4, depth: 2, ceilingHeight: 2.5 })
      .expect(201);
    const design = await t
      .http()
      .post(`${api}/designs`)
      .set(bearer(user))
      .send({ roomId: room.body.id, name: 'Waste' })
      .expect(201);
    designId = design.body.id;
    scene = { ...design.body.scene, floor: { key: 'floor/fayans', productId } };
    await t
      .http()
      .put(`${api}/designs/${designId}`)
      .set(bearer(user))
      .send({ baseVersion: 1, scene })
      .expect(200);
  });
  afterAll(async () => {
    // Leave no committed pack size behind: other suites assert NULL waste/pack on existing rows.
    if (productId) await t.prisma.productSurfaceSpec.update({ where: { productId }, data: { wastePct: null, packM2: null } });
    await t?.close();
  });
  const cost = async () =>
    (await t.http().get(`${api}/designs/${designId}`).set(bearer(user)).expect(200)).body.cost
      .surfaceLines[0];

  it('a saved fayans floor bills the category default of 10 %', async () => {
    expect(await cost()).toMatchObject({
      area: 8,
      wastePct: 10,
      wasteSource: 'category',
      quantity: 8.8,
      total: 880,
    });
  });
  it('a vendor override replaces the default, and 0 is honoured', async () => {
    await t.prisma.productSurfaceSpec.update({ where: { productId }, data: { wastePct: 5 } });
    expect(await cost()).toMatchObject({
      wastePct: 5,
      wasteSource: 'vendor',
      quantity: 8.4,
      total: 840,
    });
    await t.prisma.productSurfaceSpec.update({ where: { productId }, data: { wastePct: 0 } });
    expect(await cost()).toMatchObject({ wastePct: 0, quantity: 8, total: 800 });
  });
  it('an inquiry snapshot contains wastePct (and packs when the product has a pack size)', async () => {
    await t.prisma.productSurfaceSpec.update({
      where: { productId },
      data: { wastePct: null, packM2: 1.2 },
    });
    const thread = await t
      .http()
      .post(`${api}/inquiries`)
      .set(bearer(user))
      .send({ productId, body: 'Fayans fire payı?' })
      .expect(201);
    const msg = await t
      .http()
      .post(`${api}/inquiries/${thread.body.thread.id}/messages`)
      .set(bearer(user))
      .send({ body: 'Tasarımım ekte.', designId })
      .expect(201);
    const line = msg.body.attachedDesign.summary.surfaceLines[0];
    expect(line).toMatchObject({ wastePct: 10, packs: 8, packM2: 1.2, quantity: 9.6, total: 960 });
  });
});
