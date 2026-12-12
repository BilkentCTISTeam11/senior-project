import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { qualifyingNewBuyer } from '../src/commerce/payments/new-buyer-payment-limit';
import { CommercePaymentReservations } from '../src/commerce/payments/payment-reservations';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.COMMERCE_ENABLED = 'on';
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.COMMERCE_NEW_BUYER_AGE_HOURS = '72';
  process.env.COMMERCE_NEW_BUYER_LIMIT_MINOR = '20000';
});

let t: TestApp;
let service: CommercePaymentReservations;
let categoryId: string;
let vendorId: string;
const emails: string[] = [];
const checkoutIds: string[] = [];
const accountId = 'sa2-reservation-fixture';
const fingerprint = createHash('sha256').update('fixture request').digest('hex');
const prefix = '/api/v1/commerce';

beforeAll(async () => {
  t = await createTestApp();
  service = t.app.get(CommercePaymentReservations);
  const category = unique('sa2-stock');
  categoryId = (await t.prisma.category.create({ data: { name: category, slug: category, depth: 0 } })).id;
});

afterAll(async () => {
  if (!t) return;
  try {
    const attempts = await t.prisma.commercePaymentAttempt.findMany({ where: { checkoutId: { in: checkoutIds } } });
    for (const attempt of attempts) {
      if (!(await service.cancelBeforeDispatch(attempt.id, attempt.accountId))) {
        await service.releaseVerifiedNoCharge(attempt.id, attempt.accountId);
      }
    }
    const paymentIds = attempts.map((attempt) => attempt.id);
    await t.prisma.commerceStockReservation.deleteMany({ where: { attemptId: { in: paymentIds } } });
    await t.prisma.commercePaymentAttempt.deleteMany({ where: { id: { in: paymentIds } } });
    const orderScope = { checkoutId: { in: checkoutIds } };
    await t.prisma.commerceOrderEvent.deleteMany({ where: { order: orderScope } });
    await t.prisma.commerceOrderLine.deleteMany({ where: { order: orderScope } });
    await t.prisma.commerceOrder.deleteMany({ where: orderScope });
    await t.prisma.commerceCheckout.deleteMany({ where: { id: { in: checkoutIds } } });
    if (categoryId) await t.prisma.product.deleteMany({ where: { categoryId } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    if (categoryId) await t.prisma.category.deleteMany({ where: { id: categoryId } });
  } finally {
    await t.close();
  }
});

async function prepareDraft(customerToken: string, lines: { productId: string; variantId?: string }[]) {
  const current = await t.http().get(`${prefix}/cart`).set(bearer(customerToken)).expect(200);
  let revision: number = current.body.revision;
  let quoteToken: string | null = null;
  for (const line of lines) {
    const response = await t.http().put(`${prefix}/cart/lines`).set(bearer(customerToken))
      .send({ ...line, quantity: 1, revision }).expect(200);
    revision = response.body.revision;
    quoteToken = response.body.quoteToken;
  }
  const result = await t.http().post(`${prefix}/checkouts`).set(bearer(customerToken))
    .set('Idempotency-Key', randomUUID()).send({ revision, quoteToken }).expect(201);
  const id: string = result.body.id;
  checkoutIds.push(id);
  return id;
}

it('reserves once, protects stock across competing checkouts and releases only on an explicit verified outcome', async () => {
  const seller = await registerVendor(t, unique('sa2-stock-vendor'));
  emails.push(seller.email);
  const { id } = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: seller.email } }, select: { id: true } });
  vendorId = id;
  await t.prisma.vendorProfile.update({ where: { id }, data: { status: 'APPROVED' } });
  const buyer = await registerUser(t);
  const other = await registerUser(t);
  emails.push(buyer.email, other.email);
  const [buyerRow, otherRow] = await Promise.all([
    t.prisma.user.findUniqueOrThrow({ where: { email: buyer.email } }),
    t.prisma.user.findUniqueOrThrow({ where: { email: other.email } }),
  ]);
  const product = async () => {
    const name = unique('sa2-stock-product');
    return t.prisma.product.create({
      data: {
        vendorId, categoryId, name, slug: name, price: 99, width: 1, depth: 1, height: 1, stock: 1, status: 'ACTIVE',
        commerceApproval: { create: { vendorId } },
      },
    });
  };
  const otherProduct = await product();
  const mainProduct = await product();
  const variant = await t.prisma.productVariant.create({
    data: { productId: mainProduct.id, name: 'Walnut', type: 'COLOUR', value: '#48311f', stock: 1, available: true },
  });
  const selection = { productId: mainProduct.id, variantId: variant.id };
  const firstCheckout = await prepareDraft(buyer.accessToken, [selection]);
  const secondCheckout = await prepareDraft(other.accessToken, [{ productId: otherProduct.id }, selection]);
  const first = { checkoutId: firstCheckout, buyerId: buyerRow.id, accountId, idempotencyKey: randomUUID(), fingerprint };
  const second = { checkoutId: secondCheckout, buyerId: otherRow.id, accountId, idempotencyKey: randomUUID(), fingerprint };

  await expect(service.prepare({ ...first, buyerId: otherRow.id })).rejects.toMatchObject({ status: 404 });
  const [attempt, retry] = await Promise.all([service.prepare(first), service.prepare(first)]);
  expect(retry.id).toBe(attempt.id);
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: attempt.id } })).toBe(1);
  const variantInventory = async () => (await t.prisma.$queryRaw<{ stock: number; commerceReservedStock: number }[]>`
    SELECT stock, commerce_reserved_stock AS "commerceReservedStock" FROM product_variants WHERE id = ${variant.id}
  `)[0];
  expect(await variantInventory()).toMatchObject({ stock: 1, commerceReservedStock: 1 });
  await expect(service.prepare({ ...first, fingerprint: 'b'.repeat(64) })).rejects.toMatchObject({ response: { code: 'COMMERCE_IDEMPOTENCY_CONFLICT' } });
  await expect(service.prepare({ ...first, idempotencyKey: randomUUID() })).rejects.toMatchObject({ response: { code: 'COMMERCE_PAYMENT_ALREADY_EXISTS' } });
  await expect(service.prepare(second)).rejects.toMatchObject({ response: { code: 'COMMERCE_ITEM_UNAVAILABLE' } });
  expect(await t.prisma.$queryRaw<{ reserved: number }[]>`
    SELECT commerce_reserved_stock AS reserved FROM products WHERE id = ${otherProduct.id}
  `).toEqual([{ reserved: 0 }]);
  expect(await t.prisma.commercePaymentAttempt.count({ where: { checkoutId: secondCheckout } })).toBe(0);

  const productDetail = await t.http().get(`/api/v1/products/${mainProduct.slug}`).expect(200);
  expect(productDetail.body.commerceAvailable).toBeUndefined();
  expect(productDetail.body.variants[0]).not.toHaveProperty('commerceReservedStock');
  const partnerDetail = await t.http().get(`/api/v1/vendor/products/${mainProduct.id}`).set(bearer(seller.accessToken)).expect(200);
  expect(partnerDetail.body).not.toHaveProperty('commerceReservedStock');
  expect(partnerDetail.body.variants[0]).not.toHaveProperty('commerceReservedStock');
  const stock = await t.http().patch('/api/v1/vendor/stock').set(bearer(seller.accessToken))
    .send({ items: [{ variantId: variant.id, stock: 0 }] }).expect(409);
  expect(stock.body.code).toBe('COMMERCE_STOCK_RESERVED');
  await expect(t.prisma.product.delete({ where: { id: mainProduct.id } })).rejects.toThrow(/Commerce inventory is reserved/);
  await t.prisma.product.update({ where: { id: mainProduct.id }, data: { takenDownAt: new Date() } });

  expect(await service.claimDispatch(attempt.id, 'other-account')).toBe(false);
  expect(await service.claimDispatch(attempt.id, accountId)).toBe(false);
  await t.prisma.product.update({ where: { id: mainProduct.id }, data: { takenDownAt: null } });
  const claims = await Promise.all([service.claimDispatch(attempt.id, accountId), service.claimDispatch(attempt.id, accountId)]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect(await service.releaseVerifiedNoCharge(attempt.id, 'other-account')).toBe(false);
  await expect(service.prepare({ ...first, idempotencyKey: randomUUID() })).rejects.toMatchObject({ response: { code: 'COMMERCE_PAYMENT_ALREADY_EXISTS' } });
  const releases = await Promise.all([
    service.releaseVerifiedNoCharge(attempt.id, accountId), service.releaseVerifiedNoCharge(attempt.id, accountId),
  ]);
  expect(releases.filter(Boolean)).toHaveLength(1);
  expect(await variantInventory()).toMatchObject({ stock: 1, commerceReservedStock: 0 });
  expect(await t.prisma.commercePaymentAttempt.findUnique({ where: { id: attempt.id } })).toMatchObject({ state: 'NO_CHARGE' });
  const attempts = await Promise.allSettled([service.prepare({ ...first, idempotencyKey: randomUUID() }), service.prepare(second)]);
  const succeeded = attempts.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  expect(succeeded).toHaveLength(1);
  expect(await variantInventory()).toMatchObject({ stock: 1, commerceReservedStock: 1 });
  const next = succeeded[0]!;
  expect(await service.cancelBeforeDispatch(next.id, accountId)).toBe(true);
  expect(await service.claimDispatch(next.id, accountId)).toBe(false);
});

it('caps young buyers across concurrent checkouts and keeps known charge references in exposure', async () => {
  const buyer = await registerUser(t);
  const other = await registerUser(t);
  emails.push(buyer.email, other.email);
  const buyerRow = await t.prisma.user.findUniqueOrThrow({ where: { email: buyer.email } });
  const otherRow = await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } });
  const draft = async (price: string, accessToken = buyer.accessToken) => {
    const name = unique('sa6-spend-limit');
    const { id } = await t.prisma.product.create({ data: {
      vendorId, categoryId, name, slug: name, price, width: 1, depth: 1, height: 1, stock: 1, status: 'ACTIVE',
      commerceApproval: { create: { vendorId } },
    } });
    return prepareDraft(accessToken, [{ productId: id }]);
  };
  const firstId = await draft('100.01');
  const secondId = await draft('100.01');
  const boundaryId = await draft('200.00');
  const higherId = await draft('200.01');
  const otherId = await draft('200.00', other.accessToken);
  const input = (checkoutId: string, sandbox = accountId, buyerId = buyerRow.id) => ({
    checkoutId, buyerId, accountId: sandbox, idempotencyKey: randomUUID(), fingerprint,
  });
  const first = input(firstId);
  const second = input(secondId, 'sa6-other-sandbox-fixture');
  const excess = { response: { code: 'COMMERCE_NEW_BUYER_PAYMENT_LIMIT' } };

  await expect(service.prepare(input(higherId))).rejects.toMatchObject(excess);
  const results = await Promise.allSettled([service.prepare(first), service.prepare(second)]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const winner = results.find((result) => result.status === 'fulfilled')!.value;
  const denied = results.find((result) => result.status === 'rejected')!;
  expect(denied.reason).toMatchObject(excess);
  expect((await service.prepare(winner.checkoutId === firstId ? first : second)).id).toBe(winner.id);
  expect(await t.prisma.commercePaymentAttempt.count({ where: { checkoutId: winner.checkoutId === firstId ? secondId : firstId } })).toBe(0);
  await expect(service.prepare(input(boundaryId))).rejects.toMatchObject(excess);

  const isolated = await service.prepare(input(otherId, accountId, otherRow.id));
  expect(await service.cancelBeforeDispatch(isolated.id, isolated.accountId)).toBe(true);

  expect(await service.claimDispatch(winner.id, winner.accountId)).toBe(true);
  expect(await service.releaseVerifiedNoCharge(winner.id, winner.accountId)).toBe(true);
  const boundary = await service.prepare(input(boundaryId));
  expect(await service.cancelBeforeDispatch(boundary.id, boundary.accountId)).toBe(true);
  await t.prisma.commercePaymentAttempt.update({ where: { id: winner.id }, data: {
    providerPaymentId: '9822421', acceptedTokenDigest: 'c'.repeat(64), reconcileIssue: 'refund-confirmed',
  } });
  await expect(service.prepare(input(boundaryId))).rejects.toMatchObject(excess);

  await t.prisma.user.update({ where: { id: buyerRow.id }, data: { createdAt: new Date(Date.now() - 73 * 3_600_000) } });
  expect(await qualifyingNewBuyer(t.prisma, buyerRow.id, 72)).toBe(false);
  expect(await qualifyingNewBuyer(t.prisma, buyerRow.id, 2_147_483_647)).toBe(true);
  const aged = await service.prepare(input(higherId));
  expect(aged.state).toBe('INITIALIZING');
});
