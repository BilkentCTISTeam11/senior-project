import { randomUUID } from 'node:crypto';
import { type ArgumentsHost } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VendorProductsController } from '../src/catalog/vendor-products.controller';
import { HttpExceptionFilter } from '../src/common/http-exception.filter';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/** What the global filter answers for an error thrown by the real client (the shape the Prisma adapter produces). */
function filtered(error: unknown): { status: number; body: Record<string, unknown> } {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  new HttpExceptionFilter().catch(error, { switchToHttp: () => ({ getResponse: () => ({ status }) }) } as unknown as ArgumentsHost);
  return { status: status.mock.calls[0]![0] as number, body: json.mock.calls[0]![0] as Record<string, unknown> };
}
const thrown = async (action: () => Promise<unknown>): Promise<unknown> => {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('The database accepted a change it must refuse.');
};

/**
 * CV2-05v-2c: write-side guards of product families. Own fixtures only: a fresh approved vendor with a family of two ACTIVE
 * products, a standalone product, a second vendor's product, and a customer with a design.
 */
describe('product family write-side guards (CV2-05v-2c)', () => {
  let t: TestApp;
  const stamp = unique('cv2-05v-2c');
  const emails: string[] = [];
  let categoryId = '';
  let vendorId = '';
  let token = '';
  let familyId = '';
  let a = ''; // default member
  let b = ''; // sibling
  let solo = ''; // standalone product of the same vendor
  const patch = (id: string, body: Record<string, unknown>) => t.http().patch(`/api/v1/vendor/products/${id}`).set(bearer(token)).send(body);
  const row = (id: string) => t.prisma.product.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const vendor = await registerVendor(t, `Family vendor ${stamp}`);
    emails.push(vendor.email);
    vendorId = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendor.email } } })).id;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    token = await loginAs(t, vendor.email, vendor.password);
    categoryId = (await t.prisma.category.create({ data: { name: `Family leaf ${stamp}`, slug: `family-leaf-${stamp}`, depth: 0 } })).id;
    const create = async (label: string) => {
      const res = await t.http().post('/api/v1/vendor/products').set(bearer(token)).send({
        name: `${label} ${stamp}`, categoryId, price: 100, width: 0.4, depth: 0.4, height: 0.5, anchorType: 'FLOOR',
      }).expect(201);
      await t.prisma.product.update({ where: { id: res.body.id as string }, data: { status: 'ACTIVE' } });
      return res.body.id as string;
    };
    [a, b, solo] = [await create('Renk A'), await create('Renk B'), await create('Tek')];
    familyId = randomUUID();
    await t.prisma.productFamily.create({ data: { id: familyId, vendorId } });
    await t.prisma.productFamilyMember.createMany({
      data: [
        { productId: a, familyId, label: 'A', axis: 'OTHER', isDefault: true, sortOrder: 0 },
        { productId: b, familyId, label: 'B', axis: 'OTHER', sortOrder: 1 },
      ],
    });
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId } });
    await t.prisma.productFamily.deleteMany({ where: { vendorId } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  describe('vendor PATCH', () => {
    it('refuses to make a family member a bundle with 409 FAMILY_MEMBER_NOT_BUNDLE and writes nothing', async () => {
      const before = await row(a);
      const res = await patch(a, { isBundle: true, name: 'Renamed', price: 999 }).expect(409);
      expect(res.body).toEqual({ statusCode: 409, code: 'FAMILY_MEMBER_NOT_BUNDLE', message: expect.any(String) });
      expect(JSON.stringify(res.body)).not.toMatch(/product_family|23514|constraint/i);
      const after = await row(a);
      expect(after).toEqual(before);
      expect(await t.prisma.bundleMember.count({ where: { bundleProductId: a } })).toBe(0);
    });

    it('answers before the bundle validation, so a bad member list is not reported instead', async () => {
      const res = await patch(b, { isBundle: true, bundleMembers: [{ productId: randomUUID(), offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 }] }).expect(409);
      expect(res.body.code).toBe('FAMILY_MEMBER_NOT_BUNDLE');
    });

    it('still lets a member change otherwise, re-affirm isBundle false, and lets a standalone product become a bundle', async () => {
      await patch(a, { name: `Renk A2 ${stamp}`, isBundle: false }).expect(200);
      expect((await row(a)).name).toBe(`Renk A2 ${stamp}`);
      const bundle = await patch(solo, { isBundle: true, bundleMembers: [{ productId: a, offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 }] }).expect(200);
      expect(bundle.body.isBundle).toBe(true);
      await patch(solo, { isBundle: false }).expect(200);
    });

    it('maps the deferred trigger when the preflight is raced (membership appears after it)', async () => {
      // Another request attaches `solo` to the family right after this request's preflight passed: simulate by letting
      // the preflight see "no member", then adding the membership before the write commits.
      await t.prisma.productFamilyMember.create({ data: { productId: solo, familyId, label: 'Solo', axis: 'OTHER', sortOrder: 2 } });
      // The controller's own client is swapped for one whose preflight lookup finds no membership (the race), nothing else.
      const controller = t.app.get(VendorProductsController) as unknown as { prisma: unknown };
      const realClient = controller.prisma;
      try {
        controller.prisma = new Proxy(t.prisma, {
          get: (target, prop) => {
            if (prop === 'productFamilyMember') return { findUnique: async () => null };
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const res = await patch(solo, { isBundle: true, name: 'Should not stick', bundleMembers: [{ productId: a, offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0 }] });
        controller.prisma = realClient;
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('FAMILY_MEMBER_NOT_BUNDLE');
        const after = await row(solo);
        expect(after.isBundle).toBe(false);
        expect(after.name).not.toBe('Should not stick');
        expect(await t.prisma.bundleMember.count({ where: { bundleProductId: solo } })).toBe(0);
      } finally {
        controller.prisma = realClient;
        await t.prisma.productFamilyMember.deleteMany({ where: { productId: solo } });
      }
    });
  });

  describe('exception filter on the errors the real client throws', () => {
    it('not-bundle: plain update and interactive transaction (failed COMMIT) both map to FAMILY_MEMBER_NOT_BUNDLE', async () => {
      for (const attempt of [
        () => t.prisma.product.update({ where: { id: a }, data: { isBundle: true } }),
        () => t.prisma.$transaction(async (tx) => tx.product.update({ where: { id: b }, data: { isBundle: true } })),
      ]) {
        const out = filtered(await thrown(attempt));
        expect(out.status).toBe(409);
        expect(out.body.code).toBe('FAMILY_MEMBER_NOT_BUNDLE');
      }
      expect((await row(a)).isBundle).toBe(false);
      expect((await row(b)).isBundle).toBe(false);
    });

    it('object-only: attaching a SURFACE product maps to FAMILY_CONSTRAINT', async () => {
      const surface = await t.prisma.product.create({
        data: { vendorId, categoryId, name: `Yüzey ${stamp}`, slug: `yuzey-${stamp}`, price: 1, kind: 'SURFACE', width: 1, depth: 1, height: 0.01, anchorType: 'FLOOR',
          surface: { create: { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1 } } },
      });
      try {
        const out = filtered(await thrown(() => t.prisma.productFamilyMember.create({ data: { productId: surface.id, familyId, label: 'Yüzey', axis: 'OTHER', sortOrder: 5 } })));
        expect(out).toEqual({ status: 409, body: { statusCode: 409, code: 'FAMILY_CONSTRAINT', message: expect.any(String) } });
        expect(await t.prisma.productFamilyMember.count({ where: { productId: surface.id } })).toBe(0);
      } finally {
        await t.prisma.product.delete({ where: { id: surface.id } });
      }
    });

    it('vendor match: attaching another vendor\'s product maps to FAMILY_CONSTRAINT', async () => {
      const other = await t.prisma.vendorProfile.findFirstOrThrow({ where: { id: { not: vendorId } } });
      const foreign = await t.prisma.product.create({
        data: { vendorId: other.id, categoryId, name: `Yabancı ${stamp}`, slug: `yabanci-${stamp}`, price: 1, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' },
      });
      try {
        const out = filtered(await thrown(() => t.prisma.productFamilyMember.create({ data: { productId: foreign.id, familyId, label: 'Yabancı', axis: 'OTHER', sortOrder: 6 } })));
        expect(out).toEqual({ status: 409, body: { statusCode: 409, code: 'FAMILY_CONSTRAINT', message: expect.any(String) } });
      } finally {
        await t.prisma.product.delete({ where: { id: foreign.id } });
      }
    });

    it('vendor immutability of a product and of a family maps to FAMILY_CONSTRAINT', async () => {
      const other = await t.prisma.vendorProfile.findFirstOrThrow({ where: { id: { not: vendorId } } });
      const product = filtered(await thrown(() => t.prisma.product.update({ where: { id: b }, data: { vendorId: other.id } })));
      const fam = filtered(await thrown(() => t.prisma.productFamily.update({ where: { id: familyId }, data: { vendorId: other.id } })));
      for (const out of [product, fam]) expect(out).toEqual({ status: 409, body: { statusCode: 409, code: 'FAMILY_CONSTRAINT', message: expect.any(String) } });
      expect((await row(b)).vendorId).toBe(vendorId);
      expect((await t.prisma.productFamily.findUniqueOrThrow({ where: { id: familyId } })).vendorId).toBe(vendorId);
    });

    it('an unnamed 23514 (another CHECK) is not mapped', async () => {
      const out = filtered(await thrown(() => t.prisma.product.update({ where: { id: solo }, data: { width: -1 } })));
      expect(out.status).toBe(500);
      expect(out.body.code).toBe('INTERNAL_ERROR');
    });
  });

  describe('PLACE accounting for a same-id swap to a sibling', () => {
    let userToken = '';
    let userId = '';
    let designId = '';
    let base: Record<string, unknown>;
    let version = 1;
    let spot = { x: 2, z: 2 };
    const place = (productId: string) => t.prisma.interactionEvent.count({ where: { userId, productId, type: 'PLACE' } });
    const counter = async (id: string) => (await row(id)).placeCount;
    const scene = (productId: string, x = spot.x, z = spot.z) => ({
      ...base,
      items: [{ id: 'chair', productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }],
    });
    const save = async (productId: string, x?: number, z?: number) => {
      const res = await t.http().put(`/api/v1/designs/${designId}`).set(bearer(userToken)).send({ scene: scene(productId, x, z), baseVersion: version }).expect(200);
      version = res.body.version as number;
      return res.body;
    };
    const review = (productId: string) => t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(userToken)).send({ rating: 4, body: 'Rahat ve sağlam.' });

    beforeAll(async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      userToken = user.accessToken;
      userId = (await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id;
      const room = await t.http().post('/api/v1/rooms/from-template').set(bearer(userToken)).send({ templateKey: 'bedroom-small' }).expect(201);
      const polygon = room.body.document.floorPolygon as [number, number][];
      spot = {
        x: polygon.reduce((s, p) => s + p[0], 0) / polygon.length,
        z: polygon.reduce((s, p) => s + p[1], 0) / polygon.length,
      };
      const design = await t.http().post('/api/v1/designs').set(bearer(userToken)).send({ roomId: room.body.id, name: 'Swap' }).expect(201);
      designId = design.body.id as string;
      base = design.body.scene as Record<string, unknown>;
    });

    it('logs PLACE for a new item once, and nothing for an identical re-save or a move', async () => {
      await save(a);
      expect([await place(a), await counter(a)]).toEqual([1, 1]);
      await save(a);
      await save(a, spot.x + 0.1, spot.z);
      expect([await place(a), await counter(a)]).toEqual([1, 1]);
      expect([await place(b), await counter(b)]).toEqual([0, 0]);
    });

    it('does not let the user review a sibling they have not placed yet', async () => {
      const res = await review(b).expect(403);
      expect(res.body.code).toBe('REVIEW_NOT_ELIGIBLE');
    });

    it('logs PLACE for the new member once when the item keeps its id and swaps to a sibling', async () => {
      await save(b);
      expect([await place(b), await counter(b)]).toEqual([1, 1]);
      expect([await place(a), await counter(a)]).toEqual([1, 1]);
      await save(b);
      expect([await place(b), await counter(b)]).toEqual([1, 1]);
    });

    it('makes the swapped-to member reviewable', async () => {
      await review(b).expect(201);
    });

    it('counts A -> B -> A again when A comes back (accepted)', async () => {
      await save(a);
      expect([await place(a), await counter(a)]).toEqual([2, 2]);
      expect([await place(b), await counter(b)]).toEqual([1, 1]);
    });
  });
});
