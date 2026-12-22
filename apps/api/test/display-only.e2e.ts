import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_VENDOR_INPUT, PUBLIC_WHERE } from '../src/catalog/public-where';
import { isTestListingTitle, TEST_LISTING_PATTERN } from '@keyif/catalog-manifest/display-only';
import { Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * S5 (docs/tasks/catalog/S5-display-only-abo.md) against Postgres and the HTTP surface: a product of the Açık Katalog vendor is
 * public but display-only (flag on card and detail, no inquiry, no question); a "(test listing)" product and every product of a
 * vendor flagged `is_test` are absent from the list, the detail, the public predicates (sitemap, search) and the store map. The display-only vendor slug is
 * borrowed for this run (restored afterwards) when the database does not already hold it.
 */
describe('S5 display-only products and hidden test listings (real database)', () => {
  let t: TestApp;
  const stamp = unique('s5');
  const emails: string[] = [];
  const products: Record<'normal' | 'abo' | 'testListing' | 'testVendor', { id: string; slug: string }> = {} as never;
  const vendors = { normal: '', abo: '', test: '' };
  let categoryId = '';
  let restoreAbo: { id: string; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED'; contactPrefs: Prisma.JsonValue } | null = null;
  let customer = '';
  const api = '/api/v1';

  const vendorOf = async (email: string) =>
    (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email } }, select: { id: true } })).id;
  const product = async (key: keyof typeof products, vendorId: string, name: string, isTestListing = false) => {
    const slug = `${stamp}-${key.toLowerCase()}`;
    const p = await t.prisma.product.create({
      data: { vendorId, categoryId, name, slug, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', status: 'ACTIVE', isTestListing },
    });
    products[key] = { id: p.id, slug };
  };
  const listSlugs = async () => {
    const res = await t.http().get(`${api}/products`).query({ category: `${stamp}-cat`, pageSize: 50 }).expect(200);
    return new Map((res.body.items as { slug: string; displayOnly: boolean }[]).map((i) => [i.slug, i.displayOnly]));
  };

  beforeAll(async () => {
    t = await createTestApp();
    categoryId = (await t.prisma.category.create({ data: { name: `S5 ${stamp}`, slug: `${stamp}-cat`, depth: 0 } })).id;
    const normal = await registerVendor(t, `S5 Normal ${stamp}`);
    const test = await registerVendor(t, `S5 Test ${stamp}`);
    emails.push(normal.email, test.email);
    vendors.normal = await vendorOf(normal.email);
    vendors.test = await vendorOf(test.email);
    const existing = await t.prisma.vendorProfile.findUnique({ where: { slug: 'renoda-acik-katalog' }, select: { id: true, status: true, contactPrefs: true } });
    if (existing) {
      vendors.abo = existing.id;
      restoreAbo = existing;
    } else {
      const abo = await registerVendor(t, `S5 Abo ${stamp}`);
      emails.push(abo.email);
      vendors.abo = await vendorOf(abo.email);
      await t.prisma.vendorProfile.update({ where: { id: vendors.abo }, data: { slug: 'renoda-acik-katalog' } });
    }
    await t.prisma.vendorProfile.updateMany({ where: { id: { in: Object.values(vendors) } }, data: { status: 'APPROVED' } });
    // The display-only rule must not depend on the vendor's editable contact preferences.
    await t.prisma.vendorProfile.update({ where: { id: vendors.abo }, data: { contactPrefs: { inquiry: true } } });
    await t.prisma.vendorProfile.update({ where: { id: vendors.test }, data: { isTest: true } });
    await product('normal', vendors.normal, `S5 Chair ${stamp}`);
    await product('abo', vendors.abo, `S5 Sofa ${stamp}`);
    await product('testListing', vendors.normal, `S5 Lamp ${stamp} (test listing)`, true);
    await product('testVendor', vendors.test, `S5 Table ${stamp}`);
    customer = (await registerUser(t)).accessToken;
  });

  afterAll(async () => {
    try {
      const ids = Object.values(products).map((p) => p.id);
      await t.prisma.productQuestion.deleteMany({ where: { productId: { in: ids } } });
      await t.prisma.inquiryThread.deleteMany({ where: { productId: { in: ids } } });
      await t.prisma.product.deleteMany({ where: { id: { in: ids } } });
      if (restoreAbo)
        await t.prisma.vendorProfile.update({
          where: { id: restoreAbo.id },
          data: { status: restoreAbo.status, contactPrefs: restoreAbo.contactPrefs ?? Prisma.DbNull },
        });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { id: categoryId } });
    } finally {
      await t.close();
    }
  });

  it('list: the ABO product is public and display-only; test listings and test-vendor products are absent', async () => {
    const items = await listSlugs();
    expect(items.get(products.normal.slug)).toBe(false);
    expect(items.get(products.abo.slug)).toBe(true);
    expect(items.has(products.testListing.slug)).toBe(false);
    expect(items.has(products.testVendor.slug)).toBe(false);
  });

  it('detail: displayOnly on the ABO product; a test listing and a test-vendor product are 404', async () => {
    expect((await t.http().get(`${api}/products/${products.abo.slug}`).expect(200)).body.displayOnly).toBe(true);
    expect((await t.http().get(`${api}/products/${products.normal.slug}`).expect(200)).body.displayOnly).toBe(false);
    await t.http().get(`${api}/products/${products.testListing.slug}`).expect(404);
    await t.http().get(`${api}/products/${products.testVendor.slug}`).expect(404);
    await t.http().get(`${api}/vendors/${(await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendors.test } })).slug}`).expect(404);
  });

  it('editor batch: the ABO product is display-only; test rows are not available', async () => {
    const ids = [products.abo.id, products.testListing.id, products.testVendor.id].join(',');
    const res = await t.http().get(`${api}/products/batch`).query({ ids }).expect(200);
    const rows = (Array.isArray(res.body) ? res.body : res.body.items) as { id: string; displayOnly: boolean; available: boolean }[];
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(products.abo.id)).toMatchObject({ displayOnly: true, available: true });
    // The batch resolves ids of saved designs too, so the test rows are returned, but never as available.
    expect(by.get(products.testListing.id)).toMatchObject({ available: false });
    expect(by.get(products.testVendor.id)).toMatchObject({ available: false });
  });

  it('the predicates the sitemap and raw search use leave the test rows out (Prisma and SQL forms, real database)', async () => {
    // The sitemap is PUBLIC_PRODUCT_INPUT + PUBLIC_VENDOR_INPUT (seo.controller.ts); it is empty while SEO_INDEXING is off here.
    const prismaForm = await t.prisma.product.findMany({ where: { categoryId, ...PUBLIC_PRODUCT_INPUT }, select: { slug: true } });
    expect(prismaForm.map((p) => p.slug).sort()).toEqual([products.abo.slug, products.normal.slug].sort());
    const stores = await t.prisma.vendorProfile.findMany({ where: { id: { in: Object.values(vendors) }, ...PUBLIC_VENDOR_INPUT }, select: { id: true } });
    expect(stores.map((v) => v.id)).not.toContain(vendors.test);
    const sqlForm = await t.prisma.$queryRaw<{ slug: string }[]>(Prisma.sql`
      SELECT p.slug FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id WHERE ${PUBLIC_WHERE} AND p.category_id = ${categoryId}`);
    expect(sqlForm.map((p) => p.slug).sort()).toEqual([products.abo.slug, products.normal.slug].sort());
  });

  it('the backfill pattern behaves the same in Postgres as in TypeScript', async () => {
    const titles = ['Sofa (test listing)', 'Lamp ( TEST  Listing ), Grey', 'Testing bench', 'Listing table (test)'];
    const rows = await t.prisma.$queryRaw<{ title: string; hit: boolean }[]>(Prisma.sql`
      SELECT title, title ~* ${TEST_LISTING_PATTERN} AS hit FROM unnest(${titles}::text[]) AS title`);
    expect(Object.fromEntries(rows.map((r) => [r.title, r.hit]))).toEqual(
      Object.fromEntries(titles.map((title) => [title, isTestListingTitle(title)])),
    );
    expect(rows.filter((r) => r.hit)).toHaveLength(2);
  });

  it('the store map leaves the test vendor out', async () => {
    const testSlug = (await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendors.test } })).slug;
    const map = JSON.stringify((await t.http().get(`${api}/map/locations`).expect(200)).body);
    expect(map).not.toContain(testSlug);
    expect(map).not.toContain(vendors.test);
  });

  it('inquiry and question on the ABO product: 409 PRODUCT_DISPLAY_ONLY; a vendor-level inquiry: 409 VENDOR_DISPLAY_ONLY', async () => {
    const inquiry = await t.http().post(`${api}/inquiries`).set(bearer(customer)).send({ productId: products.abo.id, body: 'Satışta mı?' }).expect(409);
    expect(inquiry.body.code).toBe('PRODUCT_DISPLAY_ONLY');
    const vendorLevel = await t.http().post(`${api}/inquiries`).set(bearer(customer)).send({ vendorId: vendors.abo, body: 'Merhaba' }).expect(409);
    expect(vendorLevel.body.code).toBe('VENDOR_DISPLAY_ONLY');
    const question = await t.http().post(`${api}/products/${products.abo.id}/questions`).set(bearer(customer)).send({ body: 'Ölçüsü nedir?' }).expect(409);
    expect(question.body.code).toBe('PRODUCT_DISPLAY_ONLY');
    // A normal product still takes an inquiry.
    await t.http().post(`${api}/inquiries`).set(bearer(customer)).send({ productId: products.normal.id, body: 'Stokta mı?' }).expect(201);
  });
});
