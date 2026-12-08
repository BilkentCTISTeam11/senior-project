import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicProductInput, publicVendorInput, publicWhere } from '../src/catalog/public-where';
import { DEMO_VENDOR_EMAIL_SUFFIX, DEMO_VENDOR_SLUGS, PANEL_DEMO_VENDOR_SLUGS } from '../src/common/demo-vendors';
import { Prisma, type VendorStatus } from '../src/generated/prisma/client';
import { createTestApp, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * Owner decision 2026-11-30: the production-only demo-vendor predicates, run against Postgres. CI runs NODE_ENV=test, where
 * the predicates are empty, so both forms are exercised here explicitly (`blockDemo` true and false): the raw SQL fragment
 * that ~20 raw catalogue queries embed and the Prisma where inputs. Four approved vendors of this run, each with one active
 * product in this run's own category: a normal one, one whose owner is on the seed's demo e-mail domain, one carrying a
 * seed slug (a free one is borrowed; when the development seed already holds all three, its own vendor is used and its status
 * restored afterwards) and, S4-01, one carrying the panel demo store's slug (borrowed the same way: when the panel demo
 * script already created that store, its own vendor is used and its status restored afterwards).
 */
describe('demo vendors are hidden by the production predicates (real database)', () => {
  let t: TestApp;
  const stamp = unique('demo');
  const emails: string[] = [];
  const products: string[] = [];
  const ids = { normal: '', byEmail: '', bySlug: '', byPanelSlug: '' };
  let categoryId = '';
  const restore: { id: string; status: VendorStatus; isTest: boolean }[] = [];

  const vendorOf = async (email: string) =>
    (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email } }, select: { id: true } })).id;
  const product = async (vendorId: string, key: string) => {
    const p = await t.prisma.product.create({
      data: {
        vendorId,
        categoryId,
        name: `Demo check ${key} ${stamp}`,
        slug: `${stamp}-${key}`,
        price: 100,
        width: 1,
        depth: 1,
        height: 1,
        anchorType: 'FLOOR',
        status: 'ACTIVE',
      },
    });
    products.push(p.id);
  };

  beforeAll(async () => {
    t = await createTestApp();
    categoryId = (await t.prisma.category.create({ data: { name: `Demo ${stamp}`, slug: `${stamp}-cat`, depth: 0 } })).id;

    const normal = await registerVendor(t, `Demo Normal ${stamp}`);
    const byEmail = await registerVendor(t, `Demo Email ${stamp}`);
    emails.push(normal.email, byEmail.email);
    ids.normal = await vendorOf(normal.email);
    ids.byEmail = await vendorOf(byEmail.email);
    const demoEmail = `${stamp}${DEMO_VENDOR_EMAIL_SUFFIX}`;
    await t.prisma.user.update({ where: { email: byEmail.email }, data: { email: demoEmail } });
    emails.push(demoEmail);

    const taken = new Set(
      (await t.prisma.vendorProfile.findMany({ where: { slug: { in: [...DEMO_VENDOR_SLUGS] } }, select: { slug: true } })).map((v) => v.slug),
    );
    const free = DEMO_VENDOR_SLUGS.find((s) => !taken.has(s));
    if (free) {
      const bySlug = await registerVendor(t, `Demo Slug ${stamp}`);
      emails.push(bySlug.email);
      ids.bySlug = await vendorOf(bySlug.email);
      await t.prisma.vendorProfile.update({ where: { id: ids.bySlug }, data: { slug: free } });
    } else {
      const seeded = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { slug: DEMO_VENDOR_SLUGS[0]! }, select: { id: true, status: true, isTest: true } });
      ids.bySlug = seeded.id;
      restore.push(seeded);
    }
    const panelSlug = PANEL_DEMO_VENDOR_SLUGS[0]!;
    const panelTaken = await t.prisma.vendorProfile.findUnique({ where: { slug: panelSlug }, select: { id: true, status: true, isTest: true } });
    if (panelTaken) {
      ids.byPanelSlug = panelTaken.id;
      restore.push(panelTaken);
    } else {
      const byPanelSlug = await registerVendor(t, `Demo Panel ${stamp}`);
      emails.push(byPanelSlug.email);
      ids.byPanelSlug = await vendorOf(byPanelSlug.email);
      await t.prisma.vendorProfile.update({ where: { id: ids.byPanelSlug }, data: { slug: panelSlug } });
    }
    await t.prisma.vendorProfile.updateMany({ where: { id: { in: Object.values(ids) } }, data: { status: 'APPROVED', isTest: false } });
    await product(ids.normal, 'normal');
    await product(ids.byEmail, 'email');
    await product(ids.bySlug, 'slug');
    await product(ids.byPanelSlug, 'panel');
  });

  afterAll(async () => {
    try {
      await t.prisma.product.deleteMany({ where: { id: { in: products } } });
      for (const r of restore) await t.prisma.vendorProfile.update({ where: { id: r.id }, data: { status: r.status, isTest: r.isTest } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { id: categoryId } });
    } finally {
      await t.close();
    }
  });

  const rawVendors = async (blockDemo: boolean) => {
    const rows = await t.prisma.$queryRaw<{ vendor_id: string }[]>(Prisma.sql`
      SELECT p.vendor_id FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
      WHERE ${publicWhere('p', 'v', blockDemo)} AND p.category_id = ${categoryId}`);
    return rows.map((r) => r.vendor_id).sort();
  };
  const all = () => Object.values(ids).sort();

  it('raw SQL (PUBLIC_WHERE form): production keeps only the normal vendor; elsewhere all four', async () => {
    expect(await rawVendors(true)).toEqual([ids.normal]);
    expect(await rawVendors(false)).toEqual(all());
  });

  it('Prisma product and vendor inputs: the same answer', async () => {
    const prod = await t.prisma.product.findMany({ where: { categoryId, ...publicProductInput(true) }, select: { vendorId: true } });
    expect(prod.map((p) => p.vendorId)).toEqual([ids.normal]);
    const dev = await t.prisma.product.findMany({ where: { categoryId, ...publicProductInput(false) }, select: { vendorId: true } });
    expect(dev.map((p) => p.vendorId).sort()).toEqual(all());

    const stores = (blockDemo: boolean) =>
      t.prisma.vendorProfile
        .findMany({ where: { id: { in: all() }, ...publicVendorInput(blockDemo) }, select: { id: true } })
        .then((r) => r.map((v) => v.id).sort());
    expect(await stores(true)).toEqual([ids.normal]);
    expect(await stores(false)).toEqual(all());
  });

  it('hides the panel store and its products when isTest is set even without production filtering', async () => {
    const id = ids.byPanelSlug;
    await t.prisma.vendorProfile.update({ where: { id }, data: { isTest: true } });
    try {
      const visibleIds = all().filter((vendorId) => vendorId !== id);
      expect(await rawVendors(false)).toEqual(visibleIds);
      const visibleProducts = await t.prisma.product.findMany({
        where: { categoryId, ...publicProductInput(false) },
        select: { vendorId: true },
      });
      expect(visibleProducts.map((p) => p.vendorId).sort()).toEqual(visibleIds);
      const stores = await t.prisma.vendorProfile.findMany({
        where: { id: { in: all() }, ...publicVendorInput(false) },
        select: { id: true },
      });
      expect(stores.map((v) => v.id).sort()).toEqual(visibleIds);
    } finally {
      await t.prisma.vendorProfile.update({ where: { id }, data: { isTest: false } });
    }
  });
});
