import { createHmac, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { transitionOrder, VERIFIED_CARRIER_DELIVERY_REASON } from '../src/commerce/order-state';
import { DeliveryAutoConfirmationWorker } from '../src/commerce/delivery-auto-confirmation';
import { ClaimSettlementPreparation } from '../src/commerce/payments/claim-settlement-preparation';
import { verifyCheckoutWebhook } from '../src/commerce/payments/iyzico-wire';
import { type CheckoutResult, type MarketplacePaymentProvider, type PaymentReport } from '../src/commerce/payments/marketplace-provider';
import { readInventoryReservations } from '../src/commerce/payments/inventory-counters';
import { NonShipmentRefundPreparation } from '../src/commerce/payments/non-shipment-refund';
import { CommercePaymentHoldService } from '../src/commerce/payments/payment-hold.service';
import { SandboxPaymentReconciler } from '../src/commerce/payments/payment-reconciler';
import { PaymentRefundPreparationService } from '../src/commerce/payments/payment-refund-preparation.service';
import { PayoutPreparationService } from '../src/commerce/payments/payout-preparation.service';
import { SandboxPayoutWorker } from '../src/commerce/payments/payout-worker';
import { SandboxPaymentRefundWorker } from '../src/commerce/payments/payment-refund-worker';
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
  readSubmerchantBank: vi.fn(), changeSubmerchantBank: vi.fn(),
  initialize: vi.fn(), createSubmerchant: vi.fn(), retrieveSubmerchant: vi.fn(), approve: vi.fn(), disapprove: vi.fn(),
  refund: vi.fn<MarketplacePaymentProvider['refund']>(),
  retrieve: vi.fn<MarketplacePaymentProvider['retrieve']>(), report: vi.fn<MarketplacePaymentProvider['report']>(),
} satisfies MarketplacePaymentProvider;
const sellers = new Map<string, string>();
const sellerTokens = new Map<string, string>();
const checkoutIds: string[] = [];
const emails: string[] = [];
let categoryId: string;
let t: TestApp;
let hold: CommercePaymentHoldService;
let reservations: CommercePaymentReservations;
let runtime: MarketplaceRuntime;
let reconciler: SandboxPaymentReconciler;
let refundWorker: SandboxPaymentRefundWorker;
let nextReference = 9000;

beforeAll(async () => {
  runtime = { accountId, checkoutReady: true, vault, provider,
    verifyWebhook: (body, signature) => verifyCheckoutWebhook(body, signature, secret, accountId) };
  t = await createTestApp([{ token: MARKETPLACE_PAYMENT, useValue: runtime }]);
  hold = t.app.get(CommercePaymentHoldService);
  reservations = t.app.get(CommercePaymentReservations);
  reconciler = t.app.get(SandboxPaymentReconciler);
  refundWorker = t.app.get(SandboxPaymentRefundWorker);
  const slug = unique('held-category');
  categoryId = (await t.prisma.category.create({ data: { name: slug, slug, depth: 0 } })).id;
  for (const name of ['first', 'second']) {
    const seller = await registerVendor(t, unique(`held-${name}`));
    emails.push(seller.email);
    const { id } = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: seller.email } } });
    await t.prisma.vendorProfile.update({ where: { id }, data: { status: 'APPROVED' } });
    const key = `private-seller-${name}`;
    sellers.set(id, key);
    sellerTokens.set(id, seller.accessToken);
    await t.prisma.commerceSubmerchant.create({ data: {
      vendorId: id, accountId, externalId: id, conversationId: randomUUID(), legalType: 'PERSONAL', state: 'ACTIVE',
      providerKey: vault.seal(['submerchant', accountId, id], key),
    } });
  }
});

afterEach(async () => {
  if (!t) return;
  await t.prisma.commercePayoutPlan.updateMany({ where: { attempt: { checkoutId: { in: checkoutIds } }, finishedAs: null }, data: {
    processAfter: null, leaseId: null, leaseUntil: null, finishedAs: 'STOPPED',
  } });
  await t.prisma.commerceRefundPlan.updateMany({ where: { attempt: { checkoutId: { in: checkoutIds } } }, data: {
    processAfter: null, leaseId: null, leaseUntil: null,
  } });
  await t.prisma.commercePaymentAttempt.updateMany({ where: { checkoutId: { in: checkoutIds } }, data: {
    reconcileAfter: null, reconcileLeaseId: null, reconcileLeaseUntil: null,
  } });
});

afterAll(async () => {
  if (!t) return;
  try {
    await t.prisma.commercePaymentNotification.deleteMany({ where: { accountId } });
    const attempts = await t.prisma.commercePaymentAttempt.findMany({ where: { checkoutId: { in: checkoutIds } } });
    const ids = attempts.map((attempt) => attempt.id);
    await t.prisma.commercePayoutOperation.deleteMany({ where: { plan: { attemptId: { in: ids } } } });
    await t.prisma.commercePayoutPlan.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commerceRefundOperation.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commerceRefundPlan.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commerceClaimSettlementOutcome.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commerceClaimSettlement.deleteMany({ where: { attemptId: { in: ids } } });
    // Only fixture settlements are cleared here so their test reservations can be released.
    await t.prisma.commercePaymentAttempt.updateMany({ where: { id: { in: ids }, state: { not: 'HELD' }, providerPaymentId: { not: null } },
      data: { providerPaymentId: null, acceptedTokenDigest: null } });
    for (const attempt of attempts) {
      if (attempt.state !== 'HELD' && !await reservations.cancelBeforeDispatch(attempt.id, attempt.accountId)) {
        await reservations.releaseVerifiedNoCharge(attempt.id, attempt.accountId);
      }
    }
    await t.prisma.commercePaymentSplit.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commerceProviderTransaction.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commerceStockReservation.deleteMany({ where: { attemptId: { in: ids } } });
    await t.prisma.commercePaymentAttempt.deleteMany({ where: { id: { in: ids } } });
    const order = { checkoutId: { in: checkoutIds } };
    await t.prisma.commerceClaimRefundProposalResponse.deleteMany({ where: { proposal: { claim: { order } } } });
    await t.prisma.commerceClaimRefundProposal.deleteMany({ where: { claim: { order } } });
    await t.prisma.commerceClaimInspection.deleteMany({ where: { claim: { order } } });
    await t.prisma.commerceClaimEvidencePhoto.deleteMany({ where: { evidence: { claim: { order } } } });
    await t.prisma.commerceClaimEvidence.deleteMany({ where: { claim: { order } } });
    await t.prisma.commerceOrderClaim.deleteMany({ where: { order } });
    await t.prisma.commerceShipmentPhoto.deleteMany({ where: { shipment: { order } } });
    await t.prisma.commerceShipment.deleteMany({ where: { order } });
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

function notify({ token, conversationId, paymentId }: { token: string; conversationId: string; paymentId: string }, status = 'SUCCESS') {
  const iyziEventType = 'CHECKOUT_FORM_AUTH';
  const signature = createHmac('sha256', secret).update(secret + iyziEventType + paymentId + token + conversationId + status).digest('hex');
  return t.http().post(`${prefix}/iyzico/webhook`).set('X-IYZ-SIGNATURE-V3', signature).send({
    iyziEventType, iyziPaymentId: paymentId, token, paymentConversationId: conversationId, status,
  });
}

async function fixture(source: 'notification' | 'hosted' = 'hosted', extraItem = false) {
  const buyer = await registerUser(t);
  emails.push(buyer.email);
  const { id: buyerId } = await t.prisma.user.findUniqueOrThrow({ where: { email: buyer.email } });
  const auth = bearer(buyer.accessToken);
  let revision = 0;
  let quoteToken: string | null = null;
  const productIds: string[] = [];
  let variantId = '';
  const vendorIds = [...sellers.keys()];
  if (extraItem) vendorIds.push(vendorIds[0]!);
  for (const vendorId of vendorIds) {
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
      .send({ productId: product.id, variantId: productIds.length === 2 ? variantId : undefined, revision, quantity: 1 }).expect(200);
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
    await notify({ token, conversationId: attempt.conversationId, paymentId }).expect(204);
  } else {
    await t.prisma.commercePaymentAttempt.update({ where: { id: attempt.id }, data: { tokenDigest, state: 'AWAITING_BUYER',
      hostedPayload: vault.seal(['checkout', accountId, attempt.id], JSON.stringify({ token })),
    } });
  }

  const lines = await t.prisma.commerceOrderLine.findMany({ where: { order: { checkoutId: id } }, include: { order: true }, orderBy: { id: 'asc' } });
  expect(lines).toHaveLength(vendorIds.length);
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
  return { id, buyerId, auth, attemptId: attempt.id, conversationId: attempt.conversationId, paymentId, token, tokenDigest, productIds, variantId, retrieved, report };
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

function secondWorker() {
  return new SandboxPaymentReconciler(t.prisma, hold, t.app.get(PaymentRefundPreparationService), t.app.get(AppConfigService), runtime);
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

it('waits for a checkout signal, then only one worker takes a browser return to a hold', async () => {
  const payment = await fixture();
  provider.retrieve.mockClear();
  await reconciler.tick();
  expect(provider.retrieve).not.toHaveBeenCalled();
  await t.http().post(`${prefix}/iyzico/callback`).type('form').send({ token: payment.token }).expect(303);
  await Promise.all([reconciler.tick(), secondWorker().tick(), reconciler.tick()]);
  expect(provider.retrieve).toHaveBeenCalledOnce();
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: payment.attemptId } })).toMatchObject({
    state: 'HELD', reconcileChecks: 1, reconcileLeaseId: null, reconcileLeaseUntil: null, reconcileAfter: null,
  });
  await reconciler.tick();
  expect(provider.retrieve).toHaveBeenCalledOnce();
});

it('restricts signed work to the configured account and skips unknown events', async () => {
  const foreign = await fixture();
  await t.prisma.commercePaymentAttempt.update({ where: { id: foreign.attemptId }, data: { accountId: 'other-sandbox-merchant',
    state: 'RECONCILING', tokenDigest: null, hostedPayload: null,
  } });
  await notify(foreign).expect(204);
  await notify({ ...foreign, conversationId: randomUUID() }).expect(204);
  const known = await fixture('notification');
  provider.retrieve.mockClear();
  await reconciler.tick();
  expect(provider.retrieve).toHaveBeenCalledExactlyOnceWith({ conversationId: known.conversationId, basketId: known.id, token: known.token });
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: foreign.attemptId } })).toMatchObject({
    accountId: 'other-sandbox-merchant', state: 'RECONCILING', reconcileChecks: 0, reconcileWakeVersion: 0,
  });
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: known.attemptId } })).toMatchObject({ state: 'HELD' });
});

it('reclaims an expired lease and ignores the old worker’s later verified result', async () => {
  const payment = await fixture('notification');
  const inReport = gate();
  const reported = gate();
  provider.report.mockImplementationOnce(async () => {
    inReport.open();
    await reported.promise;
    return { kind: 'ok', value: payment.report };
  }).mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
  const first = reconciler.tick();
  try {
    await Promise.race([inReport.promise, first.then(() => { throw new Error('The first worker did not reach Reporting'); })]);
    await t.prisma.commercePaymentAttempt.update({ where: { id: payment.attemptId }, data: { reconcileLeaseUntil: new Date(0) } });
    await secondWorker().tick();
  } finally {
    reported.open();
    await first;
  }
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: payment.attemptId } })).toMatchObject({
    state: 'DISPATCHING', reconcileChecks: 2, reconcileIssue: 'provider-pending', reconcileLeaseId: null,
  });
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: payment.attemptId, state: 'ACTIVE' } })).toBe(2);
  await t.prisma.commercePaymentAttempt.update({ where: { id: payment.attemptId }, data: { reconcileAfter: new Date(0) } });
  await secondWorker().tick();
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: payment.attemptId } })).toMatchObject({
    state: 'HELD', reconcileChecks: 3, reconcileIssue: null,
  });
});

it('backs off a transient failure, ignores replay and preserves a new notification while checking evidence', async () => {
  const payment = await fixture('notification');
  provider.retrieve.mockClear().mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
  await reconciler.tick();
  await notify(payment).expect(204);
  await reconciler.tick();
  expect(provider.retrieve).toHaveBeenCalledOnce();
  await notify(payment, 'CALLBACK_THREEDS').expect(204);
  provider.report.mockImplementationOnce(async () => {
    await notify(payment, 'INIT_THREEDS').expect(204);
    return { kind: 'ok', value: { payments: [{ ...payment.report.payments[0]!, threeDS: false }] } };
  });
  await reconciler.tick();
  expect(provider.retrieve).toHaveBeenCalledTimes(3);
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: payment.attemptId } })).toMatchObject({
    state: 'HELD', reconcileChecks: 3, reconcileWakeVersion: 3, reconcileIssue: null,
  });
});

it('parks an exhausted checkout without releasing stock or waking again for new events', async () => {
  const payment = await fixture('notification');
  await t.prisma.commercePaymentAttempt.update({ where: { id: payment.attemptId }, data: { reconcileChecks: 47 } });
  provider.retrieve.mockClear().mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
  await reconciler.tick();
  await notify(payment, 'CALLBACK_THREEDS').expect(204);
  await reconciler.tick();
  expect(provider.retrieve).toHaveBeenCalledOnce();
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: payment.attemptId } })).toMatchObject({
    state: 'RECONCILING', reconcileChecks: 48, reconcileAfter: null, reconcileLeaseId: null, reconcileIssue: 'retry-exhausted',
  });
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: payment.attemptId, state: 'ACTIVE' } })).toBe(2);
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: payment.id, state: 'CREATED' } })).toBe(2);
});

it('checks older hosted payments without a signal and parks old dispatches with no token without calling iyzico', async () => {
  const unknown = await fixture();
  await t.prisma.commercePaymentAttempt.update({ where: { id: unknown.attemptId }, data: {
    createdAt: new Date(Date.now() - 25 * 60 * 60_000), state: 'DISPATCHING', hostedPayload: null, tokenDigest: null,
  } });
  provider.retrieve.mockClear();
  await reconciler.tick();
  expect(provider.retrieve).not.toHaveBeenCalled();
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: unknown.attemptId } })).toMatchObject({
    state: 'RECONCILING', reconcileChecks: 1, reconcileAfter: null, reconcileIssue: 'retry-exhausted',
  });
  const hosted = await fixture();
  await t.prisma.commercePaymentAttempt.update({ where: { id: hosted.attemptId }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
  const restarted = await createTestApp([{ token: MARKETPLACE_PAYMENT, useValue: runtime }]);
  try {
    await restarted.app.get(SandboxPaymentReconciler).tick();
  } finally {
    await restarted.close();
  }
  expect(provider.retrieve).toHaveBeenCalledExactlyOnceWith({ conversationId: hosted.conversationId, basketId: hosted.id, token: hosted.token });
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: hosted.attemptId } })).toMatchObject({ state: 'HELD' });
});

it('prepares full item refunds for a verified non-3DS charge without changing orders or stock', async () => {
  const payment = await fixture('notification');
  payment.report.payments[0]!.threeDS = false;
  await reconciler.tick();
  const plan = await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId: payment.attemptId }, include: { operations: true } });
  expect(plan).toMatchObject({ reason: 'non-3ds', accountId, operations: [
    expect.objectContaining({ amountMinor: 1999n, state: 'PREPARED' }), expect.objectContaining({ amountMinor: 1999n, state: 'PREPARED' }),
  ] });
  expect(new Set(plan.operations.map(({ conversationId }) => conversationId)).size).toBe(2);
  expect(plan.operations.map(({ transactionId }) => transactionId).sort()).toEqual(payment.retrieved.items.map(({ transactionId }) => transactionId).sort());
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: payment.attemptId } })).toMatchObject({
    state: 'RECONCILING', providerPaymentId: payment.paymentId, reconcileAfter: null, reconcileIssue: 'refund-prepared',
  });
  expect(await reservations.releaseVerifiedNoCharge(payment.attemptId, accountId)).toBe(false);
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: payment.attemptId, state: 'ACTIVE' } })).toBe(2);
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: payment.id, state: 'CREATED', stateRevision: 0 } })).toBe(2);
  await notify(payment, 'CALLBACK_THREEDS').expect(204);
  await reconciler.tick();
  expect(await t.prisma.commerceRefundOperation.count({ where: { attemptId: payment.attemptId } })).toBe(2);
  expect(provider.refund).not.toHaveBeenCalled();
});

it('does not prepare refunds based on non-3DS alone when a reported item amount disagrees', async () => {
  const payment = await fixture('notification');
  payment.report.payments[0]!.threeDS = false;
  payment.report.payments[0]!.items[1]!.chargedMinor = 1n;
  await reconciler.tick();
  expect(await t.prisma.commerceRefundPlan.count({ where: { attemptId: payment.attemptId } })).toBe(0);
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: payment.attemptId } })).toMatchObject({
    state: 'RECONCILING', providerPaymentId: null, reconcileIssue: 'refund-evidence-conflict', reconcileAfter: null,
  });
});

it('ignores signed success for a checkout attempt cancelled before dispatch', async () => {
  const payment = await fixture();
  await reservations.releaseVerifiedNoCharge(payment.attemptId, accountId);
  const prepared = await reservations.prepare({ checkoutId: payment.id, buyerId: payment.buyerId, accountId,
    idempotencyKey: randomUUID(), fingerprint: vault.digest('checkout', accountId, randomUUID()) });
  expect(await reservations.cancelBeforeDispatch(prepared.id, accountId)).toBe(true);
  await notify({ ...payment, conversationId: prepared.conversationId }).expect(204);
  provider.retrieve.mockClear();
  await reconciler.tick();
  expect(provider.retrieve).not.toHaveBeenCalled();
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: prepared.id } })).toMatchObject({
    state: 'NO_CHARGE', dispatchClaimedAt: null, reconcileChecks: 0, reconcileAfter: null,
  });
});

it('prepares only the original late charge when a newer payment already holds the same checkout', async () => {
  const original = await fixture();
  expect(await reservations.releaseVerifiedNoCharge(original.attemptId, accountId)).toBe(true);
  const newer = await reservations.prepare({ checkoutId: original.id, buyerId: original.buyerId, accountId,
    idempotencyKey: randomUUID(), fingerprint: vault.digest('checkout', accountId, randomUUID()) });
  expect(await reservations.claimDispatch(newer.id, accountId)).toBe(true);
  const token = randomUUID();
  await t.prisma.commercePaymentAttempt.update({ where: { id: newer.id }, data: { state: 'AWAITING_BUYER',
    tokenDigest: vault.digest('token', accountId, token), hostedPayload: vault.seal(['checkout', accountId, newer.id], JSON.stringify({ token })),
  } });
  const paymentId = String(nextReference++);
  const items = original.retrieved.items.map((line) => ({ ...line, transactionId: String(nextReference++) }));
  provider.retrieve.mockResolvedValueOnce({ kind: 'ok', value: { ...original.retrieved, paymentId, items } });
  provider.report.mockResolvedValueOnce({ kind: 'ok', value: { payments: original.report.payments.map((payment) => ({
    ...payment, paymentId, items: payment.items.map((line, i) => ({ ...line, transactionId: items[i]!.transactionId })),
  })) } });
  expect(await hold.accept(newer.id)).toEqual({ kind: 'held', paymentId });

  await notify(original).expect(204);
  await Promise.all([reconciler.tick(), secondWorker().tick()]);
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: original.attemptId } })).toMatchObject({
    state: 'NO_CHARGE', providerPaymentId: original.paymentId, reconcileIssue: 'refund-prepared',
  });
  const plan = await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId: original.attemptId }, include: { operations: true } });
  expect(plan.reason).toBe('late-charge');
  expect(plan.operations.map(({ transactionId }) => transactionId).sort()).toEqual(original.retrieved.items.map(({ transactionId }) => transactionId).sort());
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: newer.id } })).toMatchObject({ state: 'HELD', providerPaymentId: paymentId });
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: original.id, state: 'PAID_HELD', stateRevision: 1 } })).toBe(2);
  expect(await t.prisma.product.findUniqueOrThrow({ where: { id: original.productIds[0] } })).toMatchObject({ stock: 1 });
  expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: original.variantId } })).toMatchObject({ stock: 0 });
  expect(provider.refund).not.toHaveBeenCalled();

  const refunds = new Map<string, ReportedRefund>();
  provider.refund.mockImplementation(async ({ transactionId, conversationId, amountMinor }) => {
    refunds.set(transactionId, { id: String(nextReference++), conversationId, amountMinor, status: '1' });
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(original, refunds, refunds.size === 2 ? 'TOTALLY_REFUNDED' : 'PARTIALLY_REFUNDED') });
    return { kind: 'ok', value: { transactionId, amountMinor } };
  });
  try {
    for (let i = 0; i < 3; i++) {
      await dueRefund(original.attemptId);
      await refundWorker.tick();
    }
    expect(provider.refund).toHaveBeenCalledTimes(2);
  } finally {
    provider.refund.mockReset();
  }
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: original.attemptId } })).toMatchObject({ state: 'NO_CHARGE', reconcileIssue: 'refund-confirmed' });
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: newer.id } })).toMatchObject({ state: 'HELD', providerPaymentId: paymentId });
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: newer.id, state: 'CONSUMED' } })).toBe(2);
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: original.id, state: 'PAID_HELD', stateRevision: 1 } })).toBe(2);
  await t.http().get(`${prefix}/checkouts/${original.id}/payment`).set(original.auth).expect(200, { state: 'HELD', hostedUrl: null });
});

it('keeps a success received before no-charge release and blocks a fresh attempt after verifying it', async () => {
  const payment = await fixture('notification');
  expect(await reservations.releaseVerifiedNoCharge(payment.attemptId, accountId)).toBe(true);
  await reconciler.tick();
  await t.http().get(`${prefix}/checkouts/${payment.id}/payment`).set(payment.auth).expect(200, { state: 'RECONCILING', hostedUrl: null });
  await expect(reservations.prepare({ checkoutId: payment.id, buyerId: payment.buyerId, accountId, idempotencyKey: randomUUID(),
    fingerprint: vault.digest('checkout', accountId, randomUUID()),
  })).rejects.toMatchObject({ response: { code: 'COMMERCE_PAYMENT_ALREADY_EXISTS' } });
  expect(await t.prisma.commerceRefundPlan.count({ where: { attemptId: payment.attemptId } })).toBe(1);
});

it('refuses to prepare a refund for a provider transaction already owned by a held payment', async () => {
  const existing = await fixture();
  expect(await hold.accept(existing.attemptId)).toEqual({ kind: 'held', paymentId: existing.paymentId });
  const conflicting = await fixture('notification');
  const transactionId = existing.retrieved.items[0]!.transactionId;
  conflicting.retrieved.items[0]!.transactionId = transactionId;
  conflicting.report.payments[0]!.items[0]!.transactionId = transactionId;
  conflicting.report.payments[0]!.threeDS = false;
  await reconciler.tick();
  expect(await t.prisma.commerceRefundPlan.count({ where: { attemptId: conflicting.attemptId } })).toBe(0);
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: conflicting.attemptId } })).toMatchObject({
    state: 'RECONCILING', providerPaymentId: null, reconcileIssue: 'payment-reference-conflict',
  });
  expect(await t.prisma.commerceProviderTransaction.findUniqueOrThrow({ where: { accountId_transactionId: { accountId, transactionId } } }))
    .toMatchObject({ attemptId: existing.attemptId });
});

type PaymentFixture = Awaited<ReturnType<typeof fixture>>;
type ReportedRefund = PaymentReport['payments'][number]['items'][number]['refunds'][number];

async function dueRefund(attemptId: string) {
  await t.prisma.commerceRefundPlan.update({ where: { attemptId }, data: { processAfter: new Date(0) } });
}

function refundReport(payment: PaymentFixture, refunds: Map<string, ReportedRefund>, status: PaymentReport['payments'][number]['refundStatus']) {
  const [original] = payment.report.payments;
  return { payments: [{ ...original!, refundStatus: status, items: original!.items.map((line) => ({
    ...line, refunds: refunds.has(line.transactionId) ? [refunds.get(line.transactionId)!] : [],
  })) }] } satisfies PaymentReport;
}

async function non3dsRefundFixture() {
  const payment = await fixture('notification');
  payment.report.payments[0]!.threeDS = false;
  await reconciler.tick();
  return payment;
}

it('sends each item once and completes only after both exact refunds and the full aggregate are reported', async () => {
  const payment = await non3dsRefundFixture();
  const refunds = new Map<string, ReportedRefund>();
  let committed: unknown;
  provider.refund.mockClear().mockImplementationOnce(async (request) => {
    committed = await t.prisma.commerceRefundOperation.findUniqueOrThrow({ where: {
      accountId_transactionId: { accountId, transactionId: request.transactionId },
    } });
    return { kind: 'unresolved', reason: 'transport' };
  });
  const second = new SandboxPaymentRefundWorker(t.prisma, t.app.get(AppConfigService), runtime, t.app.get(NonShipmentRefundPreparation));
  await Promise.all([refundWorker.tick(), second.tick()]);
  expect(provider.refund).toHaveBeenCalledOnce();
  const [first] = provider.refund.mock.calls[0]!;
  expect(first).toMatchObject({ paymentId: payment.paymentId, amountMinor: 1999n });
  expect(committed).toMatchObject({ state: 'DISPATCHING', conversationId: first.conversationId, amountMinor: first.amountMinor });

  await dueRefund(payment.attemptId);
  await second.tick();
  expect(provider.refund).toHaveBeenCalledOnce();
  refunds.set(first.transactionId, { id: '90000001', conversationId: first.conversationId, amountMinor: first.amountMinor, status: '1' });
  provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'NOT_REFUNDED') });
  await dueRefund(payment.attemptId);
  await refundWorker.tick();
  expect(provider.refund).toHaveBeenCalledOnce();

  provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
  provider.refund.mockImplementationOnce(async ({ transactionId, amountMinor }) => ({ kind: 'ok', value: { transactionId, amountMinor } }));
  await dueRefund(payment.attemptId);
  await refundWorker.tick();
  expect(provider.refund).toHaveBeenCalledTimes(2);
  const [last] = provider.refund.mock.calls[1]!;
  expect(last.transactionId).not.toBe(first.transactionId);
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: payment.attemptId, state: 'ACTIVE' } })).toBe(2);
  refunds.set(last.transactionId, { id: '90000002', conversationId: last.conversationId, amountMinor: last.amountMinor, status: '1' });
  provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'TOTALLY_REFUNDED') });
  await dueRefund(payment.attemptId);
  await second.tick();
  await refundWorker.tick();
  expect(provider.refund).toHaveBeenCalledTimes(2);
  expect(await t.prisma.commerceRefundOperation.count({ where: { attemptId: payment.attemptId, state: 'CONFIRMED' } })).toBe(2);
  expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId: payment.attemptId } })).toMatchObject({ completedAt: expect.any(Date), processAfter: null });
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: payment.attemptId, state: 'RELEASED' } })).toBe(2);
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: payment.id, state: 'CREATED', stateRevision: 0 } })).toBe(2);
  expect(await t.prisma.product.findUniqueOrThrow({ where: { id: payment.productIds[0] } })).toMatchObject({ stock: 2 });
  expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: payment.variantId } })).toMatchObject({ stock: 1 });
  await t.http().get(`${prefix}/checkouts/${payment.id}/payment`).set(payment.auth).expect(200, { state: 'COMPENSATED', hostedUrl: null });
});

it('does not send a non-3DS refund if the latest report instead confirms 3DS', async () => {
  const payment = await non3dsRefundFixture();
  provider.refund.mockClear();
  provider.report.mockClear();
  await new SandboxPaymentRefundWorker(t.prisma, t.app.get(AppConfigService), { ...runtime, checkoutReady: false }, t.app.get(NonShipmentRefundPreparation)).tick();
  expect(provider.report).not.toHaveBeenCalled();
  expect(provider.refund).not.toHaveBeenCalled();
  payment.report.payments[0]!.threeDS = true;
  await refundWorker.tick();
  expect(provider.refund).not.toHaveBeenCalled();
  expect(await t.prisma.commerceRefundOperation.count({ where: { attemptId: payment.attemptId, state: 'PREPARED' } })).toBe(2);
  expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId: payment.attemptId } })).toMatchObject({ issue: 'refund-report-conflict', processAfter: null });
});

it('recovers a persisted dispatch after restart by reading only and rejects an unrelated refund reference', async () => {
  const payment = await non3dsRefundFixture();
  const operation = await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { attemptId: payment.attemptId } });
  await t.prisma.commerceRefundOperation.update({ where: { attemptId_orderLineId: {
    attemptId: operation.attemptId, orderLineId: operation.orderLineId,
  } }, data: { state: 'DISPATCHING' } });
  await t.prisma.commerceRefundPlan.update({ where: { attemptId: payment.attemptId }, data: { leaseId: randomUUID(), leaseUntil: new Date(0) } });
  provider.refund.mockClear();
  const restarted = await createTestApp([{ token: MARKETPLACE_PAYMENT, useValue: runtime }]);
  try {
    await restarted.app.get(SandboxPaymentRefundWorker).tick();
  } finally {
    await restarted.close();
  }
  expect(provider.refund).not.toHaveBeenCalled();
  provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, new Map([[operation.transactionId, {
    id: '90000003', conversationId: randomUUID(), amountMinor: operation.amountMinor, status: '1',
  }]]), 'PARTIALLY_REFUNDED') });
  await dueRefund(payment.attemptId);
  await refundWorker.tick();
  expect(provider.refund).not.toHaveBeenCalled();
  expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId: payment.attemptId } })).toMatchObject({ issue: 'refund-report-conflict', completedAt: null });
});

it('books only the overdue order and keeps its held split and sibling intact', async () => {
  const payment = await fixture();
  const { id, attemptId, paymentId } = payment;
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const [overdue, sibling] = await t.prisma.commerceOrder.findMany({ where: { checkoutId: id }, orderBy: { id: 'asc' }, include: { lines: true } });
  const older = new Date(Date.now() - 2 * 60 * 60_000);
  await t.prisma.commerceOrderEvent.update({ where: { orderId_sequence: { orderId: overdue!.id, sequence: 1 } }, data: { createdAt: older } });
  const config = t.app.get(AppConfigService);
  const preparation = t.app.get(NonShipmentRefundPreparation);
  expect(await preparation.prepareNext(accountId)).toBeNull();

  const setting = vi.spyOn(config, 'commerceShipmentTimeoutHours', 'get').mockReturnValue(1);
  const readback = () => t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId }, include: { operations: true } });
  try {
    const reportCalls = provider.report.mock.calls.length;
    const refundCalls = provider.refund.mock.calls.length;
    expect(await preparation.prepareNext('unrelated-sandbox')).toBeNull();
    const expected = { orderId: overdue!.id, attemptId };
    const otherWorker = new NonShipmentRefundPreparation(t.prisma, config);
    expect(await Promise.all([preparation.prepareNext(accountId), otherWorker.prepareNext(accountId)])).toEqual(expect.arrayContaining([expected, null]));
    const plan = await readback();
    expect(plan).toMatchObject({ activeOrderId: overdue!.id, reason: 'non-shipment', processAfter: null, completedAt: null, operations: [
      { orderLineId: overdue!.lines[0]!.id, amountMinor: 1999n, state: 'PREPARED', providerRefundId: null },
    ] });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: overdue!.id } })).toMatchObject({ state: 'REFUND_PENDING', stateRevision: 2 });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling!.id } })).toMatchObject({ state: 'PAID_HELD', stateRevision: 1 });
    expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).toMatchObject({ state: 'HELD', providerPaymentId: paymentId });
    expect(await t.prisma.commerceStockReservation.count({ where: { attemptId, state: 'CONSUMED' } })).toBe(2);
    await t.http().post(`/api/v1/vendor/commerce/orders/${overdue!.id}/shipment`).set(bearer(sellerTokens.get(overdue!.vendorId!)!))
      .set('Idempotency-Key', randomUUID()).field('trackingNumber', 'FIX-12345').field('revision', '2')
      .attach('photos', Buffer.from('fixture'), 'fixture.jpg').expect(409);

    // An unscheduled booking stays inert even with the ready sandbox worker.
    await refundWorker.tick();
    expect(provider.report).toHaveBeenCalledTimes(reportCalls);
    expect(provider.refund).toHaveBeenCalledTimes(refundCalls);

    await t.prisma.commerceOrderEvent.update({ where: { orderId_sequence: { orderId: sibling!.id, sequence: 1 } }, data: { createdAt: older } });
    expect(await preparation.prepareNext(accountId)).toBeNull();
    await t.prisma.$transaction((tx) => transitionOrder(tx, overdue!.id, 2, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' }));
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: overdue!.id } })).toMatchObject({ state: 'DISPUTED', preDisputeState: 'REFUND_PENDING' });
    await t.prisma.$transaction((tx) => transitionOrder(tx, overdue!.id, 3, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-restore' }));
    const priorRefundId = String(++nextReference);
    await t.prisma.$transaction(async (tx) => {
      await tx.commerceRefundOperation.updateMany({ where: { attemptId }, data: { state: 'CONFIRMED', providerRefundId: priorRefundId } });
      await transitionOrder(tx, overdue!.id, 4, { state: 'REFUNDED', source: 'PROVIDER', reason: 'fixture-confirmed-refund' });
      await tx.commerceRefundPlan.update({ where: { attemptId }, data: { completedAt: new Date(), processAfter: null } });
    });
    expect(await preparation.prepareNext(accountId)).toEqual({ orderId: sibling!.id, attemptId });
    expect(await readback()).toMatchObject({ activeOrderId: sibling!.id, completedAt: null, processAfter: null, operations: expect.arrayContaining([
      { ...plan.operations[0], state: 'CONFIRMED', providerRefundId: priorRefundId },
      expect.objectContaining({ orderLineId: sibling!.lines[0]!.id, state: 'PREPARED', providerRefundId: null }),
    ]) });
  } finally { setting.mockRestore(); }
});

it('does not book overdue orders that shipped or lack a current verified hold and matching allocations', async () => {
  const { id, attemptId, paymentId } = await fixture();
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const [shipped, invalid] = await t.prisma.commerceOrder.findMany({ where: { checkoutId: id }, orderBy: { id: 'asc' }, include: { lines: true } });
  const older = new Date(Date.now() - 2 * 60 * 60_000);
  await t.prisma.commerceOrderEvent.updateMany({ where: { order: { checkoutId: id }, state: 'PAID_HELD' }, data: { createdAt: older } });
  await t.prisma.$transaction((tx) => transitionOrder(tx, shipped!.id, 1, { state: 'SHIPPED', source: 'VENDOR', reason: 'fixture-shipped' }));
  const split = await t.prisma.commercePaymentSplit.delete({ where: { orderLineId: invalid!.lines[0]!.id } });
  const setting = vi.spyOn(t.app.get(AppConfigService), 'commerceShipmentTimeoutHours', 'get').mockReturnValue(1);
  try {
    const prep = t.app.get(NonShipmentRefundPreparation);
    expect(await prep.prepareNext(accountId)).toBeNull();
    await t.prisma.$transaction(async (tx) => {
      await tx.commercePaymentSplit.create({ data: split });
      await transitionOrder(tx, invalid!.id, 1, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' });
      await transitionOrder(tx, invalid!.id, 2, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-restore' });
      await tx.commerceOrderEvent.update({ where: { orderId_sequence: { orderId: invalid!.id, sequence: 3 } }, data: { createdAt: older } });
    });
    expect(await prep.prepareNext(accountId)).toBeNull();
    expect(await t.prisma.commerceRefundPlan.findUnique({ where: { attemptId } })).toBeNull();
  } finally { setting.mockRestore(); }
});

async function expireShipmentDeadline(orderId: string) {
  await t.prisma.commerceOrderEvent.update({ where: { orderId_sequence: { orderId, sequence: 1 } },
    data: { createdAt: new Date(Date.now() - 2 * 60 * 60_000) } });
}

it('automatically books a late shipment and reconciles each sibling refund and stock restoration once', async () => {
  const payment = await fixture();
  const { id, attemptId, paymentId, variantId, productIds } = payment;
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const lines = await t.prisma.commerceOrderLine.findMany({ where: { order: { checkoutId: id } }, include: { paymentSplit: true } });
  const first = lines.find((line) => line.variantId === variantId)!;
  const sibling = lines.find((line) => line.productId === productIds[0])!;
  const firstTransaction = first.paymentSplit!.transactionId;
  const siblingTransaction = sibling.paymentSplit!.transactionId;
  await expireShipmentDeadline(first.orderId);

  const config = t.app.get(AppConfigService);
  const preparation = t.app.get(NonShipmentRefundPreparation);
  const setting = vi.spyOn(config, 'commerceShipmentTimeoutHours', 'get').mockReturnValue(1);
  try {
    provider.report.mockClear();
    provider.refund.mockClear();
    await new SandboxPaymentRefundWorker(t.prisma, config, { ...runtime, checkoutReady: false }, preparation).tick();
    expect(provider.report).not.toHaveBeenCalled();
    expect(await t.prisma.commerceRefundPlan.findUnique({ where: { attemptId } })).toBeNull();

    payment.report.payments[0]!.items.find((item) => item.transactionId === siblingTransaction)!.status = '2';
    provider.refund.mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
    const replica = new SandboxPaymentRefundWorker(t.prisma, config, runtime, new NonShipmentRefundPreparation(t.prisma, config));
    await Promise.all([refundWorker.tick(), replica.tick()]);
    expect(provider.refund).toHaveBeenCalledOnce();
    const [request] = provider.refund.mock.calls[0]!;
    expect(request).toMatchObject({ paymentId, transactionId: firstTransaction, amountMinor: 1999n });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: first.orderId } })).toMatchObject({ state: 'REFUND_PENDING' });
    expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).toMatchObject({ stock: 0, available: false });

    setting.mockReturnValue(0);
    await expireShipmentDeadline(sibling.orderId);
    await dueRefund(attemptId);
    await replica.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    const refunds = new Map<string, ReportedRefund>([[firstTransaction, {
      id: String(++nextReference), conversationId: request.conversationId, amountMinor: request.amountMinor, status: '1',
    }]]);
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await replica.tick();
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: first.orderId } })).toMatchObject({ state: 'REFUNDED' });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling.orderId } })).toMatchObject({ state: 'PAID_HELD' });
    expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).toMatchObject({ stock: 1, available: false });
    expect(await t.prisma.product.findUniqueOrThrow({ where: { id: sibling.productId } })).toMatchObject({ stock: 1 });
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();

    payment.report.payments[0]!.items.find((item) => item.transactionId === siblingTransaction)!.status = '1';
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    provider.refund.mockImplementationOnce(async ({ transactionId, amountMinor }) => ({ kind: 'ok', value: { transactionId, amountMinor } }));
    setting.mockReturnValue(1);
    await refundWorker.tick();
    await refundWorker.tick(); // The bounded scan can wrap at the end of the prior candidate page.
    expect(provider.refund).toHaveBeenCalledTimes(2);
    const [last] = provider.refund.mock.calls[1]!;
    expect(last).toMatchObject({ paymentId, transactionId: siblingTransaction, amountMinor: 1999n });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling.orderId } })).toMatchObject({ state: 'REFUND_PENDING' });

    refunds.set(siblingTransaction, { id: String(++nextReference), conversationId: last.conversationId, amountMinor: last.amountMinor, status: '1' });
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'TOTALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    await replica.tick();
    expect(provider.refund).toHaveBeenCalledTimes(2);
    expect(await t.prisma.commerceRefundOperation.count({ where: { attemptId, state: 'CONFIRMED' } })).toBe(2);
    expect(await t.prisma.commerceOrder.count({ where: { checkoutId: id, state: 'REFUNDED' } })).toBe(2);
    expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).toMatchObject({ state: 'HELD', providerPaymentId: paymentId });
    expect(await t.prisma.product.findUniqueOrThrow({ where: { id: sibling.productId } })).toMatchObject({ stock: 2 });
    expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).toMatchObject({ stock: 1, available: false });
  } finally { setting.mockRestore(); }
});

it('pauses on a dispute that wins before dispatch and finalizes verified money even when stock is unavailable', async () => {
  const payment = await fixture();
  const { id, attemptId, paymentId, productIds } = payment;
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const line = await t.prisma.commerceOrderLine.findFirstOrThrow({ where: { order: { checkoutId: id }, productId: productIds[0] } });
  await expireShipmentDeadline(line.orderId);
  const preparation = t.app.get(NonShipmentRefundPreparation);
  const setting = vi.spyOn(t.app.get(AppConfigService), 'commerceShipmentTimeoutHours', 'get').mockReturnValue(1);
  try {
    expect(await preparation.prepareNext(accountId, true)).toEqual({ orderId: line.orderId, attemptId });
    provider.refund.mockClear();
    provider.report.mockImplementationOnce(async () => {
      await t.prisma.$transaction((tx) => transitionOrder(tx, line.orderId, 2, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' }));
      return { kind: 'ok', value: payment.report };
    });
    await refundWorker.tick();
    expect(provider.refund).not.toHaveBeenCalled();
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({ issue: 'refund-order-disputed', checks: 0 });

    await t.prisma.$transaction((tx) => transitionOrder(tx, line.orderId, 3, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-restored' }));
    await dueRefund(attemptId);
    provider.refund.mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    const [request] = provider.refund.mock.calls[0]!;
    await t.prisma.$transaction(async (tx) => {
      await transitionOrder(tx, line.orderId, 4, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-in-flight-dispute' });
      await tx.product.update({ where: { id: line.productId }, data: { stock: null } });
    });
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, new Map([[request.transactionId, {
      id: String(++nextReference), conversationId: request.conversationId, amountMinor: request.amountMinor, status: '1',
    }]]), 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: line.orderId } })).toMatchObject({ state: 'REFUNDED', stateRevision: 6 });
    expect(await t.prisma.commerceOrderEvent.findUniqueOrThrow({ where: { orderId_sequence: { orderId: line.orderId, sequence: 6 } } }))
      .toMatchObject({ reason: 'shipment-deadline-refund-inventory-review' });
    expect(await t.prisma.product.findUniqueOrThrow({ where: { id: line.productId } })).toMatchObject({ stock: null });
  } finally { setting.mockRestore(); }
});

it('fences a scheduled item refund when a different checkout line has an unexpected reported amount', async () => {
  const payment = await fixture();
  const { id, attemptId, paymentId } = payment;
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const [first, sibling] = await t.prisma.commerceOrderLine.findMany({ where: { order: { checkoutId: id } }, include: { paymentSplit: true } });
  await expireShipmentDeadline(first!.orderId);
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'commerceShipmentTimeoutHours', 'get').mockReturnValue(1);
  try {
    payment.report.payments[0]!.items.find((item) => item.transactionId === sibling!.paymentSplit!.transactionId)!.chargedMinor = 2000n;
    provider.refund.mockClear();
    await refundWorker.tick();
    await refundWorker.tick();
    expect(provider.refund).not.toHaveBeenCalled();
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } }))
      .toMatchObject({ activeOrderId: first!.orderId, completedAt: null, processAfter: null, issue: 'refund-report-conflict' });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling!.orderId } })).toMatchObject({ state: 'PAID_HELD' });
  } finally { setting.mockRestore(); }
});

it('reconciles one in-flight item during a dispute and restores no stock if a multi-item order needs inventory review', async () => {
  const payment = await fixture('hosted', true);
  const { id, attemptId, paymentId, productIds } = payment;
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const line = await t.prisma.commerceOrderLine.findFirstOrThrow({ where: { order: { checkoutId: id }, productId: productIds[0] } });
  await expireShipmentDeadline(line.orderId);
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'commerceShipmentTimeoutHours', 'get').mockReturnValue(1);
  try {
    expect(await t.app.get(NonShipmentRefundPreparation).prepareNext(accountId, true)).toEqual({ orderId: line.orderId, attemptId });
    provider.refund.mockClear().mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    const [first] = provider.refund.mock.calls[0]!;
    const refunds = new Map<string, ReportedRefund>([[first.transactionId, {
      id: String(++nextReference), conversationId: first.conversationId, amountMinor: first.amountMinor, status: '1',
    }]]);
    await t.prisma.$transaction((tx) => transitionOrder(tx, line.orderId, 2, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' }));
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    expect(await t.prisma.commerceRefundOperation.count({ where: { attemptId, state: 'CONFIRMED' } })).toBe(1);
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: line.orderId } })).toMatchObject({ state: 'DISPUTED' });

    await t.prisma.$transaction((tx) => transitionOrder(tx, line.orderId, 3, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-restore' }));
    provider.refund.mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledTimes(2);
    const [second] = provider.refund.mock.calls[1]!;
    expect(second.transactionId).not.toBe(first.transactionId);
    refunds.set(second.transactionId, { id: String(++nextReference), conversationId: second.conversationId, amountMinor: second.amountMinor, status: '1' });
    await t.prisma.product.update({ where: { id: productIds[2] }, data: { stock: null } });
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(await t.prisma.commerceRefundOperation.count({ where: { attemptId, state: 'CONFIRMED' } })).toBe(2);
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: line.orderId } })).toMatchObject({ state: 'REFUNDED' });
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({ issue: 'refund-inventory-review' });
    expect(await t.prisma.product.findUniqueOrThrow({ where: { id: productIds[0] } })).toMatchObject({ stock: 1 });
    expect(await t.prisma.product.findUniqueOrThrow({ where: { id: productIds[2] } })).toMatchObject({ stock: null });
  } finally { setting.mockRestore(); }
});

async function shipForPayout(orderId: string, vendorId: string) {
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#42382c' } }).jpeg().toBuffer();
  await t.http().post(`/api/v1/vendor/commerce/orders/${orderId}/shipment`).set(bearer(sellerTokens.get(vendorId)!))
    .set('Idempotency-Key', randomUUID()).field('trackingNumber', 'FIX-12345').field('revision', '1')
    .attach('photos', jpeg, 'fixture.jpg').expect(201);
}

it('books durable payout operations only for the buyer-confirmed order, independently of a sibling refund', async () => {
  const payment = await fixture();
  const { id, attemptId, paymentId } = payment;
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const [target, sibling] = await t.prisma.commerceOrder.findMany({ where: { checkoutId: id }, orderBy: { id: 'asc' },
    include: { lines: { include: { paymentSplit: true } } } });
  const orderId = target!.id;
  const sellerId = target!.vendorId!;
  await shipForPayout(orderId, sellerId);
  const preparation = t.app.get(PayoutPreparationService);
  expect(await preparation.prepare(orderId, runtime)).toBeNull();

  await t.http().post(`${prefix}/orders/${orderId}/confirm-delivery`).set(payment.auth).send({ revision: 2 }).expect(200);
  await expireShipmentDeadline(sibling!.id);
  const setting = vi.spyOn(t.app.get(AppConfigService), 'commerceShipmentTimeoutHours', 'get').mockReturnValue(1);
  try {
    expect(await t.app.get(NonShipmentRefundPreparation).prepareNext(accountId)).toEqual({ orderId: sibling!.id, attemptId });
  } finally { setting.mockRestore(); }
  expect(await preparation.prepare(orderId, { accountId: 'other-sandbox', vault })).toBeNull();
  provider.report.mockClear();
  provider.approve.mockClear();
  provider.disapprove.mockClear();

  const expected = { orderId, attemptId, confirmedRevision: 4 };
  const replica = new PayoutPreparationService(t.prisma);
  expect(await Promise.all([preparation.prepare(orderId, runtime), replica.prepare(orderId, runtime)])).toEqual([expected, expected]);
  const receipt = await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId }, include: { operations: true } });
  expect(receipt).toMatchObject({ ...expected, accountId, operations: [{
    orderId, accountId, orderLineId: target!.lines[0]!.id, transactionId: target!.lines[0]!.paymentSplit!.transactionId, state: 'PREPARED',
  }] });
  const [operation] = receipt.operations;
  expect(operation!.approvalKey).not.toBe(operation!.revocationKey);
  expect(await preparation.prepare(orderId, runtime)).toEqual(expected);
  expect(await t.prisma.commercePayoutOperation.count({ where: { plan: { attemptId } } })).toBe(1);
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling!.id } })).toMatchObject({ state: 'REFUND_PENDING' });
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).toMatchObject({ state: 'HELD' });
  expect(provider.report).not.toHaveBeenCalled();
  expect(provider.approve).not.toHaveBeenCalled();
  expect(provider.disapprove).not.toHaveBeenCalled();

  await t.prisma.$transaction((tx) => transitionOrder(tx, orderId, 4, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' }));
  expect(await preparation.prepare(orderId, runtime)).toBeNull();
  await t.prisma.$transaction((tx) => transitionOrder(tx, orderId, 5, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-restored' }));
  expect(await preparation.prepare(orderId, runtime)).toBeNull();
  expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId }, include: { operations: true } })).toEqual(receipt);
});

it('authorizes timer-confirmed delivery only with the original verified seller and exact frozen commission', async () => {
  const { id, attemptId, paymentId } = await fixture();
  expect(await hold.accept(attemptId)).toEqual({ kind: 'held', paymentId });
  const target = await t.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId: id }, include: { lines: true } });
  const orderId = target.id;
  const vendorId = target.vendorId!;
  await shipForPayout(orderId, vendorId);
  const verifiedAt = new Date(Date.now() - 2 * 60 * 60_000);
  await t.prisma.$transaction(async (tx) => {
    await tx.commerceShipment.update({ where: { orderId }, data: { shippedAt: new Date(verifiedAt.getTime() - 60_000) } });
    await transitionOrder(tx, orderId, 2, { state: 'DELIVERED', source: 'PROVIDER', reason: VERIFIED_CARRIER_DELIVERY_REASON });
    await tx.commerceOrderEvent.update({ where: { orderId_sequence: { orderId, sequence: 3 } }, data: { createdAt: verifiedAt } });
  });
  const setting = vi.spyOn(t.app.get(AppConfigService), 'commerceAutoConfirmHours', 'get').mockReturnValue(1);
  try { await t.app.get(DeliveryAutoConfirmationWorker).tick(); }
  finally { setting.mockRestore(); }

  const preparation = t.app.get(PayoutPreparationService);
  const merchantId = { vendorId_accountId: { vendorId, accountId } };
  const original = await t.prisma.commerceSubmerchant.findUniqueOrThrow({ where: merchantId });
  await t.prisma.commerceSubmerchant.update({ where: merchantId,
    data: { providerKey: vault.seal(['submerchant', accountId, vendorId], 'fixture-replacement') } });
  try { expect(await preparation.prepare(orderId, runtime)).toBeNull(); }
  finally { await t.prisma.commerceSubmerchant.update({ where: merchantId, data: { providerKey: original.providerKey } }); }

  const where = { orderLineId: target.lines[0]!.id };
  const split = await t.prisma.commercePaymentSplit.findUniqueOrThrow({ where });
  expect(split.sellerDigest).toBe(vault.sellerDigest(accountId, vendorId, sellers.get(vendorId)!));
  await t.prisma.commercePaymentSplit.update({ where, data: { sellerDigest: null } });
  expect(await preparation.prepare(orderId, runtime)).toBeNull();
  await t.prisma.commercePaymentSplit.update({ where, data: { sellerDigest: split.sellerDigest, sellerMinor: split.sellerMinor - 1n } });
  expect(await preparation.prepare(orderId, runtime)).toBeNull();
  await t.prisma.commercePaymentSplit.update({ where, data: { sellerMinor: split.sellerMinor } });
  expect(await preparation.prepare(orderId, runtime)).toEqual({ orderId, attemptId, confirmedRevision: 4 });
});

it('does not accept a hold if the seller account is replaced during provider verification', async () => {
  const payment = await fixture();
  const vendorId = [...sellers.keys()][0]!;
  const where = { vendorId_accountId: { vendorId, accountId } };
  const original = await t.prisma.commerceSubmerchant.findUniqueOrThrow({ where });
  provider.report.mockImplementationOnce(async () => {
    await t.prisma.commerceSubmerchant.update({ where,
      data: { providerKey: vault.seal(['submerchant', accountId, vendorId], 'fixture-replacement') } });
    return { kind: 'ok', value: payment.report };
  });
  try {
    expect(await hold.accept(payment.attemptId)).toEqual({ kind: 'review', reason: 'checkout-ineligible' });
    await expectUnchanged(payment);
  } finally {
    await t.prisma.commerceSubmerchant.update({ where, data: { providerKey: original.providerKey } });
  }
});

async function payoutFixture(extraItem = false) {
  const payment = await fixture('hosted', extraItem);
  expect(await hold.accept(payment.attemptId)).toEqual({ kind: 'held', paymentId: payment.paymentId });
  const order = await t.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId: payment.id, vendorId: [...sellers.keys()][0]! },
    include: { lines: { include: { paymentSplit: true } } } });
  await shipForPayout(order.id, order.vendorId!);
  await t.http().post(`${prefix}/orders/${order.id}/confirm-delivery`).set(payment.auth).send({ revision: 2 }).expect(200);
  return { ...payment, order };
}

function duePayout(orderId: string) {
  return t.prisma.commercePayoutPlan.update({ where: { orderId }, data: { processAfter: new Date(0) } });
}

it('sends one approval, waits for reporting and revokes it after a historical dispute with an old seller key', async () => {
  const payment = await payoutFixture();
  const { id: orderId, vendorId, lines } = payment.order;
  const { transactionId } = lines[0]!.paymentSplit!;
  const item = payment.report.payments[0]!.items.find((entry) => entry.transactionId === transactionId)!;
  const prep = t.app.get(PayoutPreparationService);
  const config = t.app.get(AppConfigService);
  const worker = t.app.get(SandboxPayoutWorker);
  const setting = vi.spyOn(config, 'sandboxPayoutEnabled', 'get').mockReturnValue(false);
  const merchantWhere = { vendorId_accountId: { vendorId: vendorId!, accountId } };
  const merchant = await t.prisma.commerceSubmerchant.findUniqueOrThrow({ where: merchantWhere });
  try {
    provider.approve.mockClear();
    provider.disapprove.mockClear();
    provider.report.mockClear();
    await worker.tick();
    expect(await t.prisma.commercePayoutPlan.findUnique({ where: { orderId } })).toBeNull();
    expect(provider.report).not.toHaveBeenCalled();
    setting.mockReturnValue(true);
    await new SandboxPayoutWorker(t.prisma, config, prep, { ...runtime, checkoutReady: false }).tick();
    expect(await t.prisma.commercePayoutPlan.findUnique({ where: { orderId } })).toBeNull();

    provider.approve.mockImplementationOnce(async () => {
      expect(await t.prisma.commercePayoutOperation.findUniqueOrThrow({ where: { orderLineId: lines[0]!.id } })).toMatchObject({ state: 'APPROVAL_DISPATCHING' });
      return { kind: 'unresolved', reason: 'transport' };
    });
    const replica = new SandboxPayoutWorker(t.prisma, config, new PayoutPreparationService(t.prisma), runtime);
    await Promise.all([worker.tick(), replica.tick()]);
    expect(provider.approve).toHaveBeenCalledOnce();
    const stored = await t.prisma.commercePayoutOperation.findUniqueOrThrow({ where: { orderLineId: lines[0]!.id } });
    expect(provider.approve).toHaveBeenCalledWith({ transactionId, conversationId: stored.approvalKey });
    expect(stored.approvedAt).toBeNull();

    await duePayout(orderId);
    await replica.tick();
    expect(provider.approve).toHaveBeenCalledOnce();
    item.status = '2';
    await duePayout(orderId);
    await worker.tick();
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId } })).toMatchObject({ finishedAs: 'APPROVED', processAfter: null });
    expect(await t.prisma.commercePayoutOperation.findUniqueOrThrow({ where: { orderLineId: lines[0]!.id } }))
      .toMatchObject({ state: 'APPROVED', approvedAt: expect.any(Date), revokedAt: null });

    await t.prisma.$transaction(async (tx) => {
      await transitionOrder(tx, orderId, 4, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' });
      await transitionOrder(tx, orderId, 5, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-restored' });
    });
    await t.prisma.commerceSubmerchant.update({ where: merchantWhere,
      data: { providerKey: vault.seal(['submerchant', accountId, vendorId!], 'fixture-new-account') } });
    setting.mockReturnValue(false);
    provider.disapprove.mockImplementationOnce(async () => ({ kind: 'ok', value: { transactionId } }));
    await Promise.all([worker.tick(), replica.tick()]);
    expect(provider.disapprove).toHaveBeenCalledExactlyOnceWith({ transactionId, conversationId: stored.revocationKey });
    let operation = await t.prisma.commercePayoutOperation.findUniqueOrThrow({ where: { orderLineId: lines[0]!.id } });
    expect(operation).toMatchObject({ state: 'REVOCATION_DISPATCHING', revokedAt: null });
    await duePayout(orderId);
    await replica.tick();
    expect(provider.disapprove).toHaveBeenCalledOnce();

    item.status = '1';
    await duePayout(orderId);
    await worker.tick();
    await replica.tick();
    operation = await t.prisma.commercePayoutOperation.findUniqueOrThrow({ where: { orderLineId: lines[0]!.id } });
    expect(operation).toMatchObject({ state: 'REVOKED', approvedAt: expect.any(Date), revokedAt: expect.any(Date) });
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId } })).toMatchObject({ finishedAs: 'REVOKED', disputeRevision: 5, processAfter: null });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ state: 'CONFIRMED', stateRevision: 6 });
    expect(await t.prisma.commercePayoutOperation.count({ where: { plan: { attemptId: payment.attemptId } } })).toBe(1);
    expect(provider.approve).toHaveBeenCalledOnce();
    expect(provider.disapprove).toHaveBeenCalledOnce();
  } finally {
    setting.mockRestore();
    await t.prisma.commerceSubmerchant.update({ where: merchantWhere, data: { providerKey: merchant.providerKey } });
  }
});

it('blocks the first payout mutation when a buyer dispute wins during the Reporting request', async () => {
  const { order, report, auth } = await payoutFixture();
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxPayoutEnabled', 'get').mockReturnValue(true);
  try {
    await t.app.get(PayoutPreparationService).prepare(order.id, runtime, true);
    provider.approve.mockClear();
    provider.disapprove.mockClear();
    provider.report.mockImplementationOnce(async () => {
      await t.http().post(`${prefix}/orders/${order.id}/claims`).set(auth).set('Idempotency-Key', randomUUID())
        .send({ revision: 4, kind: 'DAMAGE' }).expect(201);
      return { kind: 'ok', value: report };
    });
    await t.app.get(SandboxPayoutWorker).tick();
    expect(provider.approve).not.toHaveBeenCalled();
    expect(provider.disapprove).not.toHaveBeenCalled();
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ finishedAs: 'STOPPED', disputeRevision: 5 });
  } finally { setting.mockRestore(); }
});

it('reconciles and disapproves the submitted split without authorizing the next split once a dispute opens', async () => {
  const { order, report, auth, productIds } = await payoutFixture(true);
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxPayoutEnabled', 'get').mockReturnValue(true);
  const worker = t.app.get(SandboxPayoutWorker);
  try {
    await t.app.get(PayoutPreparationService).prepare(order.id, runtime, true);
    provider.approve.mockClear().mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
    provider.disapprove.mockClear();
    await worker.tick();
    expect(provider.approve).toHaveBeenCalledOnce();
    const [request] = provider.approve.mock.calls[0]!;
    const claims = `${prefix}/orders/${order.id}/claims`;
    const vendorClaims = `/api/v1/vendor/commerce/orders/${order.id}/claims`;
    const vendorAuth = bearer(sellerTokens.get(order.vendorId!)!);
    const { body: { id: claimId } } = await t.http().post(claims).set(auth).set('Idempotency-Key', randomUUID())
      .send({ revision: 4, kind: 'DAMAGE' }).expect(201);
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#42382c' } }).jpeg().toBuffer();
    await t.http().post(`${claims}/${claimId}/evidence`).set(auth).set('Idempotency-Key', randomUUID()).attach('photos', jpeg, 'fixture.jpg').expect(201);
    await t.http().post(`${vendorClaims}/${claimId}/evidence`).set(vendorAuth).set('Idempotency-Key', randomUUID()).attach('photos', jpeg, 'fixture.jpg').expect(201);
    const operation = { orderId: order.id, transactionId: request.transactionId };
    const inFlight = await t.prisma.commercePayoutOperation.findFirstOrThrow({ where: operation });
    expect(inFlight.state).toBe('APPROVAL_DISPATCHING');
    const product = { id: productIds[0] };
    const { stock } = await t.prisma.product.findUniqueOrThrow({ where: product });
    const reportCalls = provider.report.mock.calls.length;
    await t.http().post(`${vendorClaims}/${claimId}/inspection`).set(vendorAuth).set('Idempotency-Key', randomUUID())
      .send({ received: true, outcome: 'DAMAGED' }).expect(201);
    await t.http().get(`${vendorClaims}/${claimId}/proposal`).set(vendorAuth).expect(200, { proposal: null, canPropose: false, limitMinor: null, ...noBuyerDecision });
    await t.http().post(`${vendorClaims}/${claimId}/proposal`).set(vendorAuth).set('Idempotency-Key', randomUUID())
      .send({ kind: 'FULL', limitMinor: order.subtotalMinor.toString() }).expect(409);
    expect(await t.prisma.commercePayoutOperation.findFirstOrThrow({ where: operation })).toEqual(inFlight);
    expect(await t.prisma.product.findUniqueOrThrow({ where: product })).toMatchObject({ stock });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });
    expect(provider.report).toHaveBeenCalledTimes(reportCalls);
    await duePayout(order.id);
    await worker.tick();
    expect(provider.approve).toHaveBeenCalledOnce();
    expect(provider.disapprove).not.toHaveBeenCalled();
    const item = report.payments[0]!.items.find(({ transactionId }) => transactionId === request.transactionId)!;
    item.status = '2';
    provider.disapprove.mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
    await duePayout(order.id);
    await worker.tick();
    expect(provider.disapprove).toHaveBeenCalledOnce();
    expect(provider.approve).toHaveBeenCalledOnce();
    item.status = '1';
    await duePayout(order.id);
    await worker.tick();
    expect(await t.prisma.commercePayoutOperation.findMany({ where: { orderId: order.id } })).toEqual(expect.arrayContaining([
      expect.objectContaining({ state: 'REVOKED', transactionId: request.transactionId }),
      expect.objectContaining({ state: 'PREPARED', approvedAt: null }),
    ]));
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ finishedAs: 'REVOKED' });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED' });
  } finally { setting.mockRestore(); }
});

it('reclaims an expired payout lease and ignores the earlier worker’s delayed result', async () => {
  const { order } = await payoutFixture();
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxPayoutEnabled', 'get').mockReturnValue(true);
  const preparation = t.app.get(PayoutPreparationService);
  const opened = gate();
  const released = gate();
  let first: Promise<void> | undefined;
  try {
    await preparation.prepare(order.id, runtime, true);
    provider.report.mockImplementationOnce(async () => {
      opened.open();
      await released.promise;
      return { kind: 'unresolved', reason: 'transport' };
    });
    provider.approve.mockClear().mockImplementationOnce(async ({ transactionId }) => ({ kind: 'ok', value: { transactionId } }));
    first = t.app.get(SandboxPayoutWorker).tick();
    await opened.promise;
    await t.prisma.commercePayoutPlan.update({ where: { orderId: order.id }, data: { leaseUntil: new Date(0) } });
    await new SandboxPayoutWorker(t.prisma, config, preparation, runtime).tick();
    released.open();
    await first;
    expect(provider.approve).toHaveBeenCalledOnce();
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId: order.id } }))
      .toMatchObject({ issue: 'action-acknowledged', finishedAs: null, leaseId: null });
    expect(await t.prisma.commercePayoutOperation.findFirstOrThrow({ where: { orderId: order.id } }))
      .toMatchObject({ state: 'APPROVAL_DISPATCHING', approvedAt: null });
  } finally {
    released.open();
    await first;
    setting.mockRestore();
  }
});

const noBuyerDecision = { response: null, canAccept: false, canDecline: false };

async function refundProposalFixture(extraItem = false, kind: 'DAMAGE' | 'WITHDRAWAL' = 'DAMAGE') {
  const payment = await payoutFixture(extraItem);
  const { order, auth } = payment;
  const vendor = bearer(sellerTokens.get(order.vendorId!)!);
  const buyerClaims = `${prefix}/orders/${order.id}/claims`;
  const { body: { id: claimId } } = await t.http().post(buyerClaims).set(auth).set('Idempotency-Key', randomUUID())
    .send({ revision: 4, kind }).expect(201);
  const claimPath = `${buyerClaims}/${claimId}`;
  const sellerPath = claimPath.replace('/api/v1/', '/api/v1/vendor/');
  const read = () => t.http().get(`${sellerPath}/proposal`).set(vendor);
  await read().expect(200, { proposal: null, canPropose: false, limitMinor: null, ...noBuyerDecision });
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#42382c' } }).jpeg().toBuffer();
  for (const [path, headers] of [[claimPath, auth], [sellerPath, vendor]] as const) {
    await t.http().post(`${path}/evidence`).set(headers).set('Idempotency-Key', randomUUID()).attach('photos', jpeg, 'fixture.jpg').expect(201);
  }
  await t.http().post(`${sellerPath}/inspection`).set(vendor).set('Idempotency-Key', randomUUID())
    .send({ received: true, outcome: 'DAMAGED' }).expect(201);
  return { ...payment, claimId, claimPath, sellerPath, read,
    offer: (key = randomUUID(), headers = vendor) => t.http().post(`${sellerPath}/proposal`).set(headers).set('Idempotency-Key', key),
  };
}

it('records an exact partial offer against one vendor order and replays it after closure', async () => {
  const { id, order, auth, claimId, claimPath, sellerPath, read, offer, productIds } = await refundProposalFixture();
  const sibling = await t.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId: id, id: { not: order.id } } });
  const otherSeller = bearer(sellerTokens.get(sibling.vendorId!)!);
  const limitMinor = order.subtotalMinor.toString();
  const input = { kind: 'PARTIAL', limitMinor, amountMinor: '1234' };
  const key = randomUUID();
  await t.http().get(`${sellerPath}/proposal`).set(otherSeller).expect(404);
  await offer(key, otherSeller).send(input).expect(404);
  await offer(key, auth).send(input).expect(403);
  await t.http().get(`${claimPath.replace(order.id, sibling.id)}/proposal`).set(auth).expect(404);
  await read().expect(200, { proposal: null, canPropose: true, limitMinor, ...noBuyerDecision });
  for (const amountMinor of [1, '0', '0001', '123e1', '1234.0', '1234\n', '9223372036854775808']) {
    await offer(key).send({ ...input, amountMinor }).expect(400);
  }
  await offer(key).send({ kind: 'FULL', limitMinor, amountMinor: limitMinor }).expect(400);
  await offer(key).send({ ...input, amountMinor: limitMinor }).expect(409);
  await offer(key).send({ ...input, limitMinor: '2000' }).expect(409);

  const products = { id: { in: productIds } };
  const before = await t.prisma.product.findMany({ where: products, select: { id: true, stock: true }, orderBy: { id: 'asc' } });
  const reportsBefore = provider.report.mock.calls.length;
  const write = () => offer(key).send(input).expect('Cache-Control', 'private, no-store').expect(201);
  const [initial, replay] = await Promise.all([write(), write()]);
  expect(initial.body).toEqual({ ...input, claimId, createdAt: expect.any(String), currency: 'TRY' });
  expect(replay.body).toEqual(initial.body);
  await offer(key).send({ ...input, amountMinor: '1235' }).expect(409);
  await offer().send(input).expect(409);
  await t.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${order.id} FOR UPDATE`;
    await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
  });
  await write();
  const readback = { proposal: initial.body, canPropose: false, limitMinor: null, ...noBuyerDecision };
  await t.http().get(`${claimPath}/proposal`).set(auth).expect('Cache-Control', 'private, no-store').expect(200, readback);
  await t.prisma.vendorProfile.update({ where: { id: order.vendorId! }, data: { status: 'SUSPENDED' } });
  try {
    await read().expect(200, readback);
    await offer(key).send(input).expect(403);
  } finally {
    await t.prisma.vendorProfile.update({ where: { id: order.vendorId! }, data: { status: 'APPROVED' } });
  }
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling.id } })).toMatchObject({ state: sibling.state, stateRevision: sibling.stateRevision });
  expect(await t.prisma.commerceRefundOperation.count({ where: { orderLineId: { in: order.lines.map(({ id: lineId }) => lineId) } } })).toBe(0);
  expect(await t.prisma.commercePayoutOperation.count({ where: { orderId: order.id } })).toBe(0);
  expect(await t.prisma.product.findMany({ where: products, select: { id: true, stock: true }, orderBy: { id: 'asc' } })).toEqual(before);
  expect(provider.report).toHaveBeenCalledTimes(reportsBefore);
});

it('fences a full offer on verified transaction ownership and derives its exact amount on the server', async () => {
  const { order, read, offer } = await refundProposalFixture();
  const split = order.lines[0]!.paymentSplit!;
  const original = { accountId: split.accountId, transactionId: split.transactionId, attemptId: split.attemptId };
  const input = { kind: 'FULL', limitMinor: order.subtotalMinor.toString() };
  await t.prisma.commerceProviderTransaction.delete({ where: { accountId_transactionId: { accountId: split.accountId, transactionId: split.transactionId } } });
  try {
    await read().expect(200, { proposal: null, canPropose: false, limitMinor: null, ...noBuyerDecision });
    await offer().send(input).expect(409);
  } finally {
    await t.prisma.commerceProviderTransaction.create({ data: original });
  }
  await t.prisma.commerceRefundPlan.create({ data: {
    attemptId: split.attemptId, accountId: split.accountId, reason: 'non-shipment', activeOrderId: order.id, processAfter: null,
    operations: { create: { orderLineId: split.orderLineId, transactionId: split.transactionId, conversationId: randomUUID(), amountMinor: split.grossMinor, originReason: 'non-shipment' } },
  } });
  try {
    await read().expect(200, { proposal: null, canPropose: false, limitMinor: null, ...noBuyerDecision });
    await offer().send(input).expect(409);
  } finally {
    await t.prisma.commerceRefundOperation.deleteMany({ where: { attemptId: split.attemptId } });
    await t.prisma.commerceRefundPlan.delete({ where: { attemptId: split.attemptId } });
  }
  await offer().send(input).expect(201).expect(({ body }) => expect(body).toMatchObject({ ...input, currency: 'TRY', amountMinor: input.limitMinor }));
});

it('serializes an offer and claim closure on the same order', async () => {
  const { claimId, order, offer, read } = await refundProposalFixture();
  const input = { kind: 'FULL', limitMinor: order.subtotalMinor.toString() };
  const [result] = await Promise.all([
    offer().send(input),
    t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${order.id} FOR UPDATE`;
      await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
    }),
  ]);
  expect([201, 409]).toContain(result.status);
  await offer().send(input).expect(409);
  await read().expect(200, { proposal: result.status === 201 ? result.body : null, canPropose: false, limitMinor: null, ...noBuyerDecision });
});

async function decisionFixture(partialMinor?: string, extraItem = false) {
  const setup = await refundProposalFixture(extraItem);
  const { order, auth, claimPath, offer } = setup;
  const limitMinor = order.subtotalMinor.toString();
  const input = partialMinor ? { kind: 'PARTIAL', limitMinor, amountMinor: partialMinor } : { kind: 'FULL', limitMinor };
  const { body: proposal } = await offer().send(input).expect(201);
  const terms = { kind: input.kind, amountMinor: partialMinor ?? limitMinor };
  const path = `${claimPath}/proposal`;
  const record = (key = randomUUID(), headers = auth) => t.http().post(`${path}/response`).set(headers).set('Idempotency-Key', key);
  const get = (headers = auth) => t.http().get(path).set(headers);
  return { ...setup, terms, proposal, path, record, get };
}

it('lets the exact buyer confirm terms and keeps the decision readable and replayable after a later refund', async () => {
  const { id, order, auth, claimId, terms, proposal, path, record, get, read, productIds } = await decisionFixture();
  const other = await registerUser(t);
  emails.push(other.email);
  const seller = bearer(sellerTokens.get(order.vendorId!)!);
  const sibling = await t.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId: id, id: { not: order.id } } });
  const key = randomUUID();
  const input = { ...terms, decision: 'ACCEPTED' };
  await record(key, seller).send(input).expect(403);
  await record(key, bearer(other.accessToken)).send(input).expect(404);
  await t.http().post(`${path.replace(order.id, sibling.id)}/response`).set(auth).set('Idempotency-Key', key).send(input).expect(404);
  await record(key).send({ ...input, amountMinor: Number(terms.amountMinor) }).expect(400);
  await record(key).send({ ...input, amountMinor: `${terms.amountMinor}\n` }).expect(400);
  await record(key).send({ ...input, amountMinor: '1' }).expect(409);
  await record(key).send({ ...input, kind: 'PARTIAL' }).expect(409);
  await get().expect(200, { proposal, canPropose: false, limitMinor: null, response: null, canAccept: true, canDecline: true });
  await read().expect(200, { proposal, canPropose: false, limitMinor: null, ...noBuyerDecision });

  const products = { id: { in: productIds } };
  const before = await t.prisma.product.findMany({ where: products, select: { id: true, stock: true }, orderBy: { id: 'asc' } });
  const reports = provider.report.mock.calls.length;
  const write = () => record(key).send(input).expect('Cache-Control', 'private, no-store').expect(201);
  const [first, replay] = await Promise.all([write(), write()]);
  expect(first.body).toEqual({ claimId, decision: 'ACCEPTED', recordedAt: expect.any(String) });
  expect(replay.body).toEqual(first.body);
  await record(key).send({ ...input, decision: 'DECLINED' }).expect(409);
  await record(key).send({ ...input, amountMinor: '1' }).expect(409);
  await record().send(input).expect(409);
  expect(await t.prisma.commerceOrderClaim.findUniqueOrThrow({ where: { id: claimId } })).toMatchObject({ closedAt: null });
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });
  expect(await t.prisma.product.findMany({ where: products, select: { id: true, stock: true }, orderBy: { id: 'asc' } })).toEqual(before);
  expect(await t.prisma.commerceRefundOperation.count({ where: { orderLineId: { in: order.lines.map(({ id: lineId }) => lineId) } } })).toBe(0);
  expect(await t.prisma.commercePayoutOperation.count({ where: { orderId: order.id } })).toBe(0);
  expect(provider.report).toHaveBeenCalledTimes(reports);

  const saved = { proposal, canPropose: false, limitMinor: null, ...noBuyerDecision, response: first.body };
  await t.prisma.$transaction((tx) => transitionOrder(tx, order.id, 5, { state: 'REFUNDED', source: 'PROVIDER', reason: 'fixture-refund' }));
  await write();
  await t.prisma.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
  await write();
  await get().expect('Cache-Control', 'private, no-store').expect(200, saved);
  await t.prisma.vendorProfile.update({ where: { id: order.vendorId! }, data: { status: 'SUSPENDED' } });
  try { await read().expect(200, saved); }
  finally { await t.prisma.vendorProfile.update({ where: { id: order.vendorId! }, data: { status: 'APPROVED' } }); }
});

it('lets an active case decline an offer whose money is no longer eligible for acceptance', async () => {
  const { order, proposal, terms, get, read, record, claimId } = await decisionFixture();
  const split = order.lines[0]!.paymentSplit!;
  const pending = { proposal, canPropose: false, limitMinor: null, ...noBuyerDecision, canDecline: true };
  await t.prisma.commercePayoutPlan.create({ data: {
    orderId: order.id, attemptId: split.attemptId, accountId: split.accountId, confirmedRevision: 4,
    operations: { create: { orderLineId: split.orderLineId, transactionId: split.transactionId,
      approvalKey: randomUUID(), revocationKey: randomUUID(), state: 'APPROVAL_DISPATCHING' } },
  } });
  await get().expect(200, pending);
  await record().send({ ...terms, decision: 'ACCEPTED' }).expect(409);
  await t.prisma.commercePayoutOperation.delete({ where: { orderLineId: split.orderLineId } });
  await t.prisma.commercePayoutPlan.delete({ where: { orderId: order.id } });
  await t.prisma.commerceRefundPlan.create({ data: {
    attemptId: split.attemptId, accountId: split.accountId, reason: 'non-shipment', activeOrderId: order.id, processAfter: null,
    operations: { create: { orderLineId: split.orderLineId, transactionId: split.transactionId, conversationId: randomUUID(), amountMinor: split.grossMinor, originReason: 'non-shipment' } },
  } });
  await get().expect(200, pending);
  await record().send({ ...terms, decision: 'ACCEPTED' }).expect(409);
  const { body: response } = await record().send({ ...terms, decision: 'DECLINED' }).expect(201);
  expect(response).toMatchObject({ claimId, decision: 'DECLINED' });
  await get().expect(200, { ...pending, response, canDecline: false });
  await read().expect(200, { ...pending, response, canDecline: false });
  expect(await t.prisma.commerceOrderClaim.findUniqueOrThrow({ where: { id: claimId } })).toMatchObject({ closedAt: null });
  expect(await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { orderLineId: split.orderLineId } })).toMatchObject({ state: 'PREPARED' });
});

it('serializes opposing decisions and preserves the one recorded outcome', async () => {
  const { terms, record, get, proposal } = await decisionFixture();
  const [accept, decline] = await Promise.all([
    record().send({ ...terms, decision: 'ACCEPTED' }), record().send({ ...terms, decision: 'DECLINED' }),
  ]);
  const responses = [accept, decline];
  expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
  const saved = responses.find(({ status }) => status === 201)!.body;
  await get().expect(200, { proposal, canPropose: false, limitMinor: null, ...noBuyerDecision, response: saved });
});

it('serializes the buyer decision with claim closure', async () => {
  const { order, claimId, terms, record, get, proposal } = await decisionFixture();
  const [response] = await Promise.all([
    record().send({ ...terms, decision: 'ACCEPTED' }),
    t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${order.id} FOR UPDATE`;
      await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
    }),
  ]);
  expect([201, 409]).toContain(response.status);
  const saved = response.status === 201 ? response.body : null;
  await record().send({ ...terms, decision: 'ACCEPTED' }).expect(409);
  await get().expect(200, { proposal, canPropose: false, limitMinor: null, ...noBuyerDecision, response: saved });
});

it('prepares a concurrent one-kuruş accepted settlement without blocking sibling payout or revocation', async () => {
  const payment = await decisionFixture('1', true);
  const { claimId, order, id, attemptId, report, auth, record, terms } = payment;
  const preparation = t.app.get(ClaimSettlementPreparation);
  await expect(preparation.prepare(claimId, accountId)).resolves.toBeNull();
  await record().send({ ...terms, decision: 'ACCEPTED' }).expect(201);
  const payoutService = t.app.get(PayoutPreparationService);
  const split = order.lines[0]!.paymentSplit!;
  await t.prisma.commercePayoutPlan.create({ data: {
    orderId: order.id, attemptId, accountId, confirmedRevision: 4,
    operations: { create: { orderLineId: split.orderLineId, transactionId: split.transactionId,
      approvalKey: randomUUID(), revocationKey: randomUUID(), state: 'APPROVAL_DISPATCHING' } },
  } });
  await expect(preparation.prepare(claimId, accountId)).resolves.toBeNull();
  await t.prisma.commercePayoutOperation.delete({ where: { orderLineId: split.orderLineId } });
  await t.prisma.commercePayoutPlan.delete({ where: { orderId: order.id } });
  const splitId = { accountId_transactionId: { accountId, transactionId: split.transactionId } };
  await t.prisma.commerceProviderTransaction.delete({ where: splitId });
  try { await expect(preparation.prepare(claimId, accountId)).resolves.toBeNull(); }
  finally { await t.prisma.commerceProviderTransaction.create({ data: { accountId, attemptId, transactionId: split.transactionId } }); }
  await expect(preparation.prepare(claimId, 'wrong-account')).resolves.toBeNull();
  const [first, second] = await Promise.all([preparation.prepare(claimId, accountId), preparation.prepare(claimId, accountId)]);
  expect(first).toMatchObject({ claimId, orderId: order.id, attemptId, accountId, kind: 'PARTIAL', amountMinor: 1n, limitMinor: order.subtotalMinor });
  expect(second).toEqual(first);
  const staged = await t.prisma.commerceRefundOperation.findMany({ where: { attemptId } });
  expect(staged).toMatchObject([{
    amountMinor: 1n, orderLineId: order.lines.map(({ id: lineId }) => lineId).sort()[0], state: 'PREPARED', providerRefundId: null,
    originReason: 'claim-settlement', claimSettlementId: claimId,
  }]);
  const stagedLine = staged[0]!;
  expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({
    reason: 'claim-settlement', activeOrderId: order.id, activeClaimId: claimId, processAfter: null, leaseId: null,
  });
  provider.refund.mockClear();
  provider.report.mockClear();
  await refundWorker.tick();
  expect(provider.refund).not.toHaveBeenCalled();
  expect(provider.report).not.toHaveBeenCalled();
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });

  const sibling = await t.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId: id, id: { not: order.id } },
    include: { lines: { include: { paymentSplit: true } } },
  });
  await shipForPayout(sibling.id, sibling.vendorId!);
  await t.http().post(`${prefix}/orders/${sibling.id}/confirm-delivery`).set(auth).send({ revision: 2 }).expect(200);
  const siblingTransaction = sibling.lines[0]!.paymentSplit!.transactionId;
  const reportedSibling = report.payments[0]!.items.find(({ transactionId }) => transactionId === siblingTransaction)!;
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxPayoutEnabled', 'get').mockReturnValue(true);
  const worker = new SandboxPayoutWorker(t.prisma, config, payoutService, runtime);
  try {
    await payoutService.prepare(sibling.id, runtime, true);
    provider.approve.mockClear().mockResolvedValueOnce({ kind: 'ok', value: { transactionId: siblingTransaction } });
    provider.disapprove.mockClear().mockResolvedValueOnce({ kind: 'ok', value: { transactionId: siblingTransaction } });
    await worker.tick();
    expect(provider.approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ transactionId: siblingTransaction }));
    reportedSibling.status = '2';
    await duePayout(sibling.id);
    await worker.tick();
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId: sibling.id } })).toMatchObject({ finishedAs: 'APPROVED' });
    await t.prisma.$transaction((tx) => transitionOrder(tx, sibling.id, 4, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' }));
    await worker.tick();
    expect(provider.disapprove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ transactionId: siblingTransaction }));
    reportedSibling.status = '1';
    await duePayout(sibling.id);
    await worker.tick();
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId: sibling.id } })).toMatchObject({ finishedAs: 'REVOKED' });
    expect(provider.refund).not.toHaveBeenCalled();

    // A report of a refund against the staged line is unexpected even if its amount and key match the local plan.
    const reportedClaim = report.payments[0]!.items.find(({ transactionId }) => transactionId === stagedLine.transactionId)!;
    reportedClaim.refunds.push({ id: String(++nextReference), conversationId: stagedLine.conversationId, amountMinor: 1n, status: '1' });
    report.payments[0]!.refundStatus = 'PARTIALLY_REFUNDED';
    await t.prisma.commercePayoutPlan.update({ where: { orderId: sibling.id }, data: { finishedAs: null, processAfter: new Date(0) } });
    await worker.tick();
    expect(await t.prisma.commercePayoutPlan.findUniqueOrThrow({ where: { orderId: sibling.id } })).toMatchObject({ finishedAs: 'REVIEW', issue: 'report-conflict' });
    expect(provider.approve).toHaveBeenCalledOnce();
    expect(provider.disapprove).toHaveBeenCalledOnce();
  } finally { setting.mockRestore(); }
});

it('waits for a sibling refund and preserves its confirmed operations when preparing a full accepted settlement', async () => {
  const payment = await decisionFixture();
  const { claimId, id, order, attemptId, record, terms } = payment;
  await record().send({ ...terms, decision: 'ACCEPTED' }).expect(201);
  const prep = t.app.get(ClaimSettlementPreparation);
  const sibling = await t.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId: id, id: { not: order.id } },
    include: { lines: { include: { paymentSplit: true } } },
  });
  const split = sibling.lines[0]!.paymentSplit!;
  const siblingOperation = { orderLineId: split.orderLineId, transactionId: split.transactionId,
    amountMinor: split.grossMinor, originReason: 'non-shipment', conversationId: randomUUID() };
  await t.prisma.commerceRefundPlan.create({ data: { attemptId, accountId, reason: 'non-shipment', activeOrderId: sibling.id,
    processAfter: null, operations: { create: siblingOperation },
  } });
  await expect(prep.prepare(claimId, accountId)).resolves.toBeNull();
  const providerRefundId = String(++nextReference);
  await t.prisma.$transaction(async (tx) => {
    await transitionOrder(tx, sibling.id, 1, { state: 'REFUNDED', source: 'PROVIDER', reason: 'fixture-verified-sibling-refund' });
    await tx.commerceRefundOperation.update({ where: { attemptId_orderLineId: { attemptId, orderLineId: split.orderLineId } },
      data: { state: 'CONFIRMED', providerRefundId } });
    await tx.commerceRefundPlan.update({ where: { attemptId }, data: { completedAt: new Date(), checks: 3 } });
  });
  const unrelatedCheckout = await t.prisma.commerceCheckout.create({ data: {
    buyerId: payment.buyerId, requestKey: randomUUID(), fingerprint: 'fixture', cartRevision: 0,
    orders: { create: { currency: 'TRY', subtotalMinor: 1n } },
  }, include: { orders: true } });
  checkoutIds.push(unrelatedCheckout.id);
  const unrelated = unrelatedCheckout.orders[0]!;
  await t.prisma.commerceRefundPlan.update({ where: { attemptId }, data: { activeOrderId: unrelated.id } });
  await expect(prep.prepare(claimId, accountId)).resolves.toBeNull();
  await t.prisma.commerceRefundPlan.update({ where: { attemptId }, data: { activeOrderId: sibling.id } });
  await expect(prep.prepare(claimId, accountId)).resolves.toMatchObject({ claimId, kind: 'FULL', amountMinor: order.subtotalMinor });
  expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({
    reason: 'claim-settlement', activeOrderId: order.id, activeClaimId: claimId, completedAt: null, processAfter: null, checks: 0,
  });
  expect(await t.prisma.commerceRefundOperation.findMany({ where: { attemptId } })).toEqual(expect.arrayContaining([
    expect.objectContaining({ ...siblingOperation, state: 'CONFIRMED', providerRefundId, claimSettlementId: null }),
    expect.objectContaining({ orderLineId: order.lines[0]!.id, state: 'PREPARED', providerRefundId: null, claimSettlementId: claimId }),
  ]));
});

async function claimDispatchFixture(amount?: string, multipleLines = false) {
  const payment = await decisionFixture(amount, multipleLines);
  const { claimId, record, terms, report } = payment;
  await record().send({ ...terms, decision: 'ACCEPTED' }).expect(201);
  expect(await t.app.get(ClaimSettlementPreparation).prepare(claimId, accountId)).toMatchObject({ claimId });
  report.payments[0]!.cancellationsObserved = true;
  for (const item of report.payments[0]!.items) item.refundsObserved = true;
  return payment;
}

function claimReportedRefund(item: { transactionId: string; conversationId: string; amountMinor: bigint }, id = String(++nextReference)) {
  return { id, conversationId: item.conversationId, amountMinor: item.amountMinor, status: '1', currency: 'TRY', afterSettlement: false } as const;
}

it('completes Appendix C withdrawal from private shipment evidence to the verified refund receipt', async () => {
  const payment = await refundProposalFixture(false, 'WITHDRAWAL');
  const { order, auth, id, attemptId, claimId, claimPath, sellerPath, offer, report } = payment;
  const buyerOrder = `${prefix}/orders/${order.id}`;
  const sellerAuth = bearer(sellerTokens.get(order.vendorId!)!);
  const siblingWhere = { checkoutId: id, id: { not: order.id } };
  const stockWhere = { id: { in: payment.productIds } };
  const siblings = await t.prisma.commerceOrder.findMany({ where: siblingWhere });
  const readVariant = () => t.prisma.productVariant.findUniqueOrThrow({
    where: { id: payment.variantId }, select: { stock: true, available: true },
  });
  const readReservations = () => t.prisma.commerceStockReservation.findMany({
    where: { attemptId }, orderBy: { orderLineId: 'asc' }, select: { orderLineId: true, state: true, quantity: true },
  });
  const stocks = await t.prisma.product.findMany({ where: stockWhere, orderBy: { id: 'asc' }, select: { id: true, stock: true } });
  const variant = await readVariant();
  const reservations = await readReservations();
  const shipment = (await t.http().get(`${buyerOrder}/shipment`).set(auth).expect(200)).body;
  expect(shipment).toMatchObject({ orderId: order.id, trackingNumber: 'FIX-12345', photos: [{ id: expect.any(String) }] });
  await t.http().get(`${buyerOrder}/shipment/photos/${shipment.photos[0].id}`).set(auth).expect(200).expect('Content-Type', /image\/jpeg/);
  const parties = (await t.http().get(`${claimPath}/evidence`).set(auth).expect(200)).body.batches;
  expect(parties.map(({ side }: { side: string }) => side).sort()).toEqual(['BUYER', 'VENDOR']);
  for (const batch of parties) {
    await t.http().get(`${claimPath}/evidence/photos/${batch.photos[0].id}`).set(auth).expect(200).expect('Content-Type', /image\/jpeg/);
  }
  await t.http().get(`${claimPath}/inspection`).set(auth).expect(200).expect(({ body }) => {
    expect(body.inspection).toMatchObject({ claimId, outcome: 'DAMAGED' });
  });
  await t.http().get(`${buyerOrder}/claims/open`).set(auth).expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ id: claimId, kind: 'WITHDRAWAL', openedRevision: 5 });
  });
  expect(await t.app.get(PayoutPreparationService).prepare(order.id, runtime)).toBeNull();

  const amountMinor = order.subtotalMinor.toString();
  await offer().send({ kind: 'FULL', limitMinor: amountMinor }).expect(201);
  await t.http().get(`${claimPath}/proposal`).set(auth).expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ proposal: { claimId, kind: 'FULL', amountMinor }, canAccept: true });
  });
  await t.http().post(`${claimPath}/proposal/response`).set(auth).set('Idempotency-Key', randomUUID())
    .send({ decision: 'ACCEPTED', kind: 'FULL', amountMinor }).expect(201);
  expect(await t.app.get(ClaimSettlementPreparation).prepare(claimId, accountId)).toMatchObject({ claimId });
  report.payments[0]!.cancellationsObserved = true;
  for (const line of report.payments[0]!.items) line.refundsObserved = true;
  const setting = vi.spyOn(t.app.get(AppConfigService), 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(true);
  provider.refund.mockClear().mockImplementationOnce(async ({ transactionId, amountMinor: amount }) => (
    { kind: 'ok', value: { transactionId, amountMinor: amount } }
  ));
  try {
    expect(await refundWorker.scheduleClaim(claimId)).toBe(true);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });
    expect(await t.prisma.commerceClaimSettlementOutcome.findUnique({ where: { claimId } })).toBeNull();
    const [sent] = provider.refund.mock.calls[0]!;
    expect(sent).toMatchObject({ transactionId: order.lines[0]!.paymentSplit!.transactionId, amountMinor: order.subtotalMinor });
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment,
      new Map([[sent.transactionId, claimReportedRefund(sent)]]), 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
  } finally {
    setting.mockRestore();
  }
  expect(provider.refund).toHaveBeenCalledOnce();
  const receipt = { claimId, kind: 'FULL', disposition: 'FULL_CLOSED', amountMinor, currency: 'TRY', verifiedAt: expect.any(String) };
  const read = (path: string, headers: typeof auth) => t.http().get(path).set(headers).expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ state: 'REFUNDED', stateRevision: 6, hasOpenClaim: false, verifiedClaimRefund: receipt });
  });
  await read(buyerOrder, auth);
  await read(`/api/v1/vendor/commerce/orders/${order.id}`, sellerAuth);
  await t.http().get(`${buyerOrder}/claims/open`).set(auth).expect(404);
  await t.http().get(`${sellerPath}/proposal`).set(sellerAuth).expect(200).expect(({ body }) => {
    expect(body.response).toMatchObject({ claimId, decision: 'ACCEPTED' });
  });
  expect(await t.prisma.commerceOrderEvent.findUniqueOrThrow({ where: { orderId_sequence: { orderId: order.id, sequence: 6 } } })).toMatchObject({
    state: 'REFUNDED', source: 'PROVIDER',
  });
  expect(await t.prisma.commercePayoutOperation.count({ where: { orderId: order.id } })).toBe(0);
  expect(await t.prisma.commerceOrder.findMany({ where: siblingWhere })).toEqual(siblings);
  expect(await t.prisma.product.findMany({ where: stockWhere, orderBy: { id: 'asc' }, select: { id: true, stock: true } })).toEqual(stocks);
  expect(await readVariant()).toEqual(variant);
  expect(await readReservations()).toEqual(reservations);
});

it('dispatches a full claim only after readiness and completes exact reporting even after closure and gate off', async () => {
  const payment = await claimDispatchFixture();
  const { claimId, attemptId, order, report } = payment;
  const config = t.app.get(AppConfigService);
  const nonShipment = t.app.get(NonShipmentRefundPreparation);
  const setting = vi.spyOn(config, 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(false);
  const readPlan = () => t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } });
  let committed: unknown;
  provider.refund.mockClear().mockImplementationOnce(async ({ transactionId }) => {
    committed = await t.prisma.commerceRefundOperation.findUniqueOrThrow({ where: { accountId_transactionId: { accountId, transactionId } } });
    return { kind: 'unresolved', reason: 'transport' };
  });
  try {
    expect(await refundWorker.scheduleClaim(claimId)).toBe(false);
    setting.mockReturnValue(true);
    expect(await new SandboxPaymentRefundWorker(t.prisma, config, { ...runtime, checkoutReady: false }, nonShipment).scheduleClaim(claimId)).toBe(false);
    expect(await new SandboxPaymentRefundWorker(t.prisma, config, { ...runtime, accountId: 'other-account' }, nonShipment).scheduleClaim(claimId)).toBe(false);
    expect(await refundWorker.scheduleClaim(claimId)).toBe(true);
    report.payments[0]!.cancellationsObserved = false;
    await refundWorker.tick();
    expect(provider.refund).not.toHaveBeenCalled();
    expect(await readPlan()).toMatchObject({ issue: 'refund-report-incomplete', completedAt: null });
    report.payments[0]!.cancellationsObserved = true;
    await dueRefund(attemptId);
    await refundWorker.tick();
    const [request] = provider.refund.mock.calls[0]!;
    expect(request).toMatchObject({ paymentId: payment.paymentId, amountMinor: order.subtotalMinor });
    expect(committed).toMatchObject({ state: 'DISPATCHING', claimSettlementId: claimId,
      conversationId: request.conversationId, amountMinor: request.amountMinor });

    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${order.id} FOR UPDATE`;
      await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
      await transitionOrder(tx, order.id, 5, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-closing-claim' });
    });
    setting.mockReturnValue(false);
    const refund = claimReportedRefund(request);
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, new Map([[request.transactionId, refund]]), 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    expect(await readPlan()).toMatchObject({ completedAt: expect.any(Date), processAfter: null, leaseId: null });
    expect(await t.prisma.commerceClaimSettlementOutcome.findUniqueOrThrow({ where: { claimId } })).toMatchObject({
      disposition: 'ORDER_REVIEW', eventRevision: null, amountMinor: order.subtotalMinor,
    });
    expect(await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { attemptId } })).toMatchObject({ state: 'CONFIRMED', providerRefundId: refund.id });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'CONFIRMED', stateRevision: 6 });
    expect(await t.prisma.commercePayoutOperation.count({ where: { orderId: order.id } })).toBe(0);
  } finally { setting.mockRestore(); }
});

it.each([true, false])('parks unsent partial items with writes disabled and claim closure %s', async (closed) => {
  const payment = await claimDispatchFixture('1999', true);
  const { claimId, attemptId, order } = payment;
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(true);
  provider.refund.mockClear().mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
  try {
    expect(await refundWorker.scheduleClaim(claimId)).toBe(true);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    const [request] = provider.refund.mock.calls[0]!;
    const refund = claimReportedRefund(request);
    if (closed) await t.prisma.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
    setting.mockReturnValue(false);
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, new Map([[request.transactionId, refund]]), 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(await t.prisma.commerceRefundOperation.findMany({ where: { attemptId } })).toEqual(expect.arrayContaining([
      expect.objectContaining({ state: 'CONFIRMED', providerRefundId: refund.id }), expect.objectContaining({ state: 'PREPARED', providerRefundId: null }),
    ]));
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({
      issue: 'claim-refund-paused', processAfter: null, leaseId: null, completedAt: null,
    });
    await refundWorker.tick();
    setting.mockReturnValue(true);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    expect(await refundWorker.scheduleClaim(claimId)).toBe(!closed);
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });
  } finally { setting.mockRestore(); }
});

it('allows only the current lease to send and completes two exact partial items without restocking', async () => {
  const payment = await claimDispatchFixture('1999', true);
  const { claimId, attemptId, order, report, productIds } = payment;
  const config = t.app.get(AppConfigService);
  const second = new SandboxPaymentRefundWorker(t.prisma, config, runtime, t.app.get(NonShipmentRefundPreparation));
  const setting = vi.spyOn(config, 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(true);
  const inReport = gate();
  const release = gate();
  const products = { where: { id: { in: productIds } }, orderBy: { id: 'asc' as const }, select: { id: true, stock: true } };
  const before = await t.prisma.product.findMany(products);
  const refunds = new Map<string, ReportedRefund>();
  provider.refund.mockClear().mockImplementation(async ({ transactionId, amountMinor }) => ({ kind: 'ok', value: { transactionId, amountMinor } }));
  let first: Promise<void> = Promise.resolve();
  try {
    expect(await refundWorker.scheduleClaim(claimId)).toBe(true);
    provider.report.mockImplementationOnce(async () => {
      inReport.open();
      await release.promise;
      return { kind: 'ok', value: report };
    });
    first = refundWorker.tick();
    await Promise.race([inReport.promise, first.then(() => { throw new Error('The first worker did not reach Reporting'); })]);
    await t.prisma.commerceRefundPlan.update({ where: { attemptId }, data: { leaseUntil: new Date(0) } });
    await second.tick();
    release.open();
    await first;
    expect(provider.refund).toHaveBeenCalledOnce();
    const [sent] = provider.refund.mock.calls[0]!;
    refunds.set(sent.transactionId, claimReportedRefund(sent));
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledTimes(2);
    const [last] = provider.refund.mock.calls[1]!;
    expect(last.transactionId).not.toBe(sent.transactionId);
    expect(last.amountMinor + sent.amountMinor).toBe(1999n);
    refunds.set(last.transactionId, claimReportedRefund(last));
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await second.tick();
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({ completedAt: expect.any(Date), processAfter: null });
    expect(await t.prisma.commerceRefundOperation.count({ where: { attemptId, state: 'CONFIRMED' } })).toBe(2);
    expect(await t.prisma.product.findMany(products)).toEqual(before);
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });
    expect(await t.prisma.commerceOrderClaim.findUniqueOrThrow({ where: { id: claimId } })).toMatchObject({ closedAt: null });
    const detail = await t.http().get(`${prefix}/orders/${order.id}`).set(payment.auth).expect(200);
    expect(detail.body.verifiedClaimRefund).toEqual({ claimId, kind: 'PARTIAL', amountMinor: '1999', currency: 'TRY',
      disposition: 'PARTIAL_REVIEW', verifiedAt: expect.any(String),
    });
    expect(await t.app.get(PayoutPreparationService).prepare(order.id, runtime)).toBeNull();
  } finally { release.open(); await first; setting.mockRestore(); }
});

it('does not send after a payout conflicts with the scheduled claim preflight', async () => {
  const { claimId, attemptId, order, report } = await claimDispatchFixture();
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(true);
  provider.refund.mockClear();
  try {
    expect(await refundWorker.scheduleClaim(claimId)).toBe(true);
    const split = order.lines[0]!.paymentSplit!;
    provider.report.mockImplementationOnce(async () => {
      await t.prisma.commercePayoutPlan.create({ data: {
        orderId: order.id, attemptId, accountId, confirmedRevision: 4,
        operations: { create: { orderLineId: split.orderLineId, transactionId: split.transactionId,
          approvalKey: randomUUID(), revocationKey: randomUUID(), state: 'APPROVAL_DISPATCHING' } },
      } });
      return { kind: 'ok', value: report };
    });
    await refundWorker.tick();
    expect(provider.refund).not.toHaveBeenCalled();
    expect(await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { attemptId } })).toMatchObject({ state: 'PREPARED' });
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({ issue: 'claim-refund-paused', processAfter: null });
    expect(await refundWorker.scheduleClaim(claimId)).toBe(false);
  } finally { setting.mockRestore(); }
});

it('recovers a durable send claim after a crash without repeating the provider mutation', async () => {
  const payment = await claimDispatchFixture();
  const { claimId, attemptId } = payment;
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(true);
  provider.refund.mockClear();
  try {
    expect(await refundWorker.scheduleClaim(claimId)).toBe(true);
    const item = await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { attemptId } });
    await t.prisma.$transaction(async (tx) => {
      await tx.commerceRefundPlan.update({ where: { attemptId }, data: { leaseId: randomUUID(), leaseUntil: new Date(0) } });
      await tx.commerceRefundOperation.update({ where: { attemptId_orderLineId: { attemptId, orderLineId: item.orderLineId } }, data: { state: 'DISPATCHING' } });
    });
    await refundWorker.tick();
    expect(provider.refund).not.toHaveBeenCalled();
    const refunds = new Map([[item.transactionId, claimReportedRefund(item)]]);
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).not.toHaveBeenCalled();
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } })).toMatchObject({ completedAt: expect.any(Date) });
    const outcome = await t.prisma.commerceClaimSettlementOutcome.findUniqueOrThrow({ where: { claimId } });
    expect(outcome).toMatchObject({ disposition: 'FULL_CLOSED', eventRevision: 6 });
    expect(await t.prisma.commerceOrderEvent.findUniqueOrThrow({ where: { orderId_sequence: { orderId: payment.order.id, sequence: 6 } } }))
      .toMatchObject({ state: 'REFUNDED', source: 'PROVIDER', reason: 'claim-full-refund-verified' });
    const receipt = { claimId, kind: 'FULL', amountMinor: payment.order.subtotalMinor.toString(), currency: 'TRY',
      disposition: 'FULL_CLOSED', verifiedAt: outcome.verifiedAt.toISOString() };
    await t.http().get(`${prefix}/orders/${payment.order.id}/claims/open`).set(payment.auth).expect(404);
    await t.http().get(`${prefix}/orders/${payment.order.id}`).set(payment.auth).expect('Cache-Control', 'private, no-store').expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ hasOpenClaim: false, state: 'REFUNDED', verifiedClaimRefund: receipt }));
    const { body: checkout } = await t.http().get(`${prefix}/checkouts/${payment.id}`).set(payment.auth).expect(200);
    expect(checkout.orders.find(({ id }: { id: string }) => id === payment.order.id)?.verifiedClaimRefund).toEqual(receipt);
    expect(checkout.orders.find(({ id }: { id: string }) => id !== payment.order.id)?.verifiedClaimRefund).toBeNull();
    const vendorPath = `/api/v1/vendor/commerce/orders/${payment.order.id}`;
    const vendorId = payment.order.vendorId!;
    await t.prisma.vendorProfile.update({ where: { id: vendorId }, data: { status: 'SUSPENDED' } });
    try {
      await t.http().get(vendorPath).set(bearer(sellerTokens.get(vendorId)!)).expect(200)
        .expect(({ body }) => expect(body.verifiedClaimRefund).toEqual(receipt));
    } finally { await t.prisma.vendorProfile.update({ where: { id: vendorId }, data: { status: 'APPROVED' } }); }
    const otherVendor = [...sellerTokens.entries()].find(([id]) => id !== vendorId)![1];
    await t.http().get(vendorPath).set(bearer(otherVendor)).expect(404);
  } finally { setting.mockRestore(); }
});

it('parks a reported refund ID that is already booked on another payment in the same account', async () => {
  const earlier = await claimDispatchFixture();
  const earlierItem = await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { attemptId: earlier.attemptId } });
  const providerRefundId = String(++nextReference);
  await t.prisma.commerceRefundOperation.update({ where: { attemptId_orderLineId: { attemptId: earlier.attemptId, orderLineId: earlierItem.orderLineId } },
    data: { state: 'CONFIRMED', providerRefundId } });
  const payment = await claimDispatchFixture();
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(true);
  provider.refund.mockClear().mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
  try {
    expect(await refundWorker.scheduleClaim(payment.claimId)).toBe(true);
    await refundWorker.tick();
    const [request] = provider.refund.mock.calls[0]!;
    const refunds = new Map([[request.transactionId, claimReportedRefund(request, providerRefundId)]]);
    provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    await dueRefund(payment.attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    expect(await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { attemptId: payment.attemptId } })).toMatchObject({
      state: 'DISPATCHING', providerRefundId: null,
    });
    expect(await t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId: payment.attemptId } })).toMatchObject({
      issue: 'refund-reference-conflict', processAfter: null, completedAt: null,
    });
  } finally { setting.mockRestore(); }
});

it.each([false, true])('recovers a completed plan once with the original verification time, revision exhausted %s', async (exhausted) => {
  const { claimId, order, attemptId } = await claimDispatchFixture();
  if (exhausted) {
    await t.prisma.$transaction(async (tx) => {
      await tx.commerceOrderEvent.create({ data: { orderId: order.id, sequence: 2_147_483_647,
        state: 'DISPUTED', source: 'BUYER', reason: 'buyer-claim-opened' } });
      await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { requestRevision: 2_147_483_646, disputeRevision: 2_147_483_647 } });
      await tx.commerceOrder.update({ where: { id: order.id }, data: { stateRevision: 2_147_483_647 } });
    });
  }
  const stamp = new Date();
  await t.prisma.commerceRefundPlan.update({ where: { attemptId }, data: { completedAt: stamp } });
  await expect(refundWorker.recoverClaimOutcome(claimId)).resolves.toBeNull();
  const item = await t.prisma.commerceRefundOperation.findFirstOrThrow({ where: { attemptId } });
  await t.prisma.commerceRefundOperation.update({ where: { attemptId_orderLineId: { attemptId, orderLineId: item.orderLineId } },
    data: { state: 'CONFIRMED', providerRefundId: String(++nextReference) },
  });
  const config = t.app.get(AppConfigService);
  const other = new SandboxPaymentRefundWorker(t.prisma, config, { ...runtime, accountId: 'different-account' }, t.app.get(NonShipmentRefundPreparation));
  await expect(other.recoverClaimOutcome(claimId)).resolves.toBeNull();
  provider.report.mockClear();
  provider.refund.mockClear();
  const [a, b] = await Promise.all([refundWorker.recoverClaimOutcome(claimId), refundWorker.recoverClaimOutcome(claimId)]);
  expect(a).toMatchObject({ claimId, disposition: exhausted ? 'ORDER_REVIEW' : 'FULL_CLOSED', verifiedAt: stamp, eventRevision: exhausted ? null : 6 });
  expect(b).toEqual(a);
  expect(await t.prisma.commerceClaimSettlementOutcome.count({ where: { claimId } })).toBe(1);
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
    state: exhausted ? 'DISPUTED' : 'REFUNDED', stateRevision: exhausted ? 2_147_483_647 : 6,
  });
  expect(await t.prisma.commerceOrderClaim.findUniqueOrThrow({ where: { id: claimId } })).toMatchObject({ closedAt: exhausted ? null : expect.any(Date) });
  expect(provider.report).not.toHaveBeenCalled();
  expect(provider.refund).not.toHaveBeenCalled();
});

it('hands off a held checkout from a partial claim to a sibling non-shipment refund and then a second claim', async () => {
  const seller = await registerVendor(t, unique('held-handoff-third'));
  emails.push(seller.email);
  const { id: thirdVendorId } = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: seller.email } } });
  const sellerKey = 'fixture-handoff-third';
  sellers.set(thirdVendorId, sellerKey);
  sellerTokens.set(thirdVendorId, seller.accessToken);
  await t.prisma.vendorProfile.update({ where: { id: thirdVendorId }, data: { status: 'APPROVED' } });
  await t.prisma.commerceSubmerchant.create({ data: { vendorId: thirdVendorId, accountId, externalId: thirdVendorId,
    conversationId: randomUUID(), legalType: 'PERSONAL', state: 'ACTIVE', providerKey: vault.seal(['submerchant', accountId, thirdVendorId], sellerKey),
  } });
  const config = t.app.get(AppConfigService);
  const gateSetting = vi.spyOn(config, 'sandboxClaimRefundsEnabled', 'get').mockReturnValue(true);
  const shipmentSetting = vi.spyOn(config, 'commerceShipmentTimeoutHours', 'get').mockReturnValue(0);
  try {
    const payment = await claimDispatchFixture('1');
    const { attemptId, order, claimId, id, auth } = payment;
    const prep = t.app.get(ClaimSettlementPreparation);
    const readPlan = () => t.prisma.commerceRefundPlan.findUniqueOrThrow({ where: { attemptId } });
    const refunds = new Map<string, ReportedRefund>();
    provider.refund.mockClear().mockImplementation(async ({ transactionId, amountMinor }) => ({ kind: 'ok', value: { transactionId, amountMinor } }));
    const recordReport = () => provider.report.mockResolvedValue({ kind: 'ok', value: refundReport(payment, refunds, 'PARTIALLY_REFUNDED') });
    expect(await refundWorker.scheduleClaim(claimId)).toBe(true);
    await refundWorker.tick();
    const [first] = provider.refund.mock.calls[0]!;
    expect(first.amountMinor).toBe(1n);
    const firstRefund = claimReportedRefund(first);
    refunds.set(first.transactionId, firstRefund);
    recordReport();
    await dueRefund(attemptId);
    await refundWorker.tick();
    const originalOutcome = await refundWorker.recoverClaimOutcome(claimId);
    expect(originalOutcome).toMatchObject({ kind: 'PARTIAL', disposition: 'PARTIAL_REVIEW', amountMinor: 1n });

    const siblings = await t.prisma.commerceOrder.findMany({ where: { checkoutId: id, id: { not: order.id } },
      include: { lines: { include: { paymentSplit: true } } },
    });
    const overdue = siblings.find(({ vendorId }) => vendorId !== thirdVendorId)!;
    const third = siblings.find(({ vendorId }) => vendorId === thirdVendorId)!;
    await expireShipmentDeadline(overdue.id);
    const nonShipment = t.app.get(NonShipmentRefundPreparation);
    shipmentSetting.mockReturnValue(1);
    const completedAt = (await readPlan()).completedAt!;
    const readOperations = () => t.prisma.commerceRefundOperation.findMany({ where: { attemptId }, orderBy: { orderLineId: 'asc' } });
    const operations = await readOperations();
    const expectBlockedHandoff = async (expectedCompletion: Date) => {
      expect(await nonShipment.prepareNext(accountId, true)).toBeNull();
      expect(await readPlan()).toMatchObject({ activeOrderId: order.id, activeClaimId: claimId, completedAt: expectedCompletion });
      expect(await readOperations()).toEqual(operations);
      expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: overdue.id } })).toMatchObject({ state: 'PAID_HELD' });
      expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: payment.variantId } })).toMatchObject({ stock: 0 });
    };
    const wrongCompletion = new Date(completedAt.getTime() + 1);
    await t.prisma.commerceRefundPlan.update({ where: { attemptId }, data: { completedAt: wrongCompletion } });
    await expectBlockedHandoff(wrongCompletion);
    await t.prisma.commerceRefundPlan.update({ where: { attemptId }, data: { completedAt } });
    await t.prisma.commerceClaimSettlementOutcome.update({ where: { claimId }, data: { disposition: 'ORDER_REVIEW' } });
    await expectBlockedHandoff(completedAt);
    await t.prisma.commerceClaimSettlementOutcome.update({ where: { claimId }, data: { disposition: 'PARTIAL_REVIEW' } });
    expect(await nonShipment.prepareNext(accountId, true)).toEqual({ orderId: overdue.id, attemptId });
    expect(await readPlan()).toMatchObject({ reason: 'non-shipment', activeOrderId: overdue.id, activeClaimId: null, completedAt: null });
    shipmentSetting.mockReturnValue(0);
    refunds.set(first.transactionId, { ...firstRefund, amountMinor: 2n });
    recordReport();
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledOnce();
    expect(await readPlan()).toMatchObject({ issue: 'refund-report-conflict', processAfter: null });
    refunds.set(first.transactionId, firstRefund);
    recordReport();
    await dueRefund(attemptId);
    await refundWorker.tick();
    const [second] = provider.refund.mock.calls[1]!;
    expect(second).toMatchObject({ amountMinor: overdue.subtotalMinor, transactionId: overdue.lines[0]!.paymentSplit!.transactionId });
    refunds.set(second.transactionId, claimReportedRefund(second));
    recordReport();
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(await readPlan()).toMatchObject({ activeOrderId: overdue.id, completedAt: expect.any(Date) });
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: overdue.id } })).toMatchObject({ state: 'REFUNDED' });
    expect(await t.prisma.productVariant.findUniqueOrThrow({ where: { id: payment.variantId } })).toMatchObject({ stock: 1 });
    expect(await t.prisma.product.findUniqueOrThrow({ where: { id: order.lines[0]!.productId } })).toMatchObject({ stock: 1 });

    await shipForPayout(third.id, thirdVendorId);
    await t.http().post(`${prefix}/orders/${third.id}/confirm-delivery`).set(auth).send({ revision: 2 }).expect(200);
    const { body: { id: thirdClaim } } = await t.http().post(`${prefix}/orders/${third.id}/claims`).set(auth).set('Idempotency-Key', randomUUID())
      .send({ revision: 4, kind: 'DAMAGE' }).expect(201);
    const customerPath = `${prefix}/orders/${third.id}/claims/${thirdClaim}`;
    const vendorPath = customerPath.replace('/api/v1/', '/api/v1/vendor/');
    const vendorAuth = bearer(seller.accessToken);
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#42382c' } }).jpeg().toBuffer();
    for (const [path, headers] of [[customerPath, auth], [vendorPath, vendorAuth]] as const) {
      await t.http().post(`${path}/evidence`).set(headers).set('Idempotency-Key', randomUUID()).attach('photos', jpeg, 'fixture.jpg').expect(201);
    }
    await t.http().post(`${vendorPath}/inspection`).set(vendorAuth).set('Idempotency-Key', randomUUID()).send({ received: true, outcome: 'DAMAGED' }).expect(201);
    await t.http().post(`${vendorPath}/proposal`).set(vendorAuth).set('Idempotency-Key', randomUUID())
      .send({ kind: 'FULL', limitMinor: third.subtotalMinor.toString() }).expect(201);
    await t.http().post(`${customerPath}/proposal/response`).set(auth).set('Idempotency-Key', randomUUID())
      .send({ decision: 'ACCEPTED', kind: 'FULL', amountMinor: third.subtotalMinor.toString() }).expect(201);
    const historicalLocked = gate();
    const releaseHistorical = gate();
    const closeHistorical = t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${order.id} FOR UPDATE`;
      await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
      historicalLocked.open();
      await releaseHistorical.promise;
    });
    const blocked = await (async () => {
      try {
        await Promise.race([historicalLocked.promise, closeHistorical.then(() => { throw new Error('Historical case was not locked'); })]);
        const booking = prep.prepare(thirdClaim, accountId);
        releaseHistorical.open();
        return await booking;
      } finally { releaseHistorical.open(); await closeHistorical; }
    })();
    expect(blocked).toBeNull();
    await t.prisma.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: null } });
    const [firstBooking, repeatBooking] = await Promise.all([prep.prepare(thirdClaim, accountId), prep.prepare(thirdClaim, accountId)]);
    expect(firstBooking).toMatchObject({ claimId: thirdClaim, orderId: third.id });
    expect(repeatBooking).toEqual(firstBooking);
    expect(await refundWorker.scheduleClaim(thirdClaim)).toBe(true);
    await refundWorker.tick();
    const [thirdSend] = provider.refund.mock.calls[2]!;
    expect(thirdSend).toMatchObject({ amountMinor: third.subtotalMinor, transactionId: third.lines[0]!.paymentSplit!.transactionId });
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${order.id} FOR UPDATE`;
      await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
      await transitionOrder(tx, order.id, 5, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-historical-restore' });
    });
    refunds.set(thirdSend.transactionId, claimReportedRefund(thirdSend));
    recordReport();
    await dueRefund(attemptId);
    await refundWorker.tick();
    expect(provider.refund).toHaveBeenCalledTimes(3);
    expect(await refundWorker.recoverClaimOutcome(thirdClaim)).toMatchObject({ kind: 'FULL', disposition: 'FULL_CLOSED' });
    expect(await refundWorker.recoverClaimOutcome(claimId)).toEqual(originalOutcome);
    expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ state: 'CONFIRMED' });
    expect(await t.app.get(PayoutPreparationService).prepare(order.id, runtime)).toBeNull();
    expect(await t.prisma.commerceRefundOperation.findMany({ where: { attemptId }, select: { claimSettlementId: true, originReason: true } }))
      .toEqual(expect.arrayContaining([
        { claimSettlementId: claimId, originReason: 'claim-settlement' }, { claimSettlementId: null, originReason: 'non-shipment' },
        { claimSettlementId: thirdClaim, originReason: 'claim-settlement' },
      ]));
  } finally {
    gateSetting.mockRestore();
    shipmentSetting.mockRestore();
    sellers.delete(thirdVendorId);
    sellerTokens.delete(thirdVendorId);
    await t.prisma.commerceSubmerchant.deleteMany({ where: { vendorId: thirdVendorId, accountId } });
  }
});
