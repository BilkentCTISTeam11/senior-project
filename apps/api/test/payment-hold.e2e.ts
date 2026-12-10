import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { verifyCheckoutWebhook } from '../src/commerce/payments/iyzico-wire';
import { type CheckoutResult, type MarketplacePaymentProvider, type PaymentReport } from '../src/commerce/payments/marketplace-provider';
import { readInventoryReservations } from '../src/commerce/payments/inventory-counters';
import { CommercePaymentHoldService } from '../src/commerce/payments/payment-hold.service';
import { CommercePaymentReservations } from '../src/commerce/payments/payment-reservations';
import { MARKETPLACE_PAYMENT, PaymentVault, type MarketplaceRuntime } from '../src/commerce/payments/payment-runtime';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.COMMERCE_ENABLED = 'on';
  process.env.IYZICO_SANDBOX_ENABLED = 'off';
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const accountId = 'e2e-held-payments';
const prefix = '/api/v1/commerce';
const secret = 'fixture-hold-hpp';
const vault = new PaymentVault(Buffer.alloc(32, 19));
const provider = {
  initialize: vi.fn(), createSubmerchant: vi.fn(), retrieveSubmerchant: vi.fn(), approve: vi.fn(), disapprove: vi.fn(), refund: vi.fn(),
  retrieve: vi.fn<MarketplacePaymentProvider['retrieve']>(), report: vi.fn<MarketplacePaymentProvider['report']>(),
} satisfies MarketplacePaymentProvider;
const sellers = new Map<string, string>();
const checkoutIds: string[] = [];
const emails: string[] = [];
let categoryId: string;
let t: TestApp;
let hold: CommercePaymentHoldService;
let reservations: CommercePaymentReservations;
let nextReference = 9000;

beforeAll(async () => {
  const runtime: MarketplaceRuntime = { accountId, checkoutReady: true, vault, provider,
    verifyWebhook: (body, signature) => verifyCheckoutWebhook(body, signature, secret, accountId) };
  t = await createTestApp([{ token: MARKETPLACE_PAYMENT, useValue: runtime }]);
  hold = t.app.get(CommercePaymentHoldService);
  reservations = t.app.get(CommercePaymentReservations);
  const slug = unique('held-category');
  categoryId = (await t.prisma.category.create({ data: { name: slug, slug, depth: 0 } })).id;
  for (const name of ['first', 'second']) {
    const seller = await registerVendor(t, unique(`held-${name}`));
    emails.push(seller.email);
    const { id } = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: seller.email } } });
    await t.prisma.vendorProfile.update({ where: { id }, data: { status: 'APPROVED' } });
    const key = `private-seller-${name}`;
    sellers.set(id, key);
    await t.prisma.commerceSubmerchant.create({ data: {
      vendorId: id, accountId, externalId: id, conversationId: randomUUID(), legalType: 'PERSONAL', state: 'ACTIVE',
      providerKey: vault.seal(['submerchant', accountId, id], key),
    } });
  }
});

afterAll(async () => {
  if (!t) return;
  try {
    await t.prisma.commercePaymentNotification.deleteMany({ where: { accountId } });
    const attempts = await t.prisma.commercePaymentAttempt.findMany({ where: { accountId, checkoutId: { in: checkoutIds } } });
    const ids = attempts.map((attempt) => attempt.id);
    for (const attempt of attempts) {
      if (attempt.state !== 'HELD' && !await reservations.cancelBeforeDispatch(attempt.id, accountId)) {
        await reservations.releaseVerifiedNoCharge(attempt.id, accountId);
      }
    }
    await t.prisma.commercePaymentSplit.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commerceStockReservation.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commercePaymentAttempt.deleteMany({ where: { id: { in: ids } } });
    const order = { checkoutId: { in: checkoutIds } };
    await t.prisma.commerceOrderEvent.deleteMany({ where: { order } });
    await t.prisma.commerceOrderLine.deleteMany({ where: { order } });
    await t.prisma.commerceOrder.deleteMany({ where: order });
    await t.prisma.commerceCheckout.deleteMany({ where: { id: { in: checkoutIds } } });
    await t.prisma.commerceSubmerchant.deleteMany({ where: { accountId, vendorId: { in: [...sellers.keys()] } } });
    if (categoryId) {
      await t.prisma.product.deleteMany({ where: { categoryId } });
      await t.prisma.category.deleteMany({ where: { id: categoryId } });
    }
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
  } finally {
    await t.close();
  }
});

async function fixture(source: 'notification' | 'hosted' = 'hosted') {
  const buyer = await registerUser(t);
  emails.push(buyer.email);
  const { id: buyerId } = await t.prisma.user.findUniqueOrThrow({ where: { email: buyer.email } });
  const auth = bearer(buyer.accessToken);
  let revision = 0;
  let quoteToken: string | null = null;
  const productIds: string[] = [];
  let variantId = '';
  for (const vendorId of sellers.keys()) {
    const slug = unique('held-product');
    const product = await t.prisma.product.create({ data: {
      vendorId, categoryId, slug, name: slug, price: '19.99', width: 1, depth: 1, height: 1,
      stock: 2, status: 'ACTIVE', commerceApproval: { create: { vendorId } },
    } });
    productIds.push(product.id);
    if (productIds.length === 2) {
      variantId = (await t.prisma.productVariant.create({ data: {
        productId: product.id, name: 'Walnut', type: 'COLOUR', value: '#48311f', stock: 1, available: true,
      } })).id;
    }
    const { body } = await t.http().put(`${prefix}/cart/lines`).set(auth)
      .send({ productId: product.id, variantId: variantId || undefined, revision, quantity: 1 }).expect(200);
    ({ revision, quoteToken } = body);
  }
  const { body } = await t.http().post(`${prefix}/checkouts`).set(auth).set('Idempotency-Key', randomUUID()).send({ revision, quoteToken }).expect(201);
  const id = body.id as string;
  checkoutIds.push(id);
  const token = randomUUID();
  const tokenDigest = vault.digest('token', accountId, token);
  const attempt = await reservations.prepare({ checkoutId: id, accountId, buyerId, idempotencyKey: randomUUID(),
    fingerprint: vault.digest('checkout', accountId, token) });
  expect(await reservations.claimDispatch(attempt.id, accountId)).toBe(true);
  const paymentId = String(nextReference++);
  if (source === 'notification') {
    const iyziEventType = 'CHECKOUT_FORM_AUTH';
    const signature = createHmac('sha256', secret).update(secret + iyziEventType + paymentId + token + attempt.conversationId + 'SUCCESS').digest('hex');
    await t.http().post(`${prefix}/iyzico/webhook`).set('X-IYZ-SIGNATURE-V3', signature).send({
      iyziEventType, iyziPaymentId: paymentId, token, paymentConversationId: attempt.conversationId, status: 'SUCCESS',
    }).expect(204);
  } else {
    await t.prisma.commercePaymentAttempt.update({ where: { id: attempt.id }, data: { tokenDigest, state: 'AWAITING_BUYER',
      hostedPayload: vault.seal(['checkout', accountId, attempt.id], JSON.stringify({ token })),
    } });
  }

  const lines = await t.prisma.commerceOrderLine.findMany({ where: { order: { checkoutId: id } }, include: { order: true }, orderBy: { id: 'asc' } });
  expect(lines).toHaveLength(2);
  const total = lines.reduce((sum, line) => sum + line.subtotalMinor, 0n);
  const retrieved: CheckoutResult = {
    paymentId, paymentStatus: 'SUCCESS', fraudStatus: 'approved', installment: 1, priceMinor: total, chargedMinor: total,
    items: lines.map((line) => ({ id: line.id, transactionId: String(nextReference++), status: '1',
      priceMinor: line.subtotalMinor, chargedMinor: line.subtotalMinor, sellerMinor: line.subtotalMinor - line.commissionMinor!,
      submerchantKey: sellers.get(line.order.vendorId!)!, sellerPayout: null,
    })),
  };
  const report: PaymentReport = { payments: [{ paymentId, basketId: id, threeDS: true, paymentStatus: '1', fraudStatus: '1', priceMinor: total,
    chargedMinor: total, refundStatus: 'NOT_REFUNDED', cancellations: [], items: retrieved.items.map((item) => ({
      transactionId: item.transactionId, status: '1', priceMinor: item.priceMinor, chargedMinor: item.chargedMinor, sellerMinor: item.sellerMinor,
      sellerPayout: '17.40000001', processingFee: '0.09999999', processingCommission: null, refunds: [],
    })),
  }] };
  provider.retrieve.mockResolvedValue({ kind: 'ok', value: retrieved });
  provider.report.mockResolvedValue({ kind: 'ok', value: report });
  return { id, buyerId, auth, attemptId: attempt.id, paymentId, token, tokenDigest, productIds, variantId, retrieved, report };
}

async function expectUnchanged({ id, attemptId, productIds, variantId }: Awaited<ReturnType<typeof fixture>>) {
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: attemptId } }))
    .toMatchObject({ state: 'AWAITING_BUYER', acceptedTokenDigest: null, providerPaymentId: null });
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: id, state: 'CREATED', stateRevision: 0 } })).toBe(2);
  expect(await t.prisma.commercePaymentSplit.count({ where: { attemptId } })).toBe(0);
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId, state: 'ACTIVE' } })).toBe(2);
  expect(await t.prisma.product.findUniqueOrThrow({ where: { id: productIds[0] } })).toMatchObject({ stock: 2 });
  expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).toMatchObject({ stock: 1, available: true });
  const counters = await readInventoryReservations(t.prisma, productIds);
  expect(counters.products.get(productIds[0]!)).toBe(1);
  expect(counters.variants.get(variantId)).toBe(1);
}

it('accepts a recovered mixed-vendor hold once under concurrency and consumes both types of inventory', async () => {
  const { id, attemptId, paymentId, tokenDigest, productIds, variantId } = await fixture('notification');
  const result = { kind: 'held', paymentId };
  expect(await Promise.all([hold.accept(attemptId), hold.accept(attemptId)])).toEqual([result, result]);
  const calls = provider.retrieve.mock.calls.length;
  expect(await hold.accept(attemptId)).toEqual(result);
  expect(provider.retrieve).toHaveBeenCalledTimes(calls);
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).toMatchObject({
    state: 'HELD', acceptedTokenDigest: tokenDigest, tokenDigest: null, hostedPayload: null, providerPaymentId: paymentId,
  });
  expect(await t.prisma.commercePaymentSplit.findMany({ where: { attemptId } })).toMatchObject(Array(2).fill({
    accountId, grossMinor: 1999n, sellerMinor: 1759n, sellerPayout: '17.40000001', processingFee: '0.09999999',
  }));
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId, state: 'CONSUMED' } })).toBe(2);
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: id, state: 'PAID_HELD', stateRevision: 1 } })).toBe(2);
  expect(await t.prisma.commerceOrderEvent.count({ where: { order: { checkoutId: id }, source: 'PROVIDER', state: 'PAID_HELD' } })).toBe(2);
  expect(await t.prisma.product.findUniqueOrThrow({ where: { id: productIds[0] } })).toMatchObject({ stock: 1 });
  expect(await t.prisma.product.findUniqueOrThrow({ where: { id: productIds[1] } })).toMatchObject({ stock: 2 });
  expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).toMatchObject({ stock: 0, available: false });
  const counters = await readInventoryReservations(t.prisma, productIds);
  expect(counters.products.size + counters.variants.size).toBe(0);
});

it('blocks fulfillment after a seller loses listing rights during provider reads', async () => {
  const payment = await fixture();
  provider.report.mockImplementationOnce(async () => {
    await t.prisma.commerceApproval.delete({ where: { productId: payment.productIds[1] } });
    return { kind: 'ok', value: payment.report };
  });
  expect(await hold.accept(payment.attemptId)).toEqual({ kind: 'review', reason: 'checkout-ineligible' });
  await expectUnchanged(payment);
});

it('rolls back state and both stock decrements when a provider transaction ID was already accepted', async () => {
  const first = await fixture();
  expect(await hold.accept(first.attemptId)).toEqual({ kind: 'held', paymentId: first.paymentId });
  const second = await fixture();
  const usedId = first.retrieved.items[1]!.transactionId;
  second.retrieved.items[1]!.transactionId = usedId;
  second.report.payments[0]!.items[1]!.transactionId = usedId;
  expect(await hold.accept(second.attemptId)).toEqual({ kind: 'review', reason: 'payment-reference-conflict' });
  await expectUnchanged(second);
});

it('keeps the hold pending for review after account deletion is requested', async () => {
  const payment = await fixture();
  await t.prisma.accountDeletion.create({ data: { userId: payment.buyerId, hardDeleteAt: new Date() } });
  expect(await hold.accept(payment.attemptId)).toEqual({ kind: 'review', reason: 'checkout-ineligible' });
  await expectUnchanged(payment);
});

it('prevents another checkout from publishing a token already accepted through notifications', async () => {
  const accepted = await fixture('notification');
  expect(await hold.accept(accepted.attemptId)).toEqual({ kind: 'held', paymentId: accepted.paymentId });
  const other = await fixture();
  expect(await reservations.releaseVerifiedNoCharge(other.attemptId, accountId)).toBe(true);
  provider.initialize.mockResolvedValueOnce({ kind: 'ok', value: {
    token: accepted.token, hostedUrl: `https://sandbox-cpp.iyzipay.com/checkout?token=${accepted.token}`,
  } });
  const address = { address: 'Fixture district', contactName: 'Test Buyer', city: 'Ankara', country: 'Turkey' };
  const idempotencyKey = randomUUID();
  await t.http().post(`${prefix}/checkouts/${other.id}/payment`).set(other.auth).set('Idempotency-Key', idempotencyKey).send({
    billingAddress: address, shippingAddress: address,
    buyer: { name: 'Test', surname: 'Buyer', identityNumber: 'fixture', gsmNumber: '+905550001111', registrationAddress: address.address,
      city: address.city, country: address.country },
  }).expect(200, { state: 'RECONCILING', hostedUrl: null });
  const rejected = await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { checkoutId_idempotencyKey: { checkoutId: other.id, idempotencyKey } } });
  expect(rejected).toMatchObject({ state: 'RECONCILING', hostedPayload: null, tokenDigest: null });
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: rejected.id, state: 'ACTIVE' } })).toBe(2);
});
