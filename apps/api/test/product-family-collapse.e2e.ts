import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { expectNoDuplicateFamilies } from './helpers/families';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const SEC = 1000;
const MIN = 60_000;
const DAY = 86_400_000;

/**
 * CV2-05v-2b: one card per family in listings, home, vendor page, counts, the category tree and "other from vendor". Own fixtures only:
 *   FA  old anchor family (fa1 default 300 TRY, fa2 100 TRY grey, fa3 fresh blue 200 TRY, plus an INACTIVE and a taken-down sibling),
 *   FB  all-fresh family whose default (fb1) has no 3D model,
 *   FC  family split across two leaves whose default (fc1) is taken down,
 *   s1/s2 standalone products, one hidden standalone product.
 * R is the root category, L1/L2 its leaves.
 */
describe('one card per family (CV2-05v-2b)', () => {
  let t: TestApp;
  const stamp = unique('cv2-05v-2b');
  const tok = Array.from(randomBytes(10), (b) => String.fromCharCode(97 + (b % 26))).join('');
  const emails: string[] = [];
  const ids: Record<string, string> = {};
  const slugs: Record<string, string> = {};
  let vendorId = '';
  let vendorSlug = '';
  let rootId = '';
  let l1Id = '';
  let l2Id = '';
  let rootSlug = '';
  let l1Slug = '';
  let l2Slug = '';
  let moduleId = '';
  let adminId = '';
  const families: Record<'FA' | 'FB' | 'FC', string> = { FA: '', FB: '', FC: '' };
  const mine = () => new Set(Object.values(ids));
  const get = (path: string) => t.http().get(`/api/v1${path}`);
  const list = async (query: string): Promise<Json> => (await get(`/products?${query}`).expect(200)).body as Json;
  const idsOf = (cards: Json[]) => cards.map((c) => c.id as string);
  const keyOf = (id: string) => Object.entries(ids).find(([, v]) => v === id)?.[0] ?? id;
  const names = (cards: Json[]) => idsOf(cards).map(keyOf);
  const base = (extra = '') => `category=${rootSlug}&pageSize=60${extra}`;

  const add = async (key: string, category: string, o: { price?: number; ageMs?: number; status?: string; takenDown?: boolean; place?: number; colours?: string[]; model?: boolean } = {}) => {
    const slug = `${stamp}-${key}`;
    const row = await t.prisma.product.create({
      data: {
        vendorId, categoryId: category, name: `${tok} ${key}`, slug, price: o.price ?? 100, width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR',
        status: (o.status ?? 'ACTIVE') as never, placeCount: o.place ?? 0, colours: o.colours ?? [],
        createdAt: new Date(Date.now() - (o.ageMs ?? 0)), ...(o.takenDown ? { takenDownAt: new Date(), takedownReason: 'test' } : {}),
      },
    });
    ids[key] = row.id;
    slugs[key] = slug;
    if (o.model !== false) {
      await t.prisma.asset3D.create({ data: { productId: row.id, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}-${key}.glb`, version: 1, status: 'VALIDATED', isCurrent: true, boundsWidth: 1, boundsDepth: 1, boundsHeight: 1 } });
    }
  };
  const join = (fam: 'FA' | 'FB' | 'FC', key: string, label: string, sortOrder: number, isDefault = false, hex: string | null = null) =>
    t.prisma.productFamilyMember.create({ data: { productId: ids[key]!, familyId: families[fam], label, axis: hex ? 'COLOUR' : 'SIZE', colourHex: hex, isDefault, sortOrder } });

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    adminId = (await t.prisma.user.findFirstOrThrow({ where: { role: 'ADMIN' } })).id;
    const vendor = await registerVendor(t, `Collapse vendor ${stamp}`);
    emails.push(vendor.email);
    const profile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: vendor.email } } });
    vendorId = profile.id;
    vendorSlug = profile.slug;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    rootSlug = `collapse-r-${stamp}`;
    l1Slug = `collapse-a-${stamp}`;
    l2Slug = `collapse-b-${stamp}`;
    rootId = (await t.prisma.category.create({ data: { name: `Collapse root ${stamp}`, slug: rootSlug, depth: 0 } })).id;
    l1Id = (await t.prisma.category.create({ data: { name: `Collapse A ${stamp}`, slug: l1Slug, depth: 1, parentId: rootId } })).id;
    l2Id = (await t.prisma.category.create({ data: { name: `Collapse B ${stamp}`, slug: l2Slug, depth: 1, parentId: rootId } })).id;

    // FA: old anchor, fresh blue sibling, hidden siblings with extreme prices.
    await add('fa1', l1Id, { price: 300, ageMs: 40 * DAY, place: 20, colours: ['kirmizi'] });
    await add('fa2', l1Id, { price: 100, ageMs: 40 * DAY - MIN, colours: ['gri'] });
    await add('fa3', l1Id, { price: 200, ageMs: 5 * SEC, place: 999, colours: ['mavi'], model: false });
    await add('fa4', l1Id, { price: 1, ageMs: 40 * DAY, status: 'INACTIVE' });
    await add('fa5', l1Id, { price: 99999, ageMs: 40 * DAY, takenDown: true });
    // FB: all fresh, default without a model.
    await add('fb1', l1Id, { price: 500, ageMs: 40 * SEC, model: false });
    await add('fb2', l1Id, { price: 400, ageMs: 39 * SEC });
    await add('fb3', l1Id, { price: 450, ageMs: 38 * SEC });
    // FC: split over two leaves, default taken down.
    await add('fc1', l1Id, { price: 10, ageMs: 20 * DAY, takenDown: true });
    await add('fc2', l1Id, { price: 700, ageMs: 20 * DAY, place: 10 });
    await add('fc3', l2Id, { price: 600, ageMs: 20 * DAY - MIN });
    // standalone
    await add('s1', l1Id, { price: 150, ageMs: 10 * DAY, place: 30, colours: ['gri', 'mavi'] });
    await add('s2', l2Id, { price: 200, ageMs: 10 * SEC, place: 40 });
    await add('hidden', l1Id, { ageMs: SEC, status: 'INACTIVE' });

    for (const fam of ['FA', 'FB', 'FC'] as const) {
      families[fam] = (await t.prisma.productFamily.create({ data: { id: crypto.randomUUID(), vendorId } })).id;
    }
    await join('FA', 'fa1', 'Kırmızı', 0, true, '#ff0000');
    await join('FA', 'fa2', 'Gri', 1, false, '#888888');
    await join('FA', 'fa3', 'Mavi', 2, false, '#0000ff');
    await join('FA', 'fa4', 'Pasif', 3, false, '#111111');
    await join('FA', 'fa5', 'Kaldırıldı', 4, false, '#222222');
    await join('FB', 'fb1', 'Boy 1', 0, true);
    await join('FB', 'fb2', 'Boy 2', 1);
    await join('FB', 'fb3', 'Boy 3', 2);
    await join('FC', 'fc1', 'Ön', 0, true);
    await join('FC', 'fc2', 'Orta', 1);
    await join('FC', 'fc3', 'Arka', 2);

    const module = await t.prisma.homeModule.create({
      data: { type: 'NEW_ARRIVALS', title: `Yeni ${stamp}`, status: 'ACTIVE', // the limit is far above the demo seed (45 products, all inside the window and possibly newer than the fixtures), so the
      // assertions below look at this suite's own ids only and do not depend on the seed's age
      config: { days: 3, limit: 500 }, sortOrder: -1000, updatedById: adminId },
    });
    moduleId = module.id;
  });

  afterAll(async () => {
    if (moduleId) await t.prisma.homeModule.deleteMany({ where: { id: moduleId } });
    await t.prisma.product.deleteMany({ where: { vendorId } });
    await t.prisma.productFamily.deleteMany({ where: { vendorId } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: { in: [l1Id, l2Id] } } });
    await t.prisma.category.deleteMany({ where: { id: rootId } });
    await t.close();
  });

  it('reports family-collapse@1 (and family-read@1) on GET /health', async () => {
    const res = await get('/health').expect(200);
    expect(res.body.capabilities).toEqual(expect.arrayContaining(['family-read@1', 'family-collapse@1']));
  });

  describe('GET /products', () => {
    const NON_REPS = ['fa2', 'fa3', 'fb2', 'fb3', 'fc3'];

    it('shows each family once, counts it once and picks the default member (the anchor) unfiltered', async () => {
      const body = await list(base());
      expect(body.total).toBe(5);
      expect(body.items).toHaveLength(5);
      expectNoDuplicateFamilies(body.items, NON_REPS.map((k) => ids[k]!));
      // FA -> anchor fa1 (default); FB -> fb1 (default, no model is fine unfiltered); FC -> default is taken down, lowest visible order fc2
      expect(names(body.items).sort()).toEqual(['fa1', 'fb1', 'fc2', 's1', 's2']);
      const fa = (body.items as Json[]).find((c) => c.id === ids.fa1)!;
      expect(fa.family).toMatchObject({ id: families.FA, memberCount: 3, priceMin: 100, priceMax: 300 });
      expect(fa.family.swatches.map((s: Json) => s.productId)).toEqual([ids.fa1, ids.fa2, ids.fa3]);
    });

    it('relevance without q ranks by the representative and ends in the id', async () => {
      // place counts of the representatives: s2 40, s1 30, fa1 20, fc2 10, fb1 0; fa3 (999) is a sibling and must not lift FA
      expect(names((await list(base())).items)).toEqual(['s2', 's1', 'fa1', 'fc2', 'fb1']);
    });

    it('newest orders by the FAMILY age: an old anchor with a fresh sibling stays old', async () => {
      // ages: s2 10 s, FB 40 s, s1 10 d, FC 20 d, FA 40 d (fa3 is fresh but FA is judged by its oldest visible member)
      expect(names((await list(base('&sort=newest'))).items)).toEqual(['s2', 'fb1', 's1', 'fc2', 'fa1']);
    });

    it('newest with a colour filter that selects a later sibling does not move the old family to the top', async () => {
      // only fa3 (fresh, blue) of FA matches, s1 (10 days) too: the family is still 40 days old, so s1 comes first
      const body = await list(base('&sort=newest&colour=mavi'));
      expect(body.total).toBe(2);
      expect(names(body.items)).toEqual(['s1', 'fa3']);
    });

    it('price sorts pick the cheapest / dearest member of the family', async () => {
      const asc = await list(base('&sort=price_asc'));
      // fc3 (600) is cheaper than fc2 (700); fb2 400 is the cheapest of FB; fa2 100 of FA (hidden 1 and 99999 never count)
      expect(names(asc.items)).toEqual(['fa2', 's1', 's2', 'fb2', 'fc3']);
      const desc = await list(base('&sort=price_desc'));
      expect(names(desc.items)).toEqual(['fc2', 'fb1', 'fa1', 's2', 's1']);
    });

    it('a colour filter returns the family through the member that matches (exact vocabulary tokens)', async () => {
      const grey = await list(base('&colour=gri'));
      expect(grey.total).toBe(2);
      expect(names(grey.items).sort()).toEqual(['fa2', 's1']);
      expect((grey.items as Json[]).find((c) => c.id === ids.fa2)!.family.swatches.filter((s: Json) => s.matches).map((s: Json) => s.productId)).toEqual([ids.fa2]);
      expect(names((await list(base('&colour=mavi'))).items).sort()).toEqual(['fa3', 's1']);
    });

    it('has3d skips a member without a model: the representative of FB becomes fb2', async () => {
      const body = await list(base('&has3d=true'));
      expect(body.total).toBe(5);
      expect(names(body.items).sort()).toEqual(['fa1', 'fb2', 'fc2', 's1', 's2']);
    });

    it('a text query finds the family once and matches every member', async () => {
      const body = await list(`category=${rootSlug}&pageSize=60&q=${tok}`);
      expect(body.total).toBe(5);
      expectNoDuplicateFamilies(body.items);
      // the facet set is computed over the matched members
      expect(body.facets.colours).toEqual(expect.arrayContaining(['gri', 'mavi', 'kirmizi']));
    });

    it.each(['relevance', 'newest', 'price_asc', 'price_desc'])('%s is stable across pages (no repeat, no gap)', async (sort) => {
      const whole = idsOf((await list(base(`&sort=${sort}`))).items);
      const paged: string[] = [];
      for (let page = 1; page <= 3; page++) paged.push(...idsOf((await list(`category=${rootSlug}&pageSize=2&page=${page}&sort=${sort}`)).items));
      expect(paged).toEqual(whole);
      const withQuery = idsOf((await list(`category=${rootSlug}&pageSize=60&sort=${sort}&q=${tok}`)).items);
      const pagedQuery: string[] = [];
      for (let page = 1; page <= 3; page++) pagedQuery.push(...idsOf((await list(`category=${rootSlug}&pageSize=2&page=${page}&sort=${sort}&q=${tok}`)).items));
      expect(pagedQuery).toEqual(withQuery);
    });

    it('never offers a hidden member as a card or counts it', async () => {
      const body = await list(base());
      for (const key of ['fa4', 'fa5', 'fc1', 'hidden']) expect(idsOf(body.items)).not.toContain(ids[key]);
      expect((body.items as Json[]).find((c) => c.id === ids.fc2)!.family).toMatchObject({ memberCount: 2 });
    });

    it('explicit-id surfaces are not collapsed: favourites list every saved member', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const userId = (await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id;
      await t.prisma.favorite.createMany({ data: [ids.fa1!, ids.fa2!].map((productId) => ({ userId, productId })) });
      const res = await get('/favorites').set(bearer(user.accessToken)).expect(200);
      expect(idsOf(res.body as Json[]).sort()).toEqual([ids.fa1, ids.fa2].sort());
    });
  });

  describe('GET /home NEW_ARRIVALS (window 3 days)', () => {
    it('windows and orders by family age and shows the default member once', async () => {
      const res = await get('/home').expect(200);
      const module = (res.body as Json[]).find((m) => m.id === moduleId)!;
      const cards = module.content.products as Json[];
      expectNoDuplicateFamilies(cards);
      const own = cards.filter((c) => mine().has(c.id));
      // s2 and FB (all members seconds old; default fb1); FA/FC/s1 are older families, fa3 alone being fresh does not count
      expect(names(own)).toEqual(['s2', 'fb1']);
      expect(idsOf(cards)).not.toContain(ids.fa3);
    });
  });

  describe('vendor page and map counts', () => {
    it('lists the 48 newest FAMILIES by family age with the family-distinct productCount', async () => {
      const res = await get(`/vendors/${vendorSlug}`).expect(200);
      expect(res.body.productCount).toBe(5);
      expect(names(res.body.products)).toEqual(['s2', 'fb1', 's1', 'fc2', 'fa1']);
      expectNoDuplicateFamilies(res.body.products);
    });

    it('map vendor.productCount counts a family once', async () => {
      const res = await get(`/map/locations?vendor=${vendorSlug}`).expect(200);
      const counts = (res.body as Json[]).map((l) => l.vendor.productCount);
      expect(counts.length).toBeGreaterThan(0);
      for (const c of counts) expect(c).toBe(5);
    });
  });

  describe('category tree', () => {
    it('counts distinct cards: a parent equals its subtree listing total and a family split across leaves counts once', async () => {
      const tree = (await get('/categories').expect(200)).body as Json[];
      const root = tree.find((n) => n.slug === rootSlug)!;
      const leaf = (slug: string) => (root.children as Json[]).find((n) => n.slug === slug)!;
      expect(root.productCount).toBe(5);
      expect(leaf(l1Slug).productCount).toBe(4); // FA, FB, FC(fc2), s1
      expect(leaf(l2Slug).productCount).toBe(2); // FC(fc3), s2
      expect(root.productCount).toBeLessThan(leaf(l1Slug).productCount + leaf(l2Slug).productCount);
      expect((await list(`category=${rootSlug}`)).total).toBe(root.productCount);
      expect((await list(`category=${l1Slug}`)).total).toBe(leaf(l1Slug).productCount);
      expect((await list(`category=${l2Slug}`)).total).toBe(leaf(l2Slug).productCount);
    });
  });

  describe('other from vendor', () => {
    it('excludes the product own family and shows every other family once through its default member', async () => {
      const detail = (await get(`/products/${slugs.fb2}`).expect(200)).body as Json;
      expect(names(detail.otherFromVendor)).toEqual(['s2', 's1', 'fa1', 'fc2']);
      expectNoDuplicateFamilies(detail.otherFromVendor);
      const standalone = (await get(`/products/${slugs.s1}`).expect(200)).body as Json;
      expect(names(standalone.otherFromVendor)).toEqual(['s2', 'fa1', 'fc2', 'fb1']);
    });
  });
});
