import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminToken,
  bearer,
  createTestApp,
  loginAs,
  registerVendor,
  unique,
  type TestApp,
} from './helpers/app';

/**
 * V07/V14/V20: product and variant SKUs, stock management and the staged CSV import,
 * including tenant isolation between two vendors.
 */
describe('stock management and CSV import', () => {
  let t: TestApp;
  const stamp = unique('si');
  let categoryIds: string[] = [];
  const vendorIds: string[] = [];
  const vendorEmails: string[] = [];
  let a: string;
  let b: string;
  let sofaCategory: string;

  const product = (overrides: Record<string, unknown> = {}) => ({
    name: `Test koltuk ${stamp}`,
    description: 'Stok testi için ürün açıklaması.',
    categoryId: sofaCategory,
    price: 1200,
    width: 2,
    depth: 1,
    height: 1,
    anchorType: 'FLOOR',
    ...overrides,
  });

  async function approvedVendor(label: string): Promise<string> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    vendorEmails.push(v.email);
    const admin = await adminToken(t);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return loginAs(t, v.email, v.password);
  }

  const upload = (token: string, csv: string, name = 'urunler.csv') =>
    t.http().post('/api/v1/vendor/imports').set(bearer(token)).attach('file', Buffer.from(csv, 'utf8'), name);

  beforeAll(async () => {
    t = await createTestApp();
    const root = await t.prisma.category.create({ data: { name: `Kök ${stamp}`, slug: `kok-${stamp}`, depth: 0 } });
    const leaf = await t.prisma.category.create({
      data: { name: `Koltuk ${stamp}`, slug: `koltuk-${stamp}`, depth: 1, parentId: root.id },
    });
    sofaCategory = leaf.id;
    categoryIds = [leaf.id, root.id];
    a = await approvedVendor('A');
    b = await approvedVendor('B');
  });

  afterAll(async () => {
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { email: { in: vendorEmails } } });
    await t.prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
    await t.close();
  });

  let productId: string;
  let variantIds: string[] = [];

  it('stores brand, SKU and variant stock, and keeps SKUs unique per vendor', async () => {
    const created = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(a))
      .send(
        product({
          brand: 'Keyif Studio',
          sku: 'LUNA-01',
          variants: [
            { name: 'Krem · Sağ', type: 'COLOUR', value: '#f2ead8', sku: 'LUNA-CRM-R', stock: 12, minStock: 8 },
            { name: 'Siyah · Sol', type: 'COLOUR', value: '#111111', sku: 'LUNA-SYH-L', stock: 0, minStock: 8, leadTimeDays: 14 },
          ],
        }),
      )
      .expect(201);
    productId = created.body.id;
    expect(created.body.sku).toBe('LUNA-01');
    expect(created.body.brand).toBe('Keyif Studio');
    variantIds = created.body.variants.map((v: { id: string }) => v.id);
    // A variant created with stock 0 starts switched off.
    expect(created.body.variants.find((v: { sku: string }) => v.sku === 'LUNA-SYH-L').available).toBe(false);

    const clash = await t.http().post('/api/v1/vendor/products').set(bearer(a)).send(product({ sku: 'luna-01' })).expect(409);
    expect(clash.body.code).toBe('SKU_TAKEN');
    // Another vendor may use the same code.
    await t.http().post('/api/v1/vendor/products').set(bearer(b)).send(product({ sku: 'LUNA-01' })).expect(201);
  });

  it('lists stock rows with status badges, metrics and filters', async () => {
    const res = await t.http().get('/api/v1/vendor/stock').set(bearer(a)).expect(200);
    expect(res.body.metrics).toMatchObject({ totalSku: 2, outOfStock: 1, critical: 0, madeToOrder: 1 });
    const statuses = Object.fromEntries(res.body.items.map((r: { sku: string; status: string }) => [r.sku, r.status]));
    expect(statuses).toEqual({ 'LUNA-CRM-R': 'OK', 'LUNA-SYH-L': 'OUT' });

    const out = await t.http().get('/api/v1/vendor/stock?status=OUT').set(bearer(a)).expect(200);
    expect(out.body.items.map((r: { sku: string }) => r.sku)).toEqual(['LUNA-SYH-L']);
    const search = await t.http().get('/api/v1/vendor/stock?q=syh').set(bearer(a)).expect(200);
    expect(search.body.total).toBe(1);
  });

  it('bulk updates re-open restocked variants and pause emptied ones', async () => {
    await t
      .http()
      .patch('/api/v1/vendor/stock')
      .set(bearer(a))
      .send({
        items: [
          { variantId: variantIds[1], stock: 6 }, // restock: 0 -> 6 re-opens
          { variantId: variantIds[0], stock: 0 }, // emptied: pauses
        ],
      })
      .expect(200);
    const rows = await t.http().get('/api/v1/vendor/stock').set(bearer(a)).expect(200);
    const bySku = Object.fromEntries(rows.body.items.map((r: { sku: string }) => [r.sku, r]));
    expect(bySku['LUNA-SYH-L']).toMatchObject({ stock: 6, available: true, status: 'CRITICAL' });
    expect(bySku['LUNA-CRM-R']).toMatchObject({ stock: 0, available: false, status: 'OUT' });

    await t.http().patch('/api/v1/vendor/stock').set(bearer(a)).send({ items: [{ variantId: variantIds[0], productId }] }).expect(400);
  });

  it('answers 404 when the stock row belongs to another vendor', async () => {
    await t.http().patch('/api/v1/vendor/stock').set(bearer(b)).send({ items: [{ variantId: variantIds[0], stock: 99 }] }).expect(404);
    const still = await t.prisma.productVariant.findUniqueOrThrow({ where: { id: variantIds[0]! } });
    expect(still.stock).toBe(0);
  });

  const csv = [
    'Ürün adı;Ürün kodu (SKU);Fiyat;Stok;Kategori;Marka;Genişlik (cm);Derinlik (cm);Yükseklik (cm)',
    `Yeni Koltuk;IMP-NEW-1;42.900;7;Koltuk ${stamp};Keyif Studio;280;96;78`,
    `Luna Modüler (güncel);luna-01;1.500,50;3;Koltuk ${stamp};;;;`,
    `Ölçüsüz Koltuk;IMP-NEW-2;100;1;Koltuk ${stamp};;;;`,
    `Kategorisiz;IMP-NEW-3;100;1;Yok böyle;;100;100;100`,
    `Tekrar;IMP-NEW-1;100;1;Koltuk ${stamp};;100;100;100`,
    'Varyant stok;LUNA-CRM-R;1;25;;;;;',
  ].join('\r\n');

  let importId: string;

  it('uploads a CSV, suggests the column mapping and previews the validation', async () => {
    const up = await upload(a, csv).expect(201);
    importId = up.body.id;
    expect(up.body.totalRows).toBe(6);
    expect(up.body.suggestedMapping).toMatchObject({
      name: 'Ürün adı',
      sku: 'Ürün kodu (SKU)',
      price: 'Fiyat',
      stock: 'Stok',
      category: 'Kategori',
      brand: 'Marka',
      widthCm: 'Genişlik (cm)',
    });

    const v = await t
      .http()
      .post(`/api/v1/vendor/imports/${importId}/validate`)
      .set(bearer(a))
      .send({ mapping: up.body.suggestedMapping })
      .expect(201);
    // rows: create, update product, missing dimensions, unknown category, duplicate SKU, variant stock (warning: only stock is applied)
    expect(v.body.counts).toMatchObject({ total: 6, ok: 2, warning: 1, error: 3 });
    expect(v.body.creates).toBe(1);
    expect(v.body.updates).toBe(2);
    const codes = Object.fromEntries(v.body.problems.map((p: { sku: string; issues: { code: string }[] }) => [p.sku, p.issues[0]!.code]));
    expect(codes).toMatchObject({
      'IMP-NEW-2': 'E_DIMENSIONS_REQUIRED',
      'IMP-NEW-3': 'E_CATEGORY_UNKNOWN',
      'IMP-NEW-1': 'E_SKU_DUPLICATE',
    });
    // Validation changes nothing.
    expect(await t.prisma.product.count({ where: { vendorId: vendorIds[0], sku: 'IMP-NEW-1' } })).toBe(0);
  });

  it('applies the valid rows: new SKUs become drafts in metres, existing ones are updated', async () => {
    const done = await t.http().post(`/api/v1/vendor/imports/${importId}/commit`).set(bearer(a)).expect(201);
    expect(done.body.applied).toBe(3);

    const created = await t.prisma.product.findFirstOrThrow({ where: { vendorId: vendorIds[0], sku: 'IMP-NEW-1' } });
    expect(created).toMatchObject({ status: 'DRAFT', width: 2.8, depth: 0.96, height: 0.78, stock: 7, brand: 'Keyif Studio' });
    expect(Number(created.price)).toBe(42900);

    const updated = await t.prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(Number(updated.price)).toBe(1500.5);
    expect(updated.stock).toBe(3);

    // Variant SKU rows only touch that variant; restocking from 0 re-opens it.
    const variant = await t.prisma.productVariant.findUniqueOrThrow({ where: { id: variantIds[0]! } });
    expect(variant).toMatchObject({ stock: 25, available: true });

    const again = await t.http().post(`/api/v1/vendor/imports/${importId}/commit`).set(bearer(a)).expect(409);
    expect(again.body.code).toBe('IMPORT_DONE');

    const history = await t.http().get('/api/v1/vendor/imports').set(bearer(a)).expect(200);
    expect(history.body[0]).toMatchObject({ id: importId, status: 'COMPLETED', okRows: 2, warningRows: 1, errorRows: 3 });
    const stored = await t.prisma.vendorImport.findUniqueOrThrow({ where: { id: importId } });
    expect(stored.rawCsv).toBe('');
  });

  it('refuses an incomplete mapping, an unvalidated commit and another vendor’s import', async () => {
    const up = await upload(a, csv).expect(201);
    const incomplete = await t
      .http()
      .post(`/api/v1/vendor/imports/${up.body.id}/validate`)
      .set(bearer(a))
      .send({ mapping: { name: 'Ürün adı' } })
      .expect(400);
    expect(incomplete.body.code).toBe('IMPORT_MAPPING_INCOMPLETE');
    const early = await t.http().post(`/api/v1/vendor/imports/${up.body.id}/commit`).set(bearer(a)).expect(409);
    expect(early.body.code).toBe('IMPORT_NOT_VALIDATED');
    await t
      .http()
      .post(`/api/v1/vendor/imports/${up.body.id}/validate`)
      .set(bearer(b))
      .send({ mapping: up.body.suggestedMapping })
      .expect(404);
  });

  it('rejects malformed files and serves the template', async () => {
    const bad = await upload(a, 'a;b\n"open;1').expect(400);
    expect(bad.body.code).toBe('IMPORT_MALFORMED');
    const empty = await upload(a, 'Ürün adı;SKU\n').expect(400);
    expect(empty.body.code).toBe('IMPORT_EMPTY');
    const tpl = await t.http().get('/api/v1/vendor/imports/template').set(bearer(a)).expect(200);
    expect(tpl.headers['content-type']).toContain('text/csv');
    expect(tpl.text).toContain('Ürün kodu (SKU)');
  });

  it('keeps a stock code unique even when two writes race (database index)', async () => {
    const sku = `RACE-${stamp}`;
    const results = await Promise.all([1, 2].map(() => t.http().post('/api/v1/vendor/products').set(bearer(a)).send(product({ sku }))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('SKU_TAKEN');
    const live = await t.prisma.product.count({ where: { vendorId: vendorIds[0], sku, deletedAt: null } });
    expect(live).toBe(1);
  });

  it('applies a validated import once even when it is committed twice at the same time', async () => {
    const sku = `RACE-IMP-${stamp}`;
    const file = [
      'Ürün adı;Ürün kodu (SKU);Fiyat;Stok;Kategori;Marka;Genişlik (cm);Derinlik (cm);Yükseklik (cm)',
      `Yarış Koltuğu;${sku};100;1;Koltuk ${stamp};;100;100;100`,
    ].join('\r\n');
    const up = await upload(a, file).expect(201);
    await t.http().post(`/api/v1/vendor/imports/${up.body.id}/validate`).set(bearer(a)).send({ mapping: up.body.suggestedMapping }).expect(201);
    const commits = await Promise.all([1, 2].map(() => t.http().post(`/api/v1/vendor/imports/${up.body.id}/commit`).set(bearer(a))));
    expect(commits.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(['IMPORT_IN_PROGRESS', 'IMPORT_DONE']).toContain(commits.find((r) => r.status === 409)!.body.code);
    const live = await t.prisma.product.count({ where: { vendorId: vendorIds[0], sku, deletedAt: null } });
    expect(live).toBe(1);
  });
});
