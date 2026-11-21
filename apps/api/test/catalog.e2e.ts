import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/** FR-VND-01/02/05/06, FR-SUB-03, FR-CAT-01..05, FR-ACC-13 on products. */
describe('catalog: vendor listings and public discovery', () => {
  let t: TestApp;
  let vendorToken: string;
  let otherVendorToken: string;
  let leafId: string;
  let rootSlug: string;
  const stamp = unique('cat');
  const emails: string[] = []; // every account this run opens (vendors and the customer)

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const a = await registerVendor(t, `Kırmızı Koltuk Evi ${stamp}`);
    const b = await registerVendor(t, `Other Vendor ${stamp}`);
    emails.push(a.email, b.email);
    for (const email of [a.email, b.email]) {
      const pending = await t.http().get('/api/v1/admin/vendors').query({ status: 'PENDING', q: email }).set(bearer(admin));
      const row = pending.body.items.find((v: { user: { email: string } }) => v.user.email === email);
      await t.http().post(`/api/v1/admin/vendors/${row.id}/approve`).set(bearer(admin)).send({}).expect(201);
    }
    vendorToken = await loginAs(t, a.email, a.password);
    otherVendorToken = await loginAs(t, b.email, b.password);

    // Category tree for this run.
    const root = await t.prisma.category.create({ data: { name: `Mobilya ${stamp}`, slug: `mobilya-${stamp}`, depth: 0, roomTypes: ['OFFICE'] } });
    rootSlug = root.slug;
    const mid = await t.prisma.category.create({ data: { name: 'Oturma', slug: `oturma-${stamp}`, depth: 1, parentId: root.id } });
    const leaf = await t.prisma.category.create({ data: { name: 'Koltuk', slug: `koltuk-${stamp}`, depth: 2, roomTypes: ['LIVING'], parentId: mid.id } });
    leafId = leaf.id;
  });

  afterAll(async () => {
    // The suites share the dev database: remove what this run created (its accounts with their listings, the
    // category tree, the one-listing plan), so nothing shows up in the catalog or on the plan cards afterwards.
    try {
      await t.prisma.product.deleteMany({ where: { vendor: { user: { email: { in: emails } } } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      for (const slug of [`koltuk-${stamp}`, `oturma-${stamp}`, `mobilya-${stamp}`]) {
        await t.prisma.category.deleteMany({ where: { slug } });
      }
      await t.prisma.planDefinition.deleteMany({ where: { code: `vendor_tiny_${stamp}` } });
    } finally {
      await t.close();
    }
  });

  const baseProduct = () => ({
    name: `Kırmızı kadife koltuk ${stamp}`,
    description: 'Üç kişilik, yumuşak dokulu kadife koltuk.',
    categoryId: leafId,
    price: 12999.5,
    width: 2.1,
    depth: 0.9,
    height: 0.85,
    anchorType: 'FLOOR',
    materials: ['kadife', 'ahşap'],
    colours: ['kırmızı'],
    styleTags: ['modern'],
    externalUrl: 'https://example.com/koltuk',
    variants: [
      { name: 'Kırmızı', type: 'COLOUR', value: '#b3261e', priceDelta: 0 },
      { name: 'Antrasit', type: 'COLOUR', value: '#3a3a3a', priceDelta: 500 },
    ],
  });

  it('rejects a non-leaf category', async () => {
    const root = await t.prisma.category.findUniqueOrThrow({ where: { slug: rootSlug } });
    const res = await t.http().post('/api/v1/vendor/products').set(bearer(vendorToken)).send({ ...baseProduct(), categoryId: root.id }).expect(400);
    expect(res.body.code).toBe('CATEGORY_NOT_LEAF');
  });

  it('creates a DRAFT listing with variants, uploads a photo, publishes it, and it appears publicly', async () => {
    const created = await t.http().post('/api/v1/vendor/products').set(bearer(vendorToken)).send(baseProduct()).expect(201);
    expect(created.body.status).toBe('DRAFT');
    expect(created.body.variants).toHaveLength(2);
    const id = created.body.id as string;

    // Not public while DRAFT.
    await t.http().get(`/api/v1/products/${created.body.slug}`).expect(404);

    // Publishing without an image is refused.
    const noImage = await t.http().post(`/api/v1/vendor/products/${id}/activate`).set(bearer(vendorToken)).expect(400);
    expect(noImage.body.code).toBe('IMAGE_REQUIRED');

    // A real JPEG passes content inspection; a text file does not.
    const jpeg = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#c9643a' } }).jpeg().toBuffer();
    const img = await t.http().post(`/api/v1/vendor/products/${id}/images`).set(bearer(vendorToken)).attach('file', jpeg, 'photo.jpg').expect(201);
    expect(img.body.width).toBe(1600);
    expect(img.body.url).toMatch(/^http/);
    const bad = await t
      .http()
      .post(`/api/v1/vendor/products/${id}/images`)
      .set(bearer(vendorToken))
      .attach('file', Buffer.from('definitely not an image'), 'photo.jpg')
      .expect(400);
    expect(bad.body.code).toBe('IMAGE_INVALID');

    const active = await t.http().post(`/api/v1/vendor/products/${id}/activate`).set(bearer(vendorToken)).expect(201);
    expect(active.body.status).toBe('ACTIVE');

    const detail = await t.http().get(`/api/v1/products/${created.body.slug}`).expect(200);
    expect(detail.body.price).toBe(12999.5);
    expect(detail.body.images).toHaveLength(1);
    expect(detail.body.variants).toHaveLength(2);
    expect(detail.body.vendor.locations).toHaveLength(1);
    expect(detail.body.asset).toBeNull();
    expect(detail.body.externalUrl).toBe('https://example.com/koltuk');
  });

  it('full-text search tolerates Turkish character variants and filters combine (FR-CAT-04/05)', async () => {
    const byDotless = await t.http().get(`/api/v1/products?q=kirmizi koltuk&category=${rootSlug}`).expect(200);
    expect(byDotless.body.total).toBeGreaterThanOrEqual(1);
    expect(byDotless.body.items[0].name).toContain('Kırmızı');
    expect(byDotless.body.items[0].has3d).toBe(false);

    const byVendorName = await t.http().get(`/api/v1/products?q=Koltuk Evi ${stamp}`).expect(200);
    expect(byVendorName.body.total).toBeGreaterThanOrEqual(1);

    // Search as you type: the last word matches as a prefix, also past the stem ("koltuk" stems to 'kol').
    for (const typed of ['kırm', 'kirmizi kolt', 'Kırmızı Koltu', 'kirmizi k']) {
      const partial = await t.http().get(`/api/v1/products?q=${encodeURIComponent(typed)}&category=${rootSlug}`).expect(200);
      expect(partial.body.items.map((p: { name: string }) => p.name), typed).toContainEqual(expect.stringContaining('Kırmızı'));
    }
    // A word in quotes, a negated word and a finished query are not prefixes.
    const quoted = await t.http().get(`/api/v1/products?q=${encodeURIComponent('"kolt"')}&category=${rootSlug}`).expect(200);
    expect(quoted.body.total).toBe(0);
    const lone = await t.http().get(`/api/v1/products?q=k&category=${rootSlug}`).expect(200);
    expect(lone.body.total).toBe(0);

    const priced = await t.http().get(`/api/v1/products?category=${rootSlug}&priceMax=1000`).expect(200);
    expect(priced.body.total).toBe(0);

    const colour = await t.http().get(`/api/v1/products?category=${rootSlug}&colour=kırmızı&material=kadife&sort=price_asc`).expect(200);
    expect(colour.body.total).toBe(1);
    expect(colour.body.facets.colours).toContain('kırmızı');

    const has3d = await t.http().get(`/api/v1/products?category=${rootSlug}&has3d=true`).expect(200);
    expect(has3d.body.total).toBe(0);

    // §10: the editor's replace flow filters by anchorType so a swap stays placeable.
    const sameAnchor = await t.http().get(`/api/v1/products?category=${rootSlug}&anchorType=FLOOR`).expect(200);
    expect(sameAnchor.body.total).toBe(1);
    const otherAnchor = await t.http().get(`/api/v1/products?category=${rootSlug}&anchorType=WALL`).expect(200);
    expect(otherAnchor.body.total).toBe(0);

    const tree = await t.http().get('/api/v1/categories').expect(200);
    const root = tree.body.find((c: { slug: string }) => c.slug === rootSlug);
    expect(root.productCount).toBe(1);
    expect(root.children[0].children[0].productCount).toBe(1);
  });

  it('P3-2m review L3: an ENTRANCE room-type query returns the hallway categories; TERRACE and GARDEN the outdoor ones', async () => {
    const q = async (roomType: string) => (await t.http().get('/api/v1/products').query({ category: rootSlug, roomType }).expect(200)).body.total as number;
    expect(await q('ENTRANCE')).toBe(0);
    await t.prisma.category.update({ where: { id: leafId }, data: { roomTypes: ['LIVING', 'HALLWAY', 'OUTDOOR'] } });
    try {
      expect(await q('HALLWAY')).toBe(1);
      expect(await q('ENTRANCE')).toBe(1);
      expect(await q('TERRACE')).toBe(1);
      expect(await q('GARDEN')).toBe(1);
    } finally {
      await t.prisma.category.update({ where: { id: leafId }, data: { roomTypes: ['LIVING'] } });
    }
  });

  it('combines room types with category and inherits ancestor tags without sibling leakage', async () => {
    const sibling = await t.prisma.category.create({ data: { name: 'Kitchen sibling', slug: `room-sibling-${stamp}`, parentId: (await t.prisma.category.findUniqueOrThrow({ where: { slug: rootSlug } })).id, depth: 1, roomTypes: ['KITCHEN'] } });
    try {
      for (const roomType of ['LIVING', 'OFFICE']) {
        const result = await t.http().get('/api/v1/products').query({ category: rootSlug, roomType }).expect(200);
        expect(result.body.total).toBe(1);
      }
      const excluded = await t.http().get('/api/v1/products').query({ category: rootSlug, roomType: 'KITCHEN' }).expect(200);
      expect(excluded.body.total).toBe(0);
      await t.http().get('/api/v1/products').query({ roomType: 'unknown' }).expect(400);
      await t.http().get('/api/v1/products').query({ roomType: ['LIVING', 'KITCHEN'] }).expect(400);
      const tree = await t.http().get('/api/v1/categories').expect(200);
      const root = tree.body.find((c: { slug: string }) => c.slug === rootSlug);
      expect(root.roomTypes).toEqual(['LIVING', 'KITCHEN', 'OFFICE']);
      const middle = root.children.find((node: { slug: string }) => node.slug === `oturma-${stamp}`);
      expect(middle.children.find((node: { id: string }) => node.id === leafId).roomTypes).toEqual(['LIVING', 'OFFICE']);
      // Canonical roots are present even while this suite also creates its own fixtures.
      expect(tree.body.filter((c: { slug: string }) => ['oturma-grubu', 'masalar', 'sandalyeler', 'yatak-odasi', 'depolama', 'aydinlatma', 'dekorasyon', 'beyaz-esya', 'elektronik', 'iklimlendirme', 'banyo', 'mutfak', 'ofis', 'bahce-balkon', 'cocuk-odasi', 'yapi-elemanlari', 'yuzey-malzemeleri'].includes(c.slug))).toHaveLength(17);
    } finally {
      await t.prisma.category.delete({ where: { id: sibling.id } });
    }
  });

  it('matches a product on a non-leaf category when only a descendant has the room tag', async () => {
    const root = await t.prisma.category.findUniqueOrThrow({ where: { slug: rootSlug } });
    const leafProduct = await t.prisma.product.findFirstOrThrow({ where: { categoryId: leafId, status: 'ACTIVE' } });
    // Legacy listings can remain on a parent after the tree grows; bypass vendor leaf validation.
    const parentProduct = await t.prisma.product.create({
      data: {
        vendorId: leafProduct.vendorId,
        categoryId: root.id,
        name: `Legacy parent listing ${stamp}`,
        slug: `legacy-parent-${stamp}`,
        price: 10,
        width: 1,
        height: 1,
        depth: 1,
        status: 'ACTIVE',
      },
    });
    try {
      expect(root.roomTypes).not.toContain('LIVING');
      const result = await t.http().get('/api/v1/products').query({ category: rootSlug, roomType: 'LIVING' }).expect(200);
      expect(result.body.items.map((product: { id: string }) => product.id)).toContain(parentProduct.id);
      const excluded = await t.http().get('/api/v1/products').query({ category: rootSlug, roomType: 'LAUNDRY' }).expect(200);
      expect(excluded.body.items.map((product: { id: string }) => product.id)).not.toContain(parentProduct.id);
    } finally {
      await t.prisma.product.delete({ where: { id: parentProduct.id } });
    }
  });

  it('another vendor cannot read or edit the listing (404) and an end user cannot reach vendor routes (403)', async () => {
    const mine = await t.http().get('/api/v1/vendor/products').set(bearer(vendorToken)).expect(200);
    const id = mine.body.items[0].id as string;
    await t.http().get(`/api/v1/vendor/products/${id}`).set(bearer(otherVendorToken)).expect(404);
    await t.http().patch(`/api/v1/vendor/products/${id}`).set(bearer(otherVendorToken)).send({ price: 1 }).expect(404);
    await t.http().post(`/api/v1/vendor/products/${id}/deactivate`).set(bearer(otherVendorToken)).expect(404);
    const u = await registerUser(t);
    emails.push(u.email);
    await t.http().get('/api/v1/vendor/products').set(bearer(u.accessToken)).expect(403);
  });

  it('enforces the listing quota at activation (FR-SUB-03)', async () => {
    // Shrink this vendor's plan to 1 active listing.
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(vendorToken)).expect(200);
    const tiny = await t.prisma.planDefinition.upsert({
      where: { code: `vendor_tiny_${stamp}` },
      create: { code: `vendor_tiny_${stamp}`, audience: 'VENDOR', name: 'Tiny', listingQuota: 1 },
      update: {},
    });
    await t.prisma.vendorProfile.update({ where: { id: me.body.id }, data: { planId: tiny.id } });

    const second = await t.http().post('/api/v1/vendor/products').set(bearer(vendorToken)).send({ ...baseProduct(), name: `İkinci ürün ${stamp}` }).expect(201);
    const jpeg = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
    await t.http().post(`/api/v1/vendor/products/${second.body.id}/images`).set(bearer(vendorToken)).attach('file', jpeg, 'p.jpg').expect(201);
    const blocked = await t.http().post(`/api/v1/vendor/products/${second.body.id}/activate`).set(bearer(vendorToken)).expect(403);
    expect(blocked.body.code).toBe('QUOTA_EXCEEDED');
  });

  it('edits variants by id and soft-deletes; deleted listings vanish publicly', async () => {
    const mine = await t.http().get('/api/v1/vendor/products?status=ACTIVE').set(bearer(vendorToken)).expect(200);
    const id = mine.body.items[0].id as string;
    const detail = await t.http().get(`/api/v1/vendor/products/${id}`).set(bearer(vendorToken)).expect(200);
    const keep = detail.body.variants[0];
    const upd = await t
      .http()
      .patch(`/api/v1/vendor/products/${id}`)
      .set(bearer(vendorToken))
      .send({ price: 13999, variants: [{ id: keep.id, name: 'Bordo', type: 'COLOUR', value: '#7a1f1a' }, { name: 'Yeşil', type: 'COLOUR', value: '#2f7a4f', priceDelta: 250 }] })
      .expect(200);
    expect(upd.body.price).toBe(13999);
    expect(upd.body.variants.map((v: { name: string }) => v.name).sort()).toEqual(['Bordo', 'Yeşil']);

    await t.http().delete(`/api/v1/vendor/products/${id}`).set(bearer(vendorToken)).expect(204);
    await t.http().get(`/api/v1/products/${detail.body.slug}`).expect(404);
    const mineAfter = await t.http().get('/api/v1/vendor/products').set(bearer(vendorToken)).expect(200);
    expect(mineAfter.body.items.find((p: { id: string }) => p.id === id)).toBeUndefined();
  });
});
