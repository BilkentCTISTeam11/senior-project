import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { StepUpService } from '../src/auth/step-up/step-up.service';
import { MARKETPLACE_PAYMENT, PaymentVault } from '../src/commerce/payments/payment-runtime';
import { type MarketplacePaymentProvider } from '../src/commerce/payments/marketplace-provider';
import { CommercePaymentReservations } from '../src/commerce/payments/payment-reservations';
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
const provider: MarketplacePaymentProvider = {
  createSubmerchant: vi.fn(),
  retrieveSubmerchant: vi.fn(),
  initialize: vi.fn(),
  retrieve: vi.fn(),
  report: vi.fn(),
  approve: vi.fn(),
  disapprove: vi.fn(),
  refund: vi.fn(),
};
const sellerPath = '/api/v1/vendor/commerce/submerchant';
const buyerPath = '/api/v1/commerce';
let t: TestApp;
let vendorId: string;
let enrollmentVendorId: string;
let vendorToken: string;
let vendorPassword: string;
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

async function createCheckout() {
  const { body: { revision } } = await t.http().get(`${buyerPath}/cart`).set(bearer(customer)).expect(200);
  const cart = (await t.http().put(`${buyerPath}/cart/lines`).set(bearer(customer))
    .send({ revision, productId, quantity: 1 }).expect(200)).body;
  const { body: { id } } = await t.http().post(`${buyerPath}/checkouts`).set(bearer(customer)).set('Idempotency-Key', randomUUID())
    .send({ revision: cart.revision, quoteToken: cart.quoteToken }).expect(201);
  checkoutIds.push(id);
  return id as string;
}

beforeAll(async () => {
  const vault = new PaymentVault(Buffer.alloc(32, 4));
  t = await createTestApp([{ token: MARKETPLACE_PAYMENT, useValue: {
    accountId, checkoutReady: true, provider, vault,
  } }]);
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
    height: 1, stock: 2, status: 'ACTIVE', commerceApproval: { create: { vendorId } },
  } });
  productId = listing.id;
  checkoutId = await createCheckout();
});

afterAll(async () => {
  if (!t) return;
  try {
    if (checkoutIds.length) {
      const checkouts = { checkoutId: { in: checkoutIds } };
      const attempts = await t.prisma.commercePaymentAttempt.findMany({ where: { ...checkouts, accountId } });
      const reservations = t.app.get(CommercePaymentReservations);
      for (const attempt of attempts) {
        if (!(await reservations.cancelBeforeDispatch(attempt.id, accountId))) await reservations.releaseVerifiedNoCharge(attempt.id, accountId);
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
    await t.http().post('/api/v1/auth/step-up').set(bearer(vendorToken)).send({ password: vendorPassword }).expect(200);
    await submit({ ...enrollment, cardNumber: 'rejected' }).expect(400);
    await submit().expect(200, { state: 'RECONCILING', legalType: 'PERSONAL' });
    await submit().expect(200, { state: 'ACTIVE', legalType: 'PERSONAL' });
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
