import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueSlug } from '../src/catalog/product-identity';
import {
  adminToken,
  bearer,
  createTestApp,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/**
 * CV2-17 §5.1 / §7: the former-slug resolver of `GET /products/:slug` and `GET /products/:slug/credits` (200 with the canonical
 * slug, live slug first, same visibility rule, chains collapse via product_id) and the taken set of the API minter. Fixtures are
 * scoped to this run's stamp (one refold run + its redirect rows); no object storage is written.
 */
describe('product slug redirects (CV2-17)', () => {
  let t: TestApp;
  const stamp = unique('cv217');
  const emails: string[] = [];
  const runId = randomUUID();
  const products: string[] = [];
  let leafId = '';
  let vendorId = '';
  let pendingVendorId = '';
  const s = (name: string) => `${name}-${stamp}`;

  const makeProduct = (slug: string, extra: Record<string, unknown> = {}) =>
    t.prisma.product
      .create({
        data: {
          vendorId,
          categoryId: leafId,
          name: `Slug product ${slug}`,
          slug,
          price: 100,
          width: 1,
          depth: 1,
          height: 1,
          anchorType: 'FLOOR',
          status: 'ACTIVE',
          ...extra,
        },
      })
      .then((p) => (products.push(p.id), p));
  const redirect = (oldSlug: string, newSlug: string, productId: string) =>
    t.prisma.productSlugRedirect.create({
      data: { oldSlug, newSlug, productId, runId, reason: 'manual' },
    });
  const detail = (slug: string) => t.http().get(`/api/v1/products/${slug}`);
  const credits = (slug: string) => t.http().get(`/api/v1/products/${slug}/credits`);

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const on = await registerVendor(t, `Slug On ${stamp}`);
    const pending = await registerVendor(t, `Slug Pending ${stamp}`);
    emails.push(on.email, pending.email);
    const list = await t
      .http()
      .get('/api/v1/admin/vendors')
      .query({ status: 'PENDING', q: on.email })
      .set(bearer(admin));
    const row = list.body.items.find((v: { user: { email: string } }) => v.user.email === on.email);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${row.id}/approve`)
      .set(bearer(admin))
      .send({})
      .expect(201);
    vendorId = (
      await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: on.email } } })
    ).id;
    pendingVendorId = (
      await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: pending.email } } })
    ).id;
    const root = await t.prisma.category.create({
      data: { name: `Root ${stamp}`, slug: s('root'), depth: 0 },
    });
    leafId = (
      await t.prisma.category.create({
        data: { name: `Leaf ${stamp}`, slug: s('leaf'), depth: 1, parentId: root.id },
      })
    ).id;
    await t.prisma.slugRefoldRun.create({
      data: {
        id: runId,
        scope: 'manual',
        planSha256: 'a'.repeat(64),
        rowsSha256: 'b'.repeat(64),
        status: 'APPLIED',
        toolCommit: 'e2e',
        counts: {},
      },
    });
  });

  afterAll(async () => {
    try {
      await t.prisma.productSlugRedirect.deleteMany({ where: { runId } });
      await t.prisma.slugRefoldRun.deleteMany({ where: { id: runId } });
      await t.prisma.product.deleteMany({ where: { id: { in: products } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      for (const slug of [s('leaf'), s('root')])
        await t.prisma.category.deleteMany({ where: { slug } });
    } finally {
      await t.close();
    }
  });

  it('an old slug answers 200 with the canonical slug on detail and credits', async () => {
    const p = await makeProduct(s('altigen-mozaik'));
    await redirect(s('alt-gen-mozaik'), p.slug, p.id);
    const d = await detail(s('alt-gen-mozaik')).expect(200);
    expect(d.body.slug).toBe(p.slug);
    expect(d.body.id).toBe(p.id);
    const c = await credits(s('alt-gen-mozaik')).expect(200);
    expect(c.body.productSlug).toBe(p.slug);
    await detail(p.slug).expect(200);
  });

  it('the live slug wins over a redirect with the same text', async () => {
    const a = await makeProduct(s('live-a'));
    const b = await makeProduct(s('live-b'));
    await redirect(s('live-b'), a.slug, a.id); // invariant breach on purpose: b holds it live
    expect((await detail(s('live-b')).expect(200)).body.id).toBe(b.id);
    expect((await credits(s('live-b')).expect(200)).body.productSlug).toBe(b.slug);
  });

  it('a live slug of a hidden product is 404 and never falls through to a redirect', async () => {
    const a = await makeProduct(s('visible-target'));
    await makeProduct(s('hidden-holder'), { status: 'INACTIVE' });
    await redirect(s('hidden-holder'), a.slug, a.id);
    await detail(s('hidden-holder')).expect(404);
    await credits(s('hidden-holder')).expect(404);
  });

  it('chains collapse: a redirect to a product renamed later lands on its current slug', async () => {
    const p = await makeProduct(s('chain-v2'));
    await redirect(s('chain-v1'), p.slug, p.id);
    await t.prisma.product.update({ where: { id: p.id }, data: { slug: s('chain-v3') } });
    await redirect(s('chain-v2'), s('chain-v3'), p.id);
    for (const old of [s('chain-v1'), s('chain-v2')]) {
      expect((await detail(old).expect(200)).body.slug).toBe(s('chain-v3'));
      expect((await credits(old).expect(200)).body.productSlug).toBe(s('chain-v3'));
    }
  });

  it('a taken-down, deleted or unapproved-vendor target is 404 on both endpoints and never leaks its new slug', async () => {
    const takenDown = await makeProduct(s('td-new'), { takenDownAt: new Date() });
    const deleted = await makeProduct(s('del-new'), { deletedAt: new Date() });
    const inactive = await makeProduct(s('inactive-new'), { status: 'INACTIVE' });
    const unapproved = await makeProduct(s('unapproved-new'), { vendorId: pendingVendorId });
    for (const [old, p] of [
      [s('td-old'), takenDown],
      [s('del-old'), deleted],
      [s('inactive-old'), inactive],
      [s('unapproved-old'), unapproved],
    ] as const) {
      await redirect(old, p.slug, p.id);
      for (const slug of [old, p.slug]) {
        for (const res of [await detail(slug).expect(404), await credits(slug).expect(404)]) {
          expect(JSON.stringify(res.body)).not.toContain(p.slug);
          expect(res.body.code).toBe('NOT_FOUND');
        }
      }
    }
  });

  it('L2: the old slug of a hidden product and an unknown slug give the same 404 on both endpoints', async () => {
    const hidden = await makeProduct(s('l2-new'), { takenDownAt: new Date() });
    await redirect(s('l2-old'), hidden.slug, hidden.id);
    for (const get of [detail, credits]) {
      const viaRedirect = await get(s('l2-old')).expect(404);
      const unknown = await get(s('l2-nothing')).expect(404);
      expect(viaRedirect.body).toEqual(unknown.body);
      expect(Object.keys(viaRedirect.headers).sort()).toEqual(Object.keys(unknown.headers).sort());
    }
  });

  it('an unknown slug is still 404', async () => {
    await detail(s('nothing-here')).expect(404);
    await credits(s('nothing-here')).expect(404);
  });

  it('the API minter never re-mints a former slug (uniqueSlug skips redirect rows)', async () => {
    const p = await makeProduct(s('minted'));
    await redirect(s('taken-former'), p.slug, p.id);
    expect(await uniqueSlug(t.prisma, `taken former ${stamp}`)).toBe(`${s('taken-former')}-2`);
  });

  it('ON DELETE CASCADE: hard-deleting the product frees its old slug', async () => {
    const p = await makeProduct(s('cascade-new'));
    await redirect(s('cascade-old'), p.slug, p.id);
    await t.prisma.product.delete({ where: { id: p.id } });
    expect(
      await t.prisma.productSlugRedirect.findUnique({ where: { oldSlug: s('cascade-old') } }),
    ).toBeNull();
    expect(await uniqueSlug(t.prisma, `cascade old ${stamp}`)).toBe(s('cascade-old'));
  });
});
