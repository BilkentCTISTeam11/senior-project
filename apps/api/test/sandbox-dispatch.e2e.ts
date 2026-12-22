import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { StepUpService } from '../src/auth/step-up/step-up.service';
import { verifyCheckoutWebhook } from '../src/commerce/payments/iyzico-wire';
import { MARKETPLACE_PAYMENT, type MarketplaceRuntime, PaymentVault } from '../src/commerce/payments/payment-runtime';
import { type CheckoutResult, type MarketplacePaymentProvider, type PaymentReport } from '../src/commerce/payments/marketplace-provider';
import { CommercePaymentHoldService } from '../src/commerce/payments/payment-hold.service';
import { CommercePaymentReservations } from '../src/commerce/payments/payment-reservations';
import { SandboxPaymentEvidenceService } from '../src/commerce/payments/sandbox-payment-evidence.service';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.COMMERCE_ENABLED = 'on';
  process.env.IYZICO_SANDBOX_ENABLED = 'off';
  process.env.STEP_UP = 'enforce';
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const accountId = 'e2e-merchant';
const paymentUrl = 'https://sandbox-cpp.iyzipay.com/checkout?token=fixture';
const token = randomUUID();
const vault = new PaymentVault(Buffer.alloc(32, 4));
const webhookSecret = 'dispatch-fixture-hpp';
const paymentId = '9007199254740993';
const provider: MarketplacePaymentProvider = {
  readSubmerchantBank: vi.fn(), changeSubmerchantBank: vi.fn(),
  createSubmerchant: vi.fn(),
  retrieveSubmerchant: vi.fn(),
  initialize: vi.fn(),
  retrieve: vi.fn(),
  report: vi.fn(),
  approve: vi.fn(),
  disapprove: vi.fn(),
  refund: vi.fn(),
};
const runtime: MarketplaceRuntime = {
  accountId, checkoutReady: true, provider, vault,
  verifyWebhook: (body, signature) => verifyCheckoutWebhook(body, signature, webhookSecret, accountId),
};
const sellerPath = '/api/v1/vendor/commerce/submerchant';
const buyerPath = '/api/v1/commerce';
let t: TestApp;
let vendorId: string;
let enrollmentVendorId: string;
let vendorToken: string;
let vendorPassword: string;
let paidSellerToken: string;
let paidSellerPassword: string;
let customer: string;
let otherCustomer: string;
let categoryId: string;
let checkoutId: string;
let productId: string;
const checkoutIds: string[] = [];
const emails: string[] = [];
const enrollment = {
  type: 'PERSONAL', name: 'Mock store', email: 'owner-sandbox@example.test', gsmNumber: '+905550000000',
  address: 'Fixture street', iban: 'TR001234567890123456789012', contactName: 'Mock', contactSurname: 'Seller', identityNumber: 'identity-fixture',
};
const address = { address: 'Test buyer address', city: 'Ankara', country: 'Turkey', contactName: 'Test Buyer' };
const billing = {
  buyer: { name: 'Test', surname: 'Buyer', identityNumber: 'buyer-fixture', gsmNumber: '+905550000001',
    registrationAddress: address.address, city: address.city, country: address.country },
  shippingAddress: address, billingAddress: address,
};

async function createCheckout(itemIds = [productId]) {
  let { body: cart } = await t.http().get(`${buyerPath}/cart`).set(bearer(customer)).expect(200);
  for (const itemId of itemIds) {
    ({ body: cart } = await t.http().put(`${buyerPath}/cart/lines`).set(bearer(customer))
      .send({ revision: cart.revision, productId: itemId, quantity: 1 }).expect(200));
  }
  const { body: { id } } = await t.http().post(`${buyerPath}/checkouts`).set(bearer(customer)).set('Idempotency-Key', randomUUID())
    .send({ revision: cart.revision, quoteToken: cart.quoteToken, madeToOrderConsentVersion: cart.madeToOrderConsentVersion }).expect(201);
  checkoutIds.push(id);
  return id as string;
}

async function providerEvidence(basketId: string) {
  const line = await t.prisma.commerceOrderLine.findFirstOrThrow({ where: { order: { checkoutId: basketId } } });
  const retrieved: CheckoutResult = {
    paymentId, paymentStatus: 'SUCCESS', fraudStatus: 'approved', installment: 1, priceMinor: 1999n, chargedMinor: 1999n,
    items: [{ id: line.id, transactionId: '9601', status: '1', priceMinor: 1999n, chargedMinor: 1999n,
      submerchantKey: 'private-provider-key', sellerMinor: 1759n, sellerPayout: null }],
  };
  const report: PaymentReport = { payments: [{
    paymentId, basketId, threeDS: true, paymentStatus: '1', fraudStatus: '1', priceMinor: 1999n, chargedMinor: 1999n,
    refundStatus: 'NOT_REFUNDED', cancellations: [], items: [{ transactionId: '9601', status: '1', priceMinor: 1999n, chargedMinor: 1999n,
      sellerMinor: 1759n, sellerPayout: '17.30000001', processingFee: null, processingCommission: null, refunds: [] }],
  }] };
  return { retrieved, report };
}

function sendNotification(conversationId: string, eventToken: string, status = 'SUCCESS') {
  const iyziEventType = 'CHECKOUT_FORM_AUTH';
  const signature = createHmac('sha256', webhookSecret)
    .update(webhookSecret + iyziEventType + paymentId + eventToken + conversationId + status).digest('hex');
  return t.http().post(`${buyerPath}/iyzico/webhook`).set('X-IYZ-SIGNATURE-V3', signature).send({
    iyziEventType, iyziPaymentId: paymentId, token: eventToken, paymentConversationId: conversationId, status,
  });
}

beforeAll(async () => {
  t = await createTestApp([{ token: MARKETPLACE_PAYMENT, useValue: runtime }]);
  const owner = await registerVendor(t, unique('dispatch-vendor'));
  const enrollingOwner = await registerVendor(t, unique('enrollment-vendor'));
  const buyer = await registerUser(t);
  const other = await registerUser(t);
  emails.push(owner.email, enrollingOwner.email, buyer.email, other.email);
  const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: owner.email } } });
  const enrollingVendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: enrollingOwner.email } } });
  vendorId = vendor.id;
  enrollmentVendorId = enrollingVendor.id;
  vendorToken = enrollingOwner.accessToken;
  vendorPassword = enrollingOwner.password;
  paidSellerToken = owner.accessToken;
  paidSellerPassword = owner.password;
  customer = buyer.accessToken;
  otherCustomer = other.accessToken;
  await t.prisma.vendorProfile.updateMany({ where: { id: { in: [vendorId, enrollmentVendorId] } }, data: { status: 'APPROVED' } });
  await t.prisma.commerceSubmerchant.create({ data: {
    vendorId, accountId, externalId: vendorId, conversationId: randomUUID(), legalType: 'PERSONAL', state: 'ACTIVE',
    providerKey: vault.seal(['submerchant', accountId, vendorId], 'private-provider-key'),
  } });
  const slug = unique('dispatch-category');
  categoryId = (await t.prisma.category.create({ data: { name: slug, slug, depth: 0 } })).id;
  const listing = await t.prisma.product.create({ data: {
    vendorId, categoryId, name: 'Fixture chair', slug: unique('dispatch-chair'), price: '19.99', width: 1, depth: 1,
    height: 1, stock: 3, status: 'ACTIVE', commerceApproval: { create: { vendorId } },
  } });
  productId = listing.id;
  checkoutId = await createCheckout();
});

afterAll(async () => {
  if (!t) return;
  try {
    if (checkoutIds.length) {
      const checkouts = { checkoutId: { in: checkoutIds } };
      const attempts = await t.prisma.commercePaymentAttempt.findMany({ where: checkouts });
      await t.prisma.commercePaymentNotification.deleteMany({ where: { accountId, conversationId: { in: attempts.map((attempt) => attempt.conversationId) } } });
      const reservations = t.app.get(CommercePaymentReservations);
      for (const attempt of attempts) {
        if (!(await reservations.cancelBeforeDispatch(attempt.id, attempt.accountId))) {
          await reservations.releaseVerifiedNoCharge(attempt.id, attempt.accountId);
        }
      }
      const ids = attempts.map(({ id }) => id);
      await t.prisma.commerceStockReservation.deleteMany({ where: { attemptId: { in: ids } } });
      await t.prisma.commercePaymentAttempt.deleteMany({ where: { id: { in: ids } } });
      const order = checkouts;
      await t.prisma.commerceOrderEvent.deleteMany({ where: { order } });
      await t.prisma.commerceOrderLine.deleteMany({ where: { order } });
      await t.prisma.commerceOrder.deleteMany({ where: order });
      await t.prisma.commerceCheckout.deleteMany({ where: { id: { in: checkoutIds } } });
    }
    await t.prisma.commerceSubmerchantBankChange.deleteMany({ where: { vendorId: { in: [vendorId, enrollmentVendorId].filter(Boolean) }, accountId } });
    await t.prisma.commerceSubmerchant.deleteMany({ where: { vendorId: { in: [vendorId, enrollmentVendorId].filter(Boolean) }, accountId } });
    if (categoryId) {
      await t.prisma.product.deleteMany({ where: { categoryId } });
      await t.prisma.category.deleteMany({ where: { id: categoryId } });
    }
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
  } finally {
    await t.close();
  }
});

it('recovers ambiguous submerchant creation without ever repeating the mutation', async () => {
  vi.mocked(provider.createSubmerchant).mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
  vi.mocked(provider.retrieveSubmerchant).mockResolvedValueOnce({ kind: 'ok', value: { submerchantKey: 'private-provider-key' } });
  await t.http().put(sellerPath).set(bearer(customer)).send(enrollment).expect(403);
  const stepUp = t.app.get(StepUpService);
  stepUp.now = () => Date.now() + 6 * 60_000;
  try {
    const submit = (body: object = enrollment) => t.http().put(sellerPath).set(bearer(vendorToken)).send(body);
    expect((await submit().expect(403)).body.code).toBe('STEP_UP_REQUIRED');
    expect((await t.http().post(`${sellerPath}/recheck`).set(bearer(vendorToken)).expect(403)).body.code).toBe('STEP_UP_REQUIRED');
    await t.http().post(`${sellerPath}/recheck`).set(bearer(customer)).expect(403);
    await t.http().post('/api/v1/auth/step-up').set(bearer(vendorToken)).send({ password: vendorPassword }).expect(200);
    await submit({ ...enrollment, cardNumber: 'rejected' }).expect(400);
    await t.http().post(`${sellerPath}/recheck`).set(bearer(vendorToken)).expect(200, { state: 'NOT_STARTED', legalType: null });
    await t.http().put(sellerPath).set(bearer(vendorToken)).set('X-Commerce-Vendor-Id', vendorId).send(enrollment).expect(403);
    await submit().expect(200, { state: 'RECONCILING', legalType: 'PERSONAL' });
    await t.http().post(`${sellerPath}/recheck`).set(bearer(vendorToken)).set('X-Commerce-Vendor-Id', enrollmentVendorId)
      .expect(200, { state: 'ACTIVE', legalType: 'PERSONAL' });
    await t.http().post(`${sellerPath}/recheck`).set(bearer(vendorToken)).expect(200, { state: 'ACTIVE', legalType: 'PERSONAL' });
  } finally {
    stepUp.now = () => Date.now();
  }
  expect(provider.createSubmerchant).toHaveBeenCalledOnce();
  expect(provider.retrieveSubmerchant).toHaveBeenCalledOnce();
  const stored = await t.prisma.commerceSubmerchant.findUniqueOrThrow({ where: { vendorId_accountId: { vendorId: enrollmentVendorId, accountId } } });
  expect(JSON.stringify(stored)).not.toMatch(/private-provider-key|identity-fixture|TR001234567890123456789012/);
});

it('claims exactly one dispatch, seals the redirect and treats the callback only as a reconciliation signal', async () => {
  vi.mocked(provider.initialize).mockClear();
  vi.mocked(provider.initialize).mockResolvedValueOnce({ kind: 'ok', value: { hostedUrl: paymentUrl, token } });
  const path = `${buyerPath}/checkouts/${checkoutId}/payment`;
  await t.http().get(`${buyerPath}/checkout-readiness`).set(bearer(customer)).expect(200, { ready: true });
  await t.http().get(`${buyerPath}/checkouts/${checkoutId}`).set(bearer(otherCustomer)).expect(404);
  await t.http().get(`${path}/state`).set(bearer(otherCustomer)).expect(404);
  await t.http().get(`${path}/state`).set(bearer(customer)).expect(200, { state: 'NOT_STARTED', canStart: true, canResume: false });
  await t.http().get(`${buyerPath}/checkouts`).set(bearer(otherCustomer)).expect(200, { items: [], hasNext: false });
  const history = await t.http().get(`${buyerPath}/checkouts`).set(bearer(customer)).expect(200);
  expect(history.body.items).toEqual(expect.arrayContaining([{ id: checkoutId, subtotalMinor: '1999', createdAt: expect.any(String) }]));
  const key = randomUUID();
  const submit = (body: object = billing, requestKey = key) => t.http().post(path).set(bearer(customer)).set('Idempotency-Key', requestKey).send(body);
  await t.http().get(path).set(bearer(otherCustomer)).expect(404);
  await t.http().post(path).set(bearer(otherCustomer)).set('Idempotency-Key', key).send(billing).expect(404);
  await submit({ ...billing, buyer: { ...billing.buyer, cardNumber: 'rejected' } }).expect(400);
  const states = await Promise.all([submit().expect(200), submit().expect(200)]);
  expect(states.some(({ body }) => body.hostedUrl === paymentUrl)).toBe(true);
  expect(provider.initialize).toHaveBeenCalledOnce();
  expect(provider.initialize).toHaveBeenCalledWith(expect.objectContaining({
    basketId: checkoutId, grossMinor: 1999n,
    items: [{ id: expect.any(String), name: 'Fixture chair', category: expect.any(String), grossMinor: 1999n, sellerMinor: 1759n, submerchantKey: 'private-provider-key' }],
  }));
  await submit().expect(200, { state: 'AWAITING_BUYER', hostedUrl: paymentUrl });
  await t.http().get(`${path}/state`).set(bearer(customer)).expect('Cache-Control', 'private, no-store').expect(200, { state: 'AWAITING_BUYER', canStart: false, canResume: true });
  await t.http().post(`${path}/cancel-preparation`).set(bearer(customer)).expect(200, { state: 'AWAITING_BUYER', canStart: false, canResume: true });
  await submit(billing, randomUUID()).expect(409);
  await submit({ ...billing, billingAddress: { ...address, address: 'Different billing address' } }).expect(409);
  const attempt = await t.prisma.commercePaymentAttempt.findFirstOrThrow({ where: { checkoutId } });
  for (const plain of [paymentUrl, token, address.address, billing.buyer.identityNumber]) {
    expect(JSON.stringify(attempt)).not.toContain(plain);
  }
  const callback = `${buyerPath}/iyzico/callback`;
  await t.http().post(callback).send({ token }).expect(415);
  await t.http().post(callback + '/').type('form').send({ token: 'x'.repeat(16 * 1024) }).expect(413);
  await t.http().post(callback).type('form').send({ token, extra: 'field' }).expect(303);
  const fake = await t.http().post(callback).type('form').send({ token: randomUUID() }).expect(303);
  await t.http().get(path).set(bearer(customer)).expect(200, { state: 'AWAITING_BUYER', hostedUrl: paymentUrl });
  const actual = await t.http().post(callback).type('form').send({ token }).expect(303);
  expect(actual.headers.location).toBe(fake.headers.location);
  expect(actual.headers.location).toMatch(/\/checkout\/payment$/);
  await t.http().get(path).set(bearer(customer)).expect(200, { state: 'RECONCILING', hostedUrl: null });
  const result = await providerEvidence(checkoutId);
  vi.mocked(provider.retrieve).mockResolvedValueOnce({ kind: 'ok', value: result.retrieved });
  vi.mocked(provider.report).mockResolvedValueOnce({ kind: 'ok', value: result.report });
  const evidence = await t.app.get(SandboxPaymentEvidenceService).verify(attempt.id);
  expect(provider.retrieve).toHaveBeenLastCalledWith({ token, basketId: checkoutId, conversationId: attempt.conversationId });
  expect(provider.report).toHaveBeenLastCalledWith({ paymentId, conversationId: attempt.conversationId });
  expect(evidence).toMatchObject({ kind: 'verified-hold', accountId, attemptId: attempt.id, checkoutId, conversationId: attempt.conversationId, tokenSource: 'hosted',
    value: { paymentId, grossMinor: 1999n, lines: [{ orderLineId: result.retrieved.items[0]!.id, transactionId: '9601', sellerMinor: 1759n }] },
  });
  expect(evidence).not.toHaveProperty('token');
  expect(await t.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId } })).toMatchObject({ state: 'CREATED' });
});

it('preserves reserved stock after an ambiguous request and suppresses further dispatches', async () => {
  const id = await createCheckout();
  const path = `${buyerPath}/checkouts/${id}/payment`;
  const key = randomUUID();
  const initialize = (requestKey: string) => t.http().post(path).set(bearer(customer)).set('Idempotency-Key', requestKey).send(billing);
  vi.mocked(provider.initialize).mockClear().mockResolvedValueOnce({ kind: 'unresolved', reason: 'transport' });
  await initialize(key).expect(200, { state: 'RECONCILING', hostedUrl: null });
  await initialize(key).expect(200, { state: 'RECONCILING', hostedUrl: null });
  await initialize(randomUUID()).expect(409);
  expect(provider.initialize).toHaveBeenCalledOnce();
  const reservation = await t.prisma.commerceStockReservation.findFirstOrThrow({ where: { attempt: { checkoutId: id } } });
  expect(reservation).toMatchObject({ state: 'ACTIVE', quantity: 1 });
});

it('recovers a lost initialize response only from unambiguous notifications for the dispatched attempt', async () => {
  const id = await createCheckout();
  const buyer = await t.prisma.commerceCheckout.findUniqueOrThrow({ where: { id }, select: { buyerId: true } });
  const reservations = t.app.get(CommercePaymentReservations);
  const prepared = await reservations.prepare({ checkoutId: id, buyerId: buyer.buyerId!, accountId,
    idempotencyKey: randomUUID(), fingerprint: vault.digest('checkout', accountId, 'fixture') });
  const cancellation = `${buyerPath}/checkouts/${id}/payment/cancel-preparation`;
  await t.http().post(cancellation).set(bearer(otherCustomer)).expect(404);
  await t.http().post(cancellation).set(bearer(customer)).expect(200, { state: 'NO_CHARGE', canStart: true, canResume: false });
  expect(await reservations.claimDispatch(prepared.id, accountId)).toBe(false);
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: prepared.id, state: 'ACTIVE' } })).toBe(0);
  const attempt = await reservations.prepare({ checkoutId: id, buyerId: buyer.buyerId!, accountId,
    idempotencyKey: randomUUID(), fingerprint: vault.digest('checkout', accountId, 'fixture') });
  const service = t.app.get(SandboxPaymentEvidenceService);
  const eventToken = randomUUID();
  vi.mocked(provider.retrieve).mockClear();
  vi.mocked(provider.report).mockClear();
  await sendNotification(attempt.conversationId, eventToken).expect(204);
  expect(await service.verify(attempt.id)).toEqual({ kind: 'pending', reason: 'attempt-unavailable' });
  expect(provider.retrieve).not.toHaveBeenCalled();
  expect(await reservations.claimDispatch(attempt.id, accountId)).toBe(true);

  const result = await providerEvidence(id);
  vi.mocked(provider.retrieve).mockResolvedValueOnce({ kind: 'ok', value: { ...result.retrieved, paymentId: '777' } });
  expect(await service.verify(attempt.id)).toEqual({ kind: 'review', reason: 'correlation' });
  expect(provider.report).not.toHaveBeenCalled();
  vi.mocked(provider.retrieve).mockResolvedValueOnce({ kind: 'ok', value: result.retrieved });
  vi.mocked(provider.report).mockResolvedValueOnce({ kind: 'ok', value: result.report });
  expect(await service.verify(attempt.id)).toMatchObject({ kind: 'verified-hold', attemptId: attempt.id, checkoutId: id, tokenSource: 'notification', value: { paymentId } });
  expect(provider.retrieve).toHaveBeenLastCalledWith({ token: eventToken, basketId: id, conversationId: attempt.conversationId });

  vi.mocked(provider.retrieve).mockResolvedValueOnce({ kind: 'ok', value: result.retrieved });
  vi.mocked(provider.report).mockImplementationOnce(async () => {
    const publishedToken = randomUUID();
    await t.prisma.commercePaymentAttempt.update({ where: { id: attempt.id }, data: {
      hostedPayload: vault.seal(['checkout', accountId, attempt.id], JSON.stringify({ token: publishedToken, hostedUrl: paymentUrl })),
      tokenDigest: vault.digest('token', accountId, publishedToken), state: 'AWAITING_BUYER',
    } });
    return { kind: 'ok', value: result.report };
  });
  expect(await service.verify(attempt.id)).toEqual({ kind: 'review', reason: 'correlation' });
  await t.prisma.commercePaymentAttempt.update({ where: { id: attempt.id }, data: { hostedPayload: null, tokenDigest: null, state: 'DISPATCHING' } });

  vi.mocked(provider.retrieve).mockResolvedValueOnce({ kind: 'ok', value: result.retrieved });
  vi.mocked(provider.report).mockImplementationOnce(async () => {
    await sendNotification(attempt.conversationId, randomUUID(), 'INIT_THREEDS').expect(204);
    return { kind: 'ok', value: result.report };
  });
  expect(await service.verify(attempt.id)).toEqual({ kind: 'review', reason: 'ambiguous-token' });
  expect(await service.verify(attempt.id)).toEqual({ kind: 'review', reason: 'ambiguous-token' });
  expect(provider.retrieve).toHaveBeenCalledTimes(4);
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).toMatchObject({ state: 'DISPATCHING', tokenDigest: null });
  expect(await t.prisma.commerceStockReservation.findFirstOrThrow({ where: { attemptId: attempt.id } })).toMatchObject({ state: 'ACTIVE' });
});

it('revalidates frozen made-to-order consent through reservation, redirect, and verified hold', async () => {
  const listing = await t.prisma.product.create({ data: {
    vendorId, categoryId, name: 'Made to order fixture', slug: unique('sa5-made-to-order'), price: '19.99',
    width: 1, depth: 1, height: 1, stock: 1, status: 'ACTIVE',
    commerceApproval: { create: { vendorId, fulfillmentMode: 'MADE_TO_ORDER' } },
  } });
  const switchMode = (fulfillmentMode: 'MADE_TO_ORDER' | 'STOCKED') =>
    t.prisma.commerceApproval.update({ where: { productId: listing.id }, data: { fulfillmentMode } });
  const id = await createCheckout([listing.id]);
  const checkout = await t.prisma.commerceCheckout.findUniqueOrThrow({ where: { id } });
  const reservations = t.app.get(CommercePaymentReservations);
  const prepare = () => reservations.prepare({ checkoutId: id, buyerId: checkout.buyerId!, accountId,
    idempotencyKey: randomUUID(), fingerprint: vault.digest('checkout', accountId, 'made-to-order-fixture') });
  await switchMode('STOCKED');
  await expect(prepare()).rejects.toMatchObject({ response: { code: 'COMMERCE_CHECKOUT_REQUIRES_REFRESH' } });
  expect(await t.prisma.commercePaymentAttempt.count({ where: { checkoutId: id } })).toBe(0);
  await switchMode('MADE_TO_ORDER');
  const prepared = await prepare();
  await switchMode('STOCKED');
  expect(await reservations.claimDispatch(prepared.id, accountId)).toBe(false);
  expect(await reservations.cancelBeforeDispatch(prepared.id, accountId)).toBe(true);

  await switchMode('MADE_TO_ORDER');
  const path = `${buyerPath}/checkouts/${id}/payment`;
  const key = randomUUID();
  vi.mocked(provider.initialize).mockResolvedValueOnce({ kind: 'ok', value: { token: randomUUID(), hostedUrl: paymentUrl } });
  const initialize = () => t.http().post(path).set(bearer(customer)).set('Idempotency-Key', key).send(billing);
  await initialize().expect(200, { state: 'AWAITING_BUYER', hostedUrl: paymentUrl });
  const dispatched = await t.prisma.commercePaymentAttempt.findFirstOrThrow({ where: { checkoutId: id, state: 'AWAITING_BUYER' } });
  await switchMode('STOCKED');
  await initialize().expect(200, { state: 'AWAITING_BUYER', hostedUrl: null });
  await t.http().get(path).set(bearer(customer)).expect(200, { state: 'AWAITING_BUYER', hostedUrl: null });
  await t.http().get(path + '/state').set(bearer(customer)).expect(200, { state: 'AWAITING_BUYER', canStart: false, canResume: false });

  const result = await providerEvidence(id);
  vi.mocked(provider.retrieve).mockResolvedValueOnce({ kind: 'ok', value: result.retrieved });
  vi.mocked(provider.report).mockResolvedValueOnce({ kind: 'ok', value: result.report });
  const hold = t.app.get(CommercePaymentHoldService);
  expect(await hold.accept(dispatched.id)).toEqual({ kind: 'review', reason: 'checkout-ineligible' });
  expect(await t.prisma.commercePaymentAttempt.findUniqueOrThrow({ where: { id: dispatched.id } })).toMatchObject({
    state: 'AWAITING_BUYER', tokenDigest: dispatched.tokenDigest, providerPaymentId: null,
  });
  expect(await t.prisma.commerceOrder.count({ where: { checkoutId: id, state: 'CREATED' } })).toBe(1);
  expect(await t.prisma.commerceStockReservation.count({ where: { attemptId: dispatched.id, state: 'ACTIVE' } })).toBe(1);
});

it('requires step-up and verifies an ambiguous bank change without repeating the sandbox update', async () => {
  const path = `${sellerPath}/bank-change`;
  const oldIban = 'TR330006100519786457841326';
  const newIban = 'TR180006200119000006672315';
  const alternate = 'TR470000100100000350930001';
  const profile = {
    type: 'PERSONAL', name: enrollment.name, email: enrollment.email, gsmNumber: enrollment.gsmNumber,
    address: enrollment.address, identityNumber: enrollment.identityNumber, contactName: enrollment.contactName,
    contactSurname: enrollment.contactSurname,
  } as const;
  const draftProduct = async (sellerId: string) => {
    const name = unique('sa6-iban-item');
    return (await t.prisma.product.create({ data: {
      vendorId: sellerId, categoryId, name, slug: name, price: '19.99', width: 1, depth: 1, height: 1,
      stock: 1, status: 'ACTIVE', commerceApproval: { create: { vendorId: sellerId } },
    } })).id;
  };
  const mixed = await createCheckout([await draftProduct(vendorId), await draftProduct(enrollmentVendorId)]);
  const checkout = await t.prisma.commerceCheckout.findUniqueOrThrow({ where: { id: mixed } });
  const reservations = t.app.get(CommercePaymentReservations);
  const key = randomUUID();
  const submit = (iban: string, requestKey = key, seller = vendorToken, intended = enrollmentVendorId) => t.http().post(path)
    .set(bearer(seller)).set('X-Commerce-Vendor-Id', intended).set('Idempotency-Key', requestKey).send({ iban });
  const recheck = () => t.http().post(`${path}/recheck`).set(bearer(vendorToken)).set('X-Commerce-Vendor-Id', enrollmentVendorId);
  const read = () => t.http().get(path).set(bearer(vendorToken));
  let current = oldIban;
  let currentProfile: typeof profile | null = null;
  vi.mocked(provider.readSubmerchantBank).mockImplementation(async () => ({ kind: 'ok', value: { iban: current, profile: currentProfile } }));
  const prepareMixed = () => reservations.prepare({ checkoutId: mixed, buyerId: checkout.buyerId!, accountId: 'another-account',
    idempotencyKey: randomUUID(), fingerprint: vault.digest('checkout', accountId, 'bank-fence-fixture') });
  let paymentDuringDispatch: unknown;
  vi.mocked(provider.changeSubmerchantBank).mockImplementation(async () => {
    paymentDuringDispatch = await prepareMixed().catch((error: unknown) => error);
    return { kind: 'unresolved', reason: 'transport' };
  });
  const stepUp = t.app.get(StepUpService);
  stepUp.now = () => Date.now() + 12 * 60_000;
  try {
    await read().expect(404);
    runtime.bankChangesReady = true;
    await read().expect(404);
    runtime.checkoutReady = false;
    await read().expect(200, { state: 'NOT_STARTED', verifiedAt: null, canSubmit: true, canRecheck: false });
    await submit(newIban, key, customer).expect(403);
    expect((await submit(newIban).expect(403)).body.code).toBe('STEP_UP_REQUIRED');
    await recheck().expect(403);
    await t.http().post('/api/v1/auth/step-up').set(bearer(vendorToken)).send({ password: vendorPassword }).expect(200);
    await t.http().post('/api/v1/auth/step-up').set(bearer(paidSellerToken)).send({ password: paidSellerPassword }).expect(200);
    await submit(newIban, key, vendorToken, vendorId).expect(403);
    await submit('TR000006100519786457841326').expect(400);
    await submit(newIban, key, paidSellerToken, vendorId).expect(409);
    expect(provider.readSubmerchantBank).not.toHaveBeenCalled();

    await submit(newIban).expect(409);
    expect(await t.prisma.commerceSubmerchantBankChange.count({ where: { vendorId: enrollmentVendorId } })).toBe(0);
    currentProfile = profile;
    const pending = { state: 'DISPATCHING', verifiedAt: null, canSubmit: false, canRecheck: true };
    await Promise.all([submit(newIban).expect(200, pending), submit(newIban).expect(200, pending)]);
    expect(provider.changeSubmerchantBank).toHaveBeenCalledOnce();
    expect(provider.changeSubmerchantBank).toHaveBeenCalledWith({
      conversationId: expect.any(String), submerchantKey: 'private-provider-key', iban: newIban, profile,
    });
    expect(paymentDuringDispatch).toMatchObject({ response: { code: 'COMMERCE_SUBMERCHANT_UNAVAILABLE' } });
    expect(await t.prisma.commercePaymentAttempt.count({ where: { checkoutId: mixed } })).toBe(0);
    await submit(alternate).expect(409);
    const calls = vi.mocked(provider.readSubmerchantBank).mock.calls.length;
    await submit(newIban).expect(200, pending);
    expect(vi.mocked(provider.readSubmerchantBank)).toHaveBeenCalledTimes(calls);

    runtime.bankChangesReady = false;
    await read().expect(200, pending);
    await recheck().expect(200, pending);
    current = newIban;
    currentProfile = null;
    await recheck().expect(200, pending);
    currentProfile = profile;
    const verified = (await recheck().expect(200)).body;
    expect(verified).toEqual({ state: 'VERIFIED', verifiedAt: expect.any(String), canSubmit: false, canRecheck: false });
    expect(provider.changeSubmerchantBank).toHaveBeenCalledOnce();
    const record = await t.prisma.commerceSubmerchantBankChange.findFirstOrThrow({ where: { vendorId: enrollmentVendorId } });
    expect(record).toMatchObject({ state: 'VERIFIED', verifiedAt: expect.any(Date) });
    expect(JSON.stringify(record)).not.toContain(newIban);
    expect(JSON.stringify(record)).not.toContain(profile.identityNumber);
    expect(await t.prisma.commerceStockReservation.count({ where: { attempt: { checkoutId: mixed } } })).toBe(0);

    runtime.bankChangesReady = true;
    let signalLookup!: () => void;
    let releaseLookup!: () => void;
    const slowLookup = new Promise<void>((resolve) => { signalLookup = resolve; });
    const release = new Promise<void>((resolve) => { releaseLookup = resolve; });
    vi.mocked(provider.readSubmerchantBank).mockImplementationOnce(async () => {
      signalLookup();
      await release;
      return { kind: 'ok', value: { iban: newIban, profile } };
    });
    const stale = submit(newIban, randomUUID()).then((response) => response);
    await slowLookup;
    try {
      vi.mocked(provider.changeSubmerchantBank).mockImplementationOnce(async () => {
        current = alternate;
        return { kind: 'ok', value: null };
      });
      expect((await submit(alternate, randomUUID()).expect(200)).body.state).toBe('VERIFIED');
    } finally {
      releaseLookup();
    }
    expect((await stale).status).toBe(409);
    expect(provider.changeSubmerchantBank).toHaveBeenCalledTimes(2);
    vi.mocked(provider.readSubmerchantBank).mockImplementationOnce(async () => {
      // Let payment win after the external read starts and before the bank operation is booked.
      await prepareMixed();
      return { kind: 'ok', value: { iban: current, profile } };
    });
    await submit(newIban, randomUUID()).expect(409);
    expect(provider.changeSubmerchantBank).toHaveBeenCalledTimes(2);
    expect(await t.prisma.commercePaymentAttempt.count({ where: { checkoutId: mixed, state: 'INITIALIZING' } })).toBe(1);
    expect(await t.prisma.commerceSubmerchantBankChange.count({ where: { vendorId: enrollmentVendorId } })).toBe(2);
  } finally {
    runtime.bankChangesReady = false;
    runtime.checkoutReady = true;
    stepUp.now = () => Date.now();
  }
});
