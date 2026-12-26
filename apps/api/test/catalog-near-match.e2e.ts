import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, registerVendor, type TestApp, unique } from './helpers/app';

/** Typo tolerance of the public search (catalog/near-match.ts). Every request is narrowed to this run's vendor. */
describe('catalog: near-match search', () => {
  let t: TestApp;
  let vendor: string;
  let email: string;
  let draftId: string;
  const stamp = unique('near');
  const categoryIds: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    const account = await registerVendor(t, `Deneme Magaza ${stamp}`);
    email = account.email;
    const profile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email } } });
    await t.prisma.vendorProfile.update({ where: { id: profile.id }, data: { status: 'APPROVED' } });
    vendor = profile.slug;
    const category = async (name: string) => {
      const row = await t.prisma.category.create({ data: { name, slug: `${unique('c')}-${stamp}`, depth: 0 } });
      categoryIds.push(row.id);
      return row.id;
    };
    const plain = await category(`Grup ${stamp}`);
    const berjer = await category('Berjer');
    const product = async (name: string, categoryId = plain, status: 'ACTIVE' | 'DRAFT' = 'ACTIVE') =>
      (
        await t.prisma.product.create({
          data: { vendorId: profile.id, categoryId, name, slug: unique('p'), description: '', price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', status },
        })
      ).id;
    await product('Üçlü Kanepe Ada');
    await product('İkili Kanepe Koza');
    await product('Köşe Kanepe Liman');
    await product('Kırmızı Koltuk Mira');
    await product('Ahşap Sandalye Nil');
    await product('Bahçe Şezlong Kum');
    await product('Rahat Ada', berjer);
    draftId = await product('Gizli Zigonluk', plain, 'DRAFT');
  });

  afterAll(async () => {
    try {
      await t.prisma.product.deleteMany({ where: { vendor: { user: { email } } } });
      await t.prisma.user.deleteMany({ where: { email } });
      await t.prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
    } finally {
      await t.close();
    }
  });

  const search = async (q: string, query: Record<string, unknown> = {}) =>
    (await t.http().get('/api/v1/products').query({ q, vendor, ...query }).expect(200)).body as {
      items: { id: string; name: string }[];
      total: number;
      facets: unknown;
      correctedQuery?: string;
    };

  it.each([
    ['kanepr', 'kanepe', 3],
    ['KANEPR', 'kanepe', 3],
    ['knaepe', 'kanepe', 3],
    ['kolrtuk', 'koltuk', 1],
    ['koltk', 'koltuk', 1],
    ['sandalya', 'sandalye', 1],
    ['şezlog', 'şezlong', 1],
    ['sezlonk', 'şezlong', 1],
    ['kırmzı', 'kırmızı', 1],
    // A category name the products do not carry in their own name.
    ['berjre', 'berjer', 1],
    ['kirmizi kolrtuk', 'kirmizi koltuk', 1],
  ])('%s is answered as %s', async (typed, understood, total) => {
    const res = await search(typed);
    expect(res.correctedQuery).toBe(understood);
    expect(res.total).toBe(total);
    // The same page the understood word itself gives.
    const direct = await search(understood);
    expect(res).toEqual({ ...direct, correctedQuery: understood });
  });

  it.each(['asdfgh', 'qwerty', 'klt', 'ada1x', 'bilgisayar', 'telefon', 'kanepr asdfgh', 'kanepr -ikili'])('%s stays empty', async (typed) => {
    const res = await search(typed);
    expect(res.total).toBe(0);
    expect(res).not.toHaveProperty('correctedQuery');
  });

  it('leaves a query with results, and a correct word emptied by a filter, as they are', async () => {
    const found = await search('kanepe');
    expect(found.total).toBe(3);
    expect(found).not.toHaveProperty('correctedQuery');
    for (const [q, filter] of [['kanepe', { priceMax: 1 }], ['kanepr', { priceMax: 1 }]] as const) {
      const empty = await search(q, filter);
      expect(empty.total).toBe(0);
      expect(empty).not.toHaveProperty('correctedQuery');
    }
  });

  it('pages a near match with a stable order and total', async () => {
    const first = await search('kanepr', { pageSize: 2 });
    const second = await search('kanepr', { pageSize: 2, page: 2 });
    expect([first.total, second.total, first.items.length, second.items.length]).toEqual([3, 3, 2, 1]);
    expect(second.correctedQuery).toBe('kanepe');
    expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(3);
  });

  it('never learns a word from a hidden product', async () => {
    const hidden = await search('zigonlk');
    expect(hidden.total).toBe(0);
    expect(hidden).not.toHaveProperty('correctedQuery');
    await t.prisma.product.update({ where: { id: draftId }, data: { status: 'ACTIVE' } });
    expect((await search('zigonlk')).correctedQuery).toBe('zigonluk');
  });
});
