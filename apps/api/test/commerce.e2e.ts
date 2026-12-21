import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildOpenApiDocument } from '../src/openapi';
import { transitionOrder } from '../src/commerce/order-state';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.COMMERCE_ENABLED = 'on';
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const commerce = '/api/v1/commerce';
const batchId = randomUUID();
const stamp = unique('sa1');
const emails: string[] = [];
let t: TestApp;
let categoryId: string;
let leftVendor: string;
let rightVendor: string;
let vendorAccess: string;
let buyer: Awaited<ReturnType<typeof registerUser>>;
let other: Awaited<ReturnType<typeof registerUser>>;
let checkoutId: string;
const checkoutIds: string[] = [];
const ownBatchIds: string[] = [];

async function shop(name: string) {
  const account = await registerVendor(t, `${stamp} ${name}`);
  emails.push(account.email);
  const { id } = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: account.email } }, select: { id: true } });
  const row = await t.prisma.vendorProfile.update({
    where: { id },
    data: { status: 'APPROVED', contactPrefs: { inquiry: true } },
  });
  return { ...account, id: row.id };
}

async function product(vendorId: string, name: string, approve = true) {
  const listing = await t.prisma.product.create({
    data: {
      vendorId, categoryId, name, slug: `${stamp}-${name}`, price: '19.99',
      width: 1, depth: 1, height: 1, stock: 10, status: 'ACTIVE',
    },
  });
  if (approve) await t.prisma.commerceApproval.create({ data: { productId: listing.id, vendorId } });
  return listing;
}

function cart(accessToken = buyer.accessToken) {
  return t.http().get(`${commerce}/cart`).set(bearer(accessToken));
}

function put(productId: string, revision: number, quantity: number, variantId?: string, accessToken = buyer.accessToken) {
  return t.http().put(`${commerce}/cart/lines`).set(bearer(accessToken)).send({ productId, revision, quantity, variantId });
}

function checkout(requestKey: string, revision: number, quoteToken: string, madeToOrderConsentVersion?: unknown, accessToken = buyer.accessToken) {
  return t.http().post(`${commerce}/checkouts`).set(bearer(accessToken)).set('Idempotency-Key', requestKey).send({ revision, quoteToken, madeToOrderConsentVersion });
}

beforeAll(async () => {
  t = await createTestApp();
  categoryId = (await t.prisma.category.create({ data: { slug: stamp, name: stamp, depth: 0 } })).id;
  const left = await shop('Left');
  leftVendor = left.id;
  rightVendor = (await shop('Right')).id;
  vendorAccess = left.accessToken;
  buyer = await registerUser(t);
  other = await registerUser(t);
  emails.push(buyer.email, other.email);
});

afterAll(async () => {
  if (!t) return;
  try {
    await t.prisma.catalogSourceModel.deleteMany({ where: { batchId } });
    await t.prisma.catalogSourceProduct.deleteMany({ where: { batchId } });
    await t.prisma.catalogImportBatch.deleteMany({ where: { id: batchId } });
    await t.prisma.catalogSourceProduct.deleteMany({ where: { batchId: { in: ownBatchIds } } });
    await t.prisma.catalogImportBatch.deleteMany({ where: { id: { in: ownBatchIds } } });
    const checkoutScope = { checkoutId: { in: checkoutIds } };
    await t.prisma.commerceOrderEvent.deleteMany({ where: { order: checkoutScope } });
    await t.prisma.commerceOrderLine.deleteMany({ where: { order: checkoutScope } });
    await t.prisma.commerceOrder.deleteMany({ where: checkoutScope });
    await t.prisma.commerceCheckout.deleteMany({ where: { id: { in: checkoutIds } } });
    if (categoryId) await t.prisma.product.deleteMany({ where: { categoryId } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    if (categoryId) await t.prisma.category.delete({ where: { id: categoryId } });
  } finally {
    await t.close();
  }
});

it('authenticates buyers and documents enabled routes', async () => {
  await t.http().get(`${commerce}/cart`).expect(401);
  await cart(vendorAccess).expect(403);
  await cart(await adminToken(t)).expect(403);
  expect((await cart().expect(200)).body).toEqual({ revision: 0, currency: 'TRY', lines: [], quoteToken: null });
  await t.http().put(`${commerce}/cart/lines`).set(bearer(buyer.accessToken)).send({ productId: randomUUID(), quantity: true, revision: '' }).expect(400);
  await t.http().delete(`${commerce}/cart/lines/${randomUUID()}?revision=`).set(bearer(buyer.accessToken)).expect(400);
  expect(buildOpenApiDocument(t.app).paths[`${commerce}/cart`]?.get).toBeDefined();
});

it('rejects every S5 provenance arm, other imported goods and listings lacking approval', async () => {
  const existingAbo = await t.prisma.vendorProfile.findUnique({ where: { slug: 'renoda-acik-katalog' } });
  const aboVendorId = existingAbo?.id ?? (await shop('Display vendor')).id;
  if (!existingAbo) await t.prisma.vendorProfile.update({ where: { id: aboVendorId }, data: { slug: 'renoda-acik-katalog' } });
  const vendorListing = await product(aboVendorId, 'vendor-display');
  const anchor = await product(leftVendor, 'anchor');
  const sibling = await product(leftVendor, 'sibling');
  const licensed = await product(leftVendor, 'licensed');
  const unapproved = await product(leftVendor, 'unapproved', false);
  const hash = 'a'.repeat(64);
  await t.prisma.catalogImportBatch.create({
    data: { id: batchId, kind: 'SEED', status: 'APPLIED', profile: 'test', toolCommit: 'test',
      planSha256: hash, uploadPlanSha256: hash, manifestsSha256: hash, registrySha256: hash,
      reportSha256: hash, selectionSha256: hash, counts: {} },
  });
  const source = await t.prisma.catalogSourceProduct.create({
    data: { id: randomUUID(), batchId, source: 'abo', productId: anchor.id, productKey: `abo:family:${randomUUID().replaceAll('-', '')}` },
  });
  await t.prisma.catalogSourceProduct.create({
    data: { id: randomUUID(), batchId, source: 'renoda-fixture', productId: licensed.id, productKey: `renoda-fixture:family:${randomUUID().replaceAll('-', '')}` },
  });
  const asset = await t.prisma.asset3D.create({
    data: { tier: 'TIER1_TEAM', sourceFormat: 'GLB', productId: sibling.id },
  });
  await t.prisma.catalogSourceModel.create({
    data: { id: randomUUID(), batchId, productId: sibling.id, sourceProductId: source.id, modelKey: `abo:${randomUUID()}`,
      assetId: asset.id, categorySlug: stamp, mount: 'floor', recordSha256: hash, licence: {}, attribution: 'Fixture',
      licenceId: 'CC-BY-4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
      author: 'Fixture', changes: '', scaleEvidence: '', derivation: {},
    },
  });
  for (const item of [vendorListing, anchor, sibling]) {
    const detail = (await t.http().get(`/api/v1/products/${item.slug}`).expect(200)).body;
    expect(detail.displayOnly).toBe(true);
    expect(detail.commerceAvailable).toBeUndefined();
    expect((await put(item.id, 0, 1).expect(409)).body.code).toBe('PRODUCT_DISPLAY_ONLY');
  }
  for (const item of [licensed, unapproved]) {
    expect((await put(item.id, 0, 1).expect(409)).body.code).toBe('COMMERCE_ITEM_UNAVAILABLE');
  }
});

it('hides a cart line whose product became display-only and still checks out the rest', async () => {
  const customer = await registerUser(t);
  emails.push(customer.email);
  const kept = await product(leftVendor, 'cart-kept');
  const stale = await product(leftVendor, 'cart-stale');
  const first = (await put(kept.id, 0, 1, undefined, customer.accessToken).expect(200)).body;
  const both = (await put(stale.id, first.revision, 1, undefined, customer.accessToken).expect(200)).body;
  expect(both.lines.map((line: { productId: string }) => line.productId).sort()).toEqual([kept.id, stale.id].sort());
  // The product becomes display-only after it entered the cart (an ABO source link appears for it).
  const ownBatchId = randomUUID();
  ownBatchIds.push(ownBatchId);
  const hash = 'b'.repeat(64);
  await t.prisma.catalogImportBatch.create({
    data: { id: ownBatchId, kind: 'SEED', status: 'APPLIED', profile: 'test', toolCommit: 'test',
      planSha256: hash, uploadPlanSha256: hash, manifestsSha256: hash, registrySha256: hash,
      reportSha256: hash, selectionSha256: hash, counts: {} },
  });
  await t.prisma.catalogSourceProduct.create({
    data: { id: randomUUID(), batchId: ownBatchId, source: 'abo', productId: stale.id, productKey: `abo:family:${randomUUID().replaceAll('-', '')}` },
  });
  const after = (await cart(customer.accessToken).expect(200)).body;
  expect(after.lines.map((line: { productId: string }) => line.productId)).toEqual([kept.id]);
  expect(after.quoteToken).toBeTruthy();
  // Hidden, not deleted: the stale row stays in the cart table while it is display-only.
  const buyerRow = await t.prisma.user.findUniqueOrThrow({ where: { email: customer.email }, select: { id: true } });
  const cartRow = await t.prisma.commerceCart.findUniqueOrThrow({ where: { buyerId: buyerRow.id }, select: { id: true } });
  const stored = await t.prisma.commerceCartLine.findMany({ where: { cartId: cartRow.id }, select: { productId: true } });
  expect(stored.map((line) => line.productId).sort()).toEqual([kept.id, stale.id].sort());
  const done = (await checkout(randomUUID(), after.revision, after.quoteToken, undefined, customer.accessToken).expect(201)).body;
  checkoutIds.push(done.id);
  expect(done.orders).toHaveLength(1);
  expect(done.orders[0].lines.map((line: { productId: string }) => line.productId)).toEqual([kept.id]);
  expect((await cart(customer.accessToken).expect(200)).body.lines).toEqual([]);
  // Checkout removed only the kept line; the hidden display-only row is still stored.
  const storedAfter = await t.prisma.commerceCartLine.findMany({ where: { cartId: cartRow.id }, select: { productId: true } });
  expect(storedAfter.map((line) => line.productId)).toEqual([stale.id]);
  await t.prisma.catalogSourceProduct.deleteMany({ where: { batchId: ownBatchId } });
  await t.prisma.catalogImportBatch.delete({ where: { id: ownBatchId } });
});

it('requires explicit consent for a mixed quote and freezes fulfillment evidence across replay', async () => {
  const customer = await registerUser(t);
  emails.push(customer.email);
  const stock = await product(leftVendor, 'mixed-stock');
  const custom = await product(rightVendor, 'mixed-custom');
  const where = { productId: custom.id };
  const changeMode = (fulfillmentMode: 'MADE_TO_ORDER' | 'STOCKED') => (
    t.prisma.commerceApproval.update({ where, data: { fulfillmentMode } })
  );
  const first = (await put(stock.id, 0, 1, undefined, customer.accessToken).expect(200)).body;
  const stocked = (await put(custom.id, first.revision, 1, undefined, customer.accessToken).expect(200)).body;
  const key = randomUUID();
  expect(stocked.madeToOrderConsentVersion).toBeUndefined();
  expect((await checkout(key, stocked.revision, stocked.quoteToken, 1, customer.accessToken).expect(409)).body.code)
    .toBe('COMMERCE_MADE_TO_ORDER_CONSENT_MISMATCH');
  await changeMode('MADE_TO_ORDER');
  const detail = await t.http().get(`/api/v1/products/${custom.slug}`).expect(200);
  expect(detail.body).toMatchObject({ commerceAvailable: true, commerceFulfillmentMode: 'MADE_TO_ORDER' });
  const stale = await checkout(key, stocked.revision, stocked.quoteToken, undefined, customer.accessToken).expect(409);
  expect(stale.body.code).toBe('COMMERCE_QUOTE_CHANGED');
  const quote = stale.body.details.cart;
  expect(quote.revision).toBe(stocked.revision);
  expect(quote.quoteToken).not.toBe(stocked.quoteToken);
  expect(quote.madeToOrderConsentVersion).toBe(1);
  expect(quote.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ productId: stock.id, quote: expect.objectContaining({ fulfillmentMode: 'STOCKED' }) }),
    expect.objectContaining({ productId: custom.id, quote: expect.objectContaining({ fulfillmentMode: 'MADE_TO_ORDER' }) }),
  ]));
  await checkout(key, quote.revision, quote.quoteToken, true, customer.accessToken).expect(400);
  await checkout(key, quote.revision, quote.quoteToken, '1', customer.accessToken).expect(400);
  for (const version of [undefined, 2]) {
    expect((await checkout(key, quote.revision, quote.quoteToken, version, customer.accessToken).expect(409)).body.code)
      .toBe('COMMERCE_MADE_TO_ORDER_CONSENT_MISMATCH');
  }
  expect((await cart(customer.accessToken).expect(200)).body.lines).toHaveLength(2);
  const response = await checkout(key, quote.revision, quote.quoteToken, 1, customer.accessToken).expect(201);
  const id: string = response.body.id;
  checkoutIds.push(id);
  const data = () => t.prisma.commerceCheckout.findUniqueOrThrow({ where: { id } });
  const recorded = await data();
  expect(recorded).toMatchObject({ madeToOrderConsentVersion: 1, madeToOrderConsentedAt: expect.any(Date) });
  await changeMode('STOCKED');
  expect((await checkout(key, quote.revision, quote.quoteToken, 1, customer.accessToken).expect(201)).body).toEqual(response.body);
  expect((await checkout(key, quote.revision, quote.quoteToken, undefined, customer.accessToken).expect(409)).body.code).toBe('COMMERCE_IDEMPOTENCY_CONFLICT');
  expect(await data()).toEqual(recorded);
  const read = await t.http().get(`${commerce}/checkouts/${id}`).set(bearer(customer.accessToken)).expect(200);
  expect(read.body.orders).toEqual(expect.arrayContaining([
    expect.objectContaining({ vendorId: rightVendor, lines: [expect.objectContaining({ fulfillmentMode: 'MADE_TO_ORDER' })] }),
  ]));
});

it('splits a revalidated checkout atomically and preserves its order history', async () => {
  const left = await product(leftVendor, 'left');
  const right = await product(rightVendor, 'right');
  const variant = await t.prisma.productVariant.create({
    data: { productId: right.id, name: 'Walnut', type: 'COLOUR', value: '#684b3f', priceDelta: '0.06', stock: 2 },
  });
  const unavailable = await t.prisma.productVariant.create({
    data: { productId: right.id, name: 'Oak', type: 'COLOUR', value: '#f7dfb7', stock: 0, available: false },
  });
  const detail = (await t.http().get(`/api/v1/products/${right.slug}`).expect(200)).body;
  expect(detail).toMatchObject({ commerceAvailable: true, commerceVariantIds: [variant.id] });
  await put(right.id, 0, 1).expect(409);
  await put(right.id, 0, 1, unavailable.id).expect(409);
  await put(left.id, 0, 1, variant.id).expect(409);
  await put(right.id, 0, 3, variant.id).expect(409);
  const a = (await put(left.id, 0, 3).expect(200)).body;
  await put(right.id, 0, 2, variant.id).expect(409);
  const b = (await put(right.id, a.revision, 2, variant.id).expect(200)).body;
  expect(b.lines).toHaveLength(2);
  const rightLine = b.lines.find((line: { productId: string }) => line.productId === right.id);
  const key = randomUUID();
  await t.prisma.commerceApproval.delete({ where: { productId: right.id } });
  expect((await checkout(key, b.revision, b.quoteToken).expect(409)).body.code).toBe('COMMERCE_ITEM_UNAVAILABLE');
  await t.http().get(`${commerce}/orders`).set(bearer(buyer.accessToken)).expect(200, []);
  expect((await cart().expect(200)).body.lines).toHaveLength(2);
  const removed = (await t.http().delete(`${commerce}/cart/lines/${rightLine.id}`).query({ revision: b.revision }).set(bearer(buyer.accessToken)).expect(200)).body;
  await t.prisma.commerceApproval.create({ data: { productId: right.id, vendorId: rightVendor } });
  const combined = (await put(right.id, removed.revision, 2, variant.id).expect(200)).body;
  await t.prisma.product.update({ where: { id: left.id }, data: { price: '21.01' } });
  const conflict = (await checkout(key, combined.revision, combined.quoteToken).expect(409)).body;
  expect(conflict.code).toBe('COMMERCE_QUOTE_CHANGED');
  const fresh = conflict.details.cart;
  const [first, retry] = await Promise.all([
    checkout(key, fresh.revision, fresh.quoteToken), checkout(key, fresh.revision, fresh.quoteToken),
  ]);
  expect(first.status).toBe(201);
  checkoutId = first.body.id;
  checkoutIds.push(checkoutId);
  expect(await t.prisma.commerceCheckout.findUniqueOrThrow({ where: { id: checkoutId } }))
    .toMatchObject({ madeToOrderConsentVersion: null, madeToOrderConsentedAt: null });
  expect(retry.status).toBe(201);
  expect(retry.body).toEqual(first.body);
  expect(first.body.orders).toEqual(expect.arrayContaining([
    expect.objectContaining({ vendorId: leftVendor, state: 'CREATED', subtotalMinor: '6303' }),
    expect.objectContaining({ vendorId: rightVendor, state: 'CREATED', subtotalMinor: '4010' }),
  ]));
  expect(first.body.orders).toHaveLength(2);
  const firstOrder: string = first.body.orders.find((order: { vendorId: string }) => order.vendorId === leftVendor).id;
  await checkout(key, fresh.revision, combined.quoteToken).expect(409);
  await checkout(randomUUID(), fresh.revision, fresh.quoteToken).expect(409);
  expect((await cart().expect(200)).body.lines).toEqual([]);
  expect((await cart(other.accessToken).expect(200)).body.lines).toEqual([]);
  await t.http().get(`${commerce}/orders/${firstOrder}`).set(bearer(other.accessToken)).expect(404);
  await t.prisma.product.delete({ where: { id: left.id } });
  const order = (await t.http().get(`${commerce}/orders/${firstOrder}`).set(bearer(buyer.accessToken)).expect(200)).body;
  expect(order.lines[0]).toMatchObject({ productName: 'left', unitMinor: '2101', quantity: 3 });
  const hold = () => t.prisma.$transaction((tx) => transitionOrder(tx, firstOrder, 0, { state: 'PAID_HELD', source: 'PROVIDER', reason: 'hold_verified' }));
  const attempts = await Promise.allSettled([hold(), hold()]);
  expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
  await t.prisma.$transaction((tx) => transitionOrder(tx, firstOrder, 1, { state: 'DISPUTED', source: 'BUYER', reason: 'claim_opened' }));
  await expect(t.prisma.$transaction((tx) => transitionOrder(tx, firstOrder, 2, { state: 'CONFIRMED', source: 'ADMIN', reason: 'delivery_bypass' }))).rejects.toThrow();
  await t.prisma.$transaction((tx) => transitionOrder(tx, firstOrder, 2, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'claim_closed' }));
  const events = await t.prisma.commerceOrderEvent.findMany({ where: { orderId: firstOrder }, orderBy: { sequence: 'asc' } });
  expect(events.map(({ state }) => state)).toEqual(['CREATED', 'PAID_HELD', 'DISPUTED', 'PAID_HELD']);
  await t.prisma.user.delete({ where: { email: buyer.email } });
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: firstOrder } })).toMatchObject({ buyerId: null, state: 'PAID_HELD' });
  expect(await t.prisma.commerceCheckout.findUniqueOrThrow({ where: { id: checkoutId } })).toMatchObject({ buyerId: null });
});
