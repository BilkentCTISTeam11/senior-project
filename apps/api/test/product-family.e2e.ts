import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { SeoPagesController } from '../src/catalog/seo-pages.controller';
import { AppConfigService } from '../src/config/app-config.service';
import { perfBudget } from '../src/testing/perfBudget';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * CV2-05v-2a: the family read contract (cards, detail, lazy family route, editor batch, capability). Own fixtures only: a fresh approved
 * vendor with one 8-member visible family plus hidden siblings (INACTIVE, taken down, DRAFT, deleted), an ineffective family, a 40- and a
 * 41-member family, a standalone product and a bundle. Assertions locate cards by id so they hold with and without the 2b collapse.
 */
describe('product family read contract (CV2-05v-2a)', () => {
  let t: TestApp;
  const stamp = unique('cv2-05v-2a');
  const emails: string[] = [];
  let categoryId = '';
  let vendorId = '';
  let categorySlug = '';
  let bigCategoryId = '';
  let bigSlug = '';
  const ids: Record<string, string> = {};
  const slugs: Record<string, string> = {};
  const familyId = randomUUID();
  const smallFamilyId = randomUUID();
  const f40 = randomUUID();
  const f40b = randomUUID();
  const f41 = randomUUID();

  const get = (path: string) => t.http().get(`/api/v1${path}`);
  const asset = async (productId: string, n: number) =>
    t.prisma.asset3D.create({
      data: { productId, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}-${n}.glb`, version: 1, status: 'VALIDATED', isCurrent: true, boundsWidth: 1, boundsDepth: 1, boundsHeight: 1 },
    });
  const product = async (key: string, o: Record<string, unknown> = {}) => {
    const slug = `${stamp}-${key}`;
    const row = await t.prisma.product.create({
      data: { vendorId, categoryId, name: `Aile ${key} ${stamp}`, slug, price: 100, width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR', status: 'ACTIVE', ...o },
    });
    ids[key] = row.id;
    slugs[key] = slug;
    return row;
  };
  const member = (key: string, label: string, axis: string, sortOrder: number, o: Record<string, unknown> = {}) =>
    t.prisma.productFamilyMember.create({ data: { productId: ids[key]!, familyId, label, axis: axis as never, sortOrder, ...o } });

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const vendor = await registerVendor(t, `Family read vendor ${stamp}`);
    emails.push(vendor.email);
    vendorId = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendor.email } } })).id;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    categorySlug = `family-read-${stamp}`;
    categoryId = (await t.prisma.category.create({ data: { name: `Family read ${stamp}`, slug: categorySlug, depth: 0 } })).id;

    bigSlug = `family-big-${stamp}`;
    bigCategoryId = (await t.prisma.category.create({ data: { name: `Family big ${stamp}`, slug: bigSlug, depth: 0 } })).id;
    await t.prisma.productFamily.createMany({ data: [{ id: familyId, vendorId }, { id: smallFamilyId, vendorId }, { id: f40, vendorId }, { id: f40b, vendorId }, { id: f41, vendorId }] });
    // The main family: 8 visible members of every axis kind, then four hidden ones with extreme prices.
    await product('a1', { price: 100, colours: ['kirmizi'] });
    await product('a2', { price: 120, colours: ['gri'], materials: ['ahsap'] });
    await product('a3', { price: 150, width: 2 });
    await product('a4', { price: 110, materials: ['deri'] });
    await product('a5', { price: 130 });
    await product('a6', { price: 140 });
    await product('a7', { price: 105, width: 0.5 });
    await product('a8', { price: 160 });
    await product('h1', { price: 1, status: 'INACTIVE' });
    await product('h2', { price: 99999, takenDownAt: new Date(), takedownReason: 'test' });
    await product('h3', { price: 2, status: 'DRAFT' });
    await product('h4', { price: 3, deletedAt: new Date() });
    await product('h5', { price: 4, status: 'DRAFT', takenDownAt: new Date(), takedownReason: 'test' });
    await Promise.all(['a1', 'a2', 'a4', 'a5', 'a6', 'a7', 'a8', 'h1'].map((k, i) => asset(ids[k]!, i)));
    await t.prisma.productImage.createMany({
      data: ['a1', 'a5'].map((k) => ({ productId: ids[k]!, objectKey: `${stamp}/${k}.jpg`, url: `http://localhost/${stamp}/${k}.jpg`, sortOrder: 0 })),
    });
    await member('a1', 'Kırmızı', 'COLOUR', 0, { colourHex: '#ff0000', isDefault: true });
    await member('a2', 'Yeşil Meşe', 'COLOUR_MATERIAL', 1, { colourHex: '#00ff00' });
    await member('a3', 'Büyük', 'SIZE', 2);
    await member('a4', 'Deri', 'MATERIAL', 3);
    await member('a5', 'Seçenek 5', 'OTHER', 4);
    await member('a6', 'Mavi', 'COLOUR', 5, { colourHex: '#0000ff' });
    await member('a7', 'Küçük', 'SIZE', 6);
    await member('a8', 'Siyah 80', 'COLOUR_SIZE', 7, { colourHex: '#000000' });
    await member('h1', 'Pasif', 'COLOUR', 8, { colourHex: '#111111' });
    await member('h2', 'Kaldırıldı', 'COLOUR', 9, { colourHex: '#222222' });
    await member('h3', 'Taslak', 'COLOUR', 10, { colourHex: '#333333' });
    await member('h4', 'Silinmiş', 'COLOUR', 11, { colourHex: '#444444' });
    await member('h5', 'Taslak kaldırıldı', 'COLOUR', 12, { colourHex: '#555555' });

    // An ineffective family (one visible + one INACTIVE), a standalone product and a bundle.
    await product('s1');
    await product('s2', { status: 'INACTIVE' });
    await t.prisma.productFamilyMember.createMany({
      data: [
        { productId: ids.s1!, familyId: smallFamilyId, label: 'Tek', axis: 'COLOUR', colourHex: '#abcdef', isDefault: true, sortOrder: 0 },
        { productId: ids.s2!, familyId: smallFamilyId, label: 'Pasif', axis: 'COLOUR', colourHex: '#fedcba', sortOrder: 1 },
      ],
    });
    await product('solo');
    await product('bundle', { isBundle: true });

    // 40-, 40- and 41-member families (set-based inserts; the deferred trigger checks vendor and kind at COMMIT).
    for (const [fid, n, tag] of [[f40, 40, 'f40'], [f40b, 40, 'f40b'], [f41, 41, 'f41']] as const) {
      await t.prisma.$executeRaw`
        INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at)
        SELECT gen_random_uuid()::text, ${vendorId}, ${bigCategoryId}, 'Büyük aile ' || g || ' ' || ${stamp}, ${stamp} || '-' || ${tag} || '-' || g, 50 + g, 1, 1, 1, 'ACTIVE', now()
          FROM generate_series(1, ${n}::int) g`;
      await t.prisma.$executeRaw`
        INSERT INTO product_family_members (product_id, family_id, label, axis, is_default, sort_order)
        SELECT p.id, ${fid}, 'Seçenek ' || g, 'OTHER', g = 1, g
          FROM generate_series(1, ${n}::int) g JOIN products p ON p.slug = ${stamp} || '-' || ${tag} || '-' || g`;
    }
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId } });
    await t.prisma.productFamily.deleteMany({ where: { vendorId } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: { in: [categoryId, bigCategoryId] } } });
    await t.close();
  });

  it('reports family-read@1 on GET /health', async () => {
    const res = await get('/health').expect(200);
    expect(res.body.capabilities).toContain('family-read@1');
    expect(res.body.status).toBe('ok');
  });

  describe('cards', () => {
    let a1: Json;
    // After the 2b collapse a listing shows one member per family: a price window of exactly one member selects it as the card.
    const priceOf: Record<string, number> = { a3: 150, a5: 130 };
    const card = async (query: string, key: string): Promise<Json> => {
      const only = priceOf[key] !== undefined ? `&priceMin=${priceOf[key]}&priceMax=${priceOf[key]}` : '';
      const res = await get(`/products?category=${categorySlug}&pageSize=60${query}${only}`).expect(200);
      const found = (res.body.items as Json[]).find((c) => c.id === ids[key]);
      expect(found, `card ${key} is listed`).toBeDefined();
      return found!;
    };
    beforeAll(async () => {
      a1 = await card('', 'a1');
    });

    it('carries the family with the visible member count, union axis and the price range of visible members only', () => {
      expect(a1.family).toMatchObject({ id: familyId, memberCount: 8, axis: 'COLOUR_MATERIAL_SIZE', priceMin: 100, priceMax: 160 });
    });

    it('caps the swatches at 6 with the card product first, then sort_order', async () => {
      expect(a1.family.swatches.map((s: Json) => s.productId)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((k) => ids[k]));
      const a3 = await card('', 'a3');
      expect(a3.family.swatches.map((s: Json) => s.productId)).toEqual(['a3', 'a1', 'a2', 'a4', 'a5', 'a6'].map((k) => ids[k]));
    });

    it('draws a colour dot for colour members, a text chip for others and a photo chip exactly for the ordinal label', async () => {
      const a5 = await card('', 'a5');
      const chip = (c: Json, key: string) => c.family.swatches.find((s: Json) => s.productId === ids[key]);
      expect(chip(a5, 'a1')).toMatchObject({ label: 'Kırmızı', axis: 'COLOUR', colourHex: '#ff0000', chip: 'colour', has3d: true, thumbnailUrl: `http://localhost/${stamp}/a1.jpg` });
      expect(chip(a5, 'a3')).toMatchObject({ label: 'Büyük', colourHex: null, chip: 'text', has3d: false, thumbnailUrl: null });
      expect(chip(a5, 'a5')).toMatchObject({ label: 'Seçenek 5', axis: 'OTHER', chip: 'photo', thumbnailUrl: `http://localhost/${stamp}/a5.jpg` });
      for (const s of a5.family.swatches as Json[]) expect(s.chip === 'photo').toBe(s.label === 'Seçenek 5');
    });

    it('marks `matches` by the whole request predicate, and every visible member matches without one', async () => {
      expect(a1.family.swatches.every((s: Json) => s.matches)).toBe(true);
      const grey = await card('&colour=gri', 'a2');
      const matches = Object.fromEntries((grey.family.swatches as Json[]).map((s) => [s.productId, s.matches]));
      expect(matches[ids.a2!]).toBe(true);
      expect(Object.entries(matches).filter(([, v]) => v)).toHaveLength(1);
      const cheap = await card('&priceMax=120', 'a1');
      const byPrice = Object.fromEntries((cheap.family.swatches as Json[]).map((s) => [s.productId, s.matches]));
      expect([ids.a1, ids.a2].every((id) => byPrice[id!])).toBe(true);
      expect(byPrice[ids.a3!]).toBe(false);
    });

    it('never lists or counts a hidden sibling and never shows one in a swatch', async () => {
      const res = await get(`/products?category=${categorySlug}&pageSize=60`).expect(200);
      const listed = (res.body.items as Json[]).map((c) => c.id);
      for (const key of ['h1', 'h2', 'h3', 'h4']) expect(listed).not.toContain(ids[key]);
      const swatchIds = (res.body.items as Json[]).flatMap((c) => (c.family?.swatches ?? []).map((s: Json) => s.productId));
      for (const key of ['h1', 'h2', 'h3', 'h4']) expect(swatchIds).not.toContain(ids[key]);
    });

    it('has family null for a standalone product, a bundle and a family with fewer than two visible members', async () => {
      expect((await card('', 'solo')).family).toBeNull();
      expect((await card('', 'bundle')).family).toBeNull();
      expect((await card('', 's1')).family).toBeNull();
    });

    it('accepts exactly 40 members as a family; above 40 it is no family and every member lists as an ordinary card', async () => {
      const items: Json[] = [];
      let total = 0;
      for (let page = 1; page <= 3; page++) {
        const body = (await get(`/products?category=${bigSlug}&pageSize=60&page=${page}&sort=newest`).expect(200)).body;
        items.push(...(body.items as Json[]));
        total = body.total;
      }
      const in40 = items.filter((c) => (c.slug as string).includes('-f40-'));
      const in40b = items.filter((c) => (c.slug as string).includes('-f40b-'));
      const in41 = items.filter((c) => (c.slug as string).includes('-f41-'));
      // 40 members: one card each family; 41 members: no family, so all 41 products are listed and counted (nothing is hidden)
      expect(in40).toHaveLength(1);
      expect(in40b).toHaveLength(1);
      expect(in41).toHaveLength(41);
      expect(total).toBe(43);
      for (const c of in40) expect(c.family).toMatchObject({ id: f40, memberCount: 40 });
      for (const c of in41) expect(c.family).toBeNull();
      const tree = ((await get('/categories').expect(200)).body as Json[]).find((n) => n.slug === bigSlug)!;
      expect(tree.productCount).toBe(43);
    });

    it('omits a taken-down product from the favourites cards (cardsByIds regression)', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const userId = (await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id;
      await t.prisma.favorite.createMany({ data: [ids.a1!, ids.h2!, ids.h1!].map((productId) => ({ userId, productId })) });
      const res = await get('/favorites').set(bearer(user.accessToken)).expect(200);
      const favourite = (res.body as Json[]).map((c) => c.id);
      expect(favourite).toEqual([ids.a1]);
      expect((res.body as Json[])[0]!.family.memberCount).toBe(8);
    });

    it('refuses to save a taken-down product (consistent with the list) and still saves a visible one', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      await t.http().post(`/api/v1/favorites/${ids.h2}`).set(bearer(user.accessToken)).expect(404);
      await t.http().post(`/api/v1/favorites/${ids.a1}`).set(bearer(user.accessToken)).expect(201);
    });
  });

  describe('detail GET /products/:slug', () => {
    it('carries the family with selected = the requested product and the member shape', async () => {
      const res = await get(`/products/${slugs.a3}`).expect(200);
      expect(res.body.family).toMatchObject({ id: familyId, axis: 'COLOUR_MATERIAL_SIZE' });
      const members = res.body.family.members as Json[];
      expect(members.map((m) => m.productId)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'].map((k) => ids[k]));
      expect(members.filter((m) => m.selected).map((m) => m.productId)).toEqual([ids.a3]);
      expect(members[0]).toMatchObject({ slug: slugs.a1, label: 'Kırmızı', price: 100, currency: 'TRY', width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], available: true, matches: true });
      const body = JSON.stringify(res.body.family);
      for (const key of ['h1', 'h2', 'h3', 'h4']) expect(body).not.toContain(ids[key]!);
    });

    it('has family null without an effective family and 404 for a hidden product', async () => {
      expect((await get(`/products/${slugs.solo}`).expect(200)).body.family).toBeNull();
      expect((await get(`/products/${slugs.s1}`).expect(200)).body.family).toBeNull();
      await get(`/products/${slugs.h1}`).expect(404);
      await get(`/products/${slugs.h2}`).expect(404);
    });
  });

  describe('lazy GET /products/:id/family', () => {
    it('lists the visible members for a visible product', async () => {
      const res = await get(`/products/${ids.a6}/family`).expect(200);
      expect(res.body.id).toBe(familyId);
      expect((res.body.members as Json[]).map((m) => m.productId)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'].map((k) => ids[k]));
      expect((res.body.members as Json[]).filter((m) => m.selected).map((m) => m.productId)).toEqual([ids.a6]);
      expect(Object.keys(res.body.members[0]).sort()).toEqual(
        ['allowedAnchors', 'anchorType', 'available', 'axis', 'chip', 'colourHex', 'currency', 'depth', 'has3d', 'height', 'label', 'matches', 'price', 'productId', 'selected', 'slug', 'thumbnailUrl', 'width'],
      );
    });

    it('returns an INACTIVE or taken-down requested row only as available:false and never reveals other hidden siblings', async () => {
      for (const key of ['h1', 'h2']) {
        const res = await get(`/products/${ids[key]}/family`).expect(200);
        const members = res.body.members as Json[];
        expect(members).toHaveLength(9);
        expect(members.filter((m) => m.selected).map((m) => [m.productId, m.available])).toEqual([[ids[key], false]]);
        expect(members.filter((m) => !m.available)).toHaveLength(1);
        const other = key === 'h1' ? 'h2' : 'h1';
        expect(members.map((m) => m.productId)).not.toContain(ids[other]);
        expect(members.map((m) => m.productId)).not.toContain(ids.h3);
        expect(members.map((m) => m.productId)).not.toContain(ids.h4);
      }
    });

    it('answers null for a DRAFT (also a taken-down DRAFT) or deleted requested product, an unknown id, a standalone product and an ineffective family', async () => {
      for (const id of [ids.h3, ids.h4, ids.h5, randomUUID(), ids.solo, ids.s1, ids.s2]) {
        const res = await get(`/products/${id}/family`).expect(200);
        expect(res.body).toBeNull();
        expect(res.headers['content-type']).toMatch(/json/);
      }
    });

    it('fails closed above 40 members, rejects a non-uuid id and is a public route', async () => {
      const f41First = (await t.prisma.productFamilyMember.findFirstOrThrow({ where: { familyId: f41 }, orderBy: { sortOrder: 'asc' } })).productId;
      expect((await get(`/products/${f41First}/family`).expect(200)).body).toBeNull();
      const f40First = (await t.prisma.productFamilyMember.findFirstOrThrow({ where: { familyId: f40 }, orderBy: { sortOrder: 'asc' } })).productId;
      expect(((await get(`/products/${f40First}/family`).expect(200)).body.members as Json[]).length).toBe(40);
      await get('/products/not-a-uuid/family').expect(400);
    });
  });

  describe('editor batch GET /products/batch', () => {
    it('adds familyId, familyAxis and familyMemberCount; a withdrawn placed sibling keeps its familyId', async () => {
      const res = await get(`/products/batch?ids=${['a1', 'a3', 'h1', 'h2', 'h3', 'solo', 'bundle', 's1', 's2'].map((k) => ids[k]).join(',')}`).expect(200);
      const by = Object.fromEntries((res.body as Json[]).map((p) => [p.id, p]));
      expect(by[ids.a1!]).toMatchObject({ familyId, familyAxis: 'COLOUR', familyMemberCount: 8, available: true });
      expect(by[ids.a3!]).toMatchObject({ familyId, familyAxis: 'SIZE', familyMemberCount: 8 });
      expect(by[ids.h1!]).toMatchObject({ familyId, familyAxis: 'COLOUR', familyMemberCount: 8, available: false });
      expect(by[ids.h2!]).toMatchObject({ familyId, familyMemberCount: 8, available: false });
      expect(by[ids.h3!]).toMatchObject({ familyId, available: false });
      expect(by[ids.solo!]).toMatchObject({ familyId: null, familyAxis: null, familyMemberCount: 0 });
      expect(by[ids.bundle!]).toMatchObject({ familyId: null, familyAxis: null, familyMemberCount: 0 });
      expect(by[ids.s1!]).toMatchObject({ familyId: smallFamilyId, familyMemberCount: 1 });
      expect(by[ids.s2!]).toMatchObject({ familyId: smallFamilyId, familyMemberCount: 1, available: false });
    });

    it('keeps every member asset and recess data its own and adds nothing else sibling-related', async () => {
      const res = await get(`/products/batch?ids=${[ids.a1, ids.a2, ids.a3].join(',')}`).expect(200);
      const by = Object.fromEntries((res.body as Json[]).map((p) => [p.id, p]));
      const own = async (key: string) => (await t.prisma.asset3D.findFirst({ where: { productId: ids[key]! } }))?.id ?? null;
      expect(by[ids.a1!].asset.id).toBe(await own('a1'));
      expect(by[ids.a2!].asset.id).toBe(await own('a2'));
      expect(by[ids.a3!].asset).toBeNull();
      expect(by[ids.a3!].currentValidatedAsset).toBeNull();
      expect(Object.keys(by[ids.a1!]).filter((k) => /family/i.test(k)).sort()).toEqual(['familyAxis', 'familyId', 'familyMemberCount']);
    });

    it('stays one grouped query for 100 ids with 40-member families', async () => {
      const f40Ids = (await t.prisma.productFamilyMember.findMany({ where: { familyId: f40 }, select: { productId: true } })).map((m) => m.productId);
      const f40bIds = (await t.prisma.productFamilyMember.findMany({ where: { familyId: f40b }, select: { productId: true } })).map((m) => m.productId);
      const f41Ids = (await t.prisma.productFamilyMember.findMany({ where: { familyId: f41 }, select: { productId: true } })).map((m) => m.productId);
      const wanted = [...f40Ids, ...f40bIds, ...f41Ids].slice(0, 100);
      expect(wanted).toHaveLength(100);
      const started = Date.now();
      const res = await get(`/products/batch?ids=${wanted.join(',')}`).expect(200);
      expect(Date.now() - started).toBeLessThan(perfBudget(5000));
      expect(res.body).toHaveLength(100);
      for (const p of res.body as Json[]) {
        if (f40Ids.includes(p.id)) expect(p).toMatchObject({ familyId: f40, familyMemberCount: 40 });
        if (f40bIds.includes(p.id)) expect(p).toMatchObject({ familyId: f40b, familyMemberCount: 40 });
        if (f41Ids.includes(p.id)) expect(p).toMatchObject({ familyId: f41, familyMemberCount: 41 });
      }
    });
  });

  describe('canonical address (CV2-05v-8)', () => {
    it('a member page points to the default member; the default, an ineffective family and a 41-member one keep their own', async () => {
      const seo = t.app.get(SeoPagesController);
      const canonical = async (slug: string) => (await seo.loadProduct(slug))?.canonicalSlug;
      expect(await canonical(slugs.a3!)).toBe(slugs.a1);
      expect(await canonical(`${stamp}-f40-7`)).toBe(`${stamp}-f40-1`);
      for (const own of [slugs.a1!, slugs.s1!, slugs.solo!, `${stamp}-f41-7`]) expect(await canonical(own)).toBeUndefined();
    });

    it('the sitemap lists a family once, by its default member, and never a hidden sibling', async () => {
      const config = t.app.get(AppConfigService);
      const real = config.get.bind(config) as (key: string) => unknown;
      const spy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key === 'SEO_INDEXING' ? true : real(key))) as never);
      try {
        const res = await get('/seo/sitemap.xml').expect(200);
        const xml = res.text ?? String(res.body);
        const listed = [...xml.matchAll(/\/p\/([^<]+)<\/loc>/g)].map((m) => decodeURIComponent(m[1]!)).filter((slug) => slug.startsWith(stamp));
        const singles = ['a1', 's1', 'solo', 'bundle'].map((k) => slugs[k]!);
        const over = Array.from({ length: 41 }, (_, i) => `${stamp}-f41-${i + 1}`);
        expect(listed.sort()).toEqual([...singles, `${stamp}-f40-1`, `${stamp}-f40b-1`, ...over].sort());
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('exposes no source, provenance or licence data on the family blocks', async () => {
    const res = await get(`/products/${ids.a1}/family`).expect(200);
    expect(JSON.stringify(res.body)).not.toMatch(/source|provenance|licen[cs]e|vendorId|batch/i);
  });
});
