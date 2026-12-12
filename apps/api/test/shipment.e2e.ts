import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DeliveryAutoConfirmationWorker } from '../src/commerce/delivery-auto-confirmation';
import { frameDecoder } from '../src/capture-evidence/evidence-frames';
import { transitionOrder, VERIFIED_CARRIER_DELIVERY_REASON } from '../src/commerce/order-state';
import { AppConfigService } from '../src/config/app-config.service';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';

vi.hoisted(() => {
  process.env.COMMERCE_ENABLED = 'on';
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const users: string[] = [];
const checkouts: string[] = [];
let t: TestApp;
let owner: string;
let secondOwner: string;
let member: string;
let buyer: string;
let otherBuyer: string;
let buyerId: string;
let vendors: string[];
let image: Buffer;

const vendorRoute = (id: string) => `/api/v1/vendor/commerce/orders/${id}/shipment`;
const buyerRoute = (id: string) => `/api/v1/commerce/orders/${id}/shipment`;

beforeAll(async () => {
  t = await createTestApp();
  const first = await registerVendor(t);
  const second = await registerVendor(t);
  const customer = await registerUser(t);
  const other = await registerUser(t);
  const invited = await registerUser(t);
  users.push(first.email, second.email, customer.email, other.email, invited.email);
  [owner, secondOwner, buyer, otherBuyer] = [first.accessToken, second.accessToken, customer.accessToken, other.accessToken];
  const lookup = (email: string) => t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email } }, select: { id: true } });
  vendors = [(await lookup(first.email)).id, (await lookup(second.email)).id];
  await t.prisma.vendorProfile.updateMany({ where: { id: { in: vendors } }, data: { status: 'APPROVED' } });
  buyerId = (await t.prisma.user.findUniqueOrThrow({ where: { email: customer.email } })).id;
  const memberId = (await t.prisma.user.update({ where: { email: invited.email }, data: { role: 'VENDOR_USER' } })).id;
  await t.prisma.vendorMember.create({ data: { userId: memberId, vendorId: vendors[0]!, role: 'MEMBER' } });
  const response = await t.http().post('/api/v1/auth/login').send({ email: invited.email, password: invited.password }).expect(200);
  member = response.body.accessToken;
  image = await sharp({ create: { width: 24, height: 12, channels: 3, background: '#113344' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
});

afterAll(async () => {
  if (!t) return;
  try {
    const order = { checkoutId: { in: checkouts } };
    await t.prisma.commerceClaimInspection.deleteMany({ where: { claim: { order } } });
    await t.prisma.commerceClaimEvidencePhoto.deleteMany({ where: { evidence: { claim: { order } } } });
    await t.prisma.commerceClaimEvidence.deleteMany({ where: { claim: { order } } });
    await t.prisma.commerceOrderClaim.deleteMany({ where: { order } });
    await t.prisma.commerceShipmentPhoto.deleteMany({ where: { shipment: { order } } });
    await t.prisma.commerceShipment.deleteMany({ where: { order } });
    await t.prisma.commerceOrderEvent.deleteMany({ where: { order } });
    await t.prisma.commerceOrder.deleteMany({ where: order });
    await t.prisma.commerceCheckout.deleteMany({ where: { id: { in: checkouts } } });
    await t.prisma.user.deleteMany({ where: { email: { in: users } } });
  } finally { await t.close(); }
});

async function orders(paid: boolean) {
  const checkout = await t.prisma.commerceCheckout.create({ data: { buyerId, requestKey: randomUUID(), fingerprint: 'fixture', cartRevision: 0,
    orders: { create: vendors.map((vendorId) => ({ buyerId, vendorId, currency: 'TRY', subtotalMinor: 1000n })) },
  }, include: { orders: true } });
  checkouts.push(checkout.id);
  if (paid) {
    await t.prisma.$transaction(async (tx) => {
      for (const order of checkout.orders) await transitionOrder(tx, order.id, 0, { state: 'PAID_HELD', source: 'PROVIDER', reason: 'fixture-payment' });
    });
  }
  return vendors.map((vendorId) => checkout.orders.find((order) => order.vendorId === vendorId)!.id);
}

function submit(id: string, authToken = owner, key = randomUUID(), tracking = 'FIX-12345', revision = '1') {
  return t.http().post(vendorRoute(id)).set(bearer(authToken)).set('Idempotency-Key', key).field('trackingNumber', tracking).field('revision', revision);
}

it('rejects unauthorized, unpaid and stale writes without persisting shipment evidence', async () => {
  const [id] = await orders(false);
  await t.http().post(vendorRoute(id!)).expect(401);
  await submit(id!, secondOwner).attach('photos', image, 'fixture.jpg').expect(404);
  await submit(id!, member).attach('photos', image, 'fixture.jpg').expect(403);
  await submit(id!, buyer).attach('photos', image, 'fixture.jpg').expect(403);
  await submit(id!, owner, randomUUID(), 'FIX-12345', '0').attach('photos', image, 'fixture.jpg').expect(409);
  const [paid] = await orders(true);
  await submit(paid!, owner, randomUUID(), 'FIX-12345', '0').attach('photos', image, 'fixture.jpg').expect(409);
  expect(await t.prisma.commerceShipment.count({ where: { orderId: { in: [id!, paid!] } } })).toBe(0);
});

it('requires valid bounded photo evidence and a tracking number', async () => {
  const [id] = await orders(true);
  await submit(id!).expect(400);
  await submit(id!, owner, randomUUID(), 'https://example.test').attach('photos', image, 'fixture.jpg').expect(400);
  await submit(id!).attach('photos', Buffer.from('<svg/>'), 'fixture.jpg').expect(400);
  await submit(id!).attach('photos', Buffer.alloc(3 * 1024 * 1024 + 1), 'oversize.jpg').expect(413);
  expect(await t.prisma.commerceShipment.count({ where: { orderId: id } })).toBe(0);
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id } })).toMatchObject({ state: 'PAID_HELD', stateRevision: 1 });
});

it('atomically records shipment once and scopes metadata and cleaned photos to the order participants', async () => {
  const [id, sibling] = await orders(true);
  const key = randomUUID();
  const send = () => submit(id!, owner, key).attach('photos', image, 'do-not-persist.jpg');
  const results = await Promise.all([send().expect(201), send().expect(201)]);
  expect(results[0]!.body).toEqual(results[1]!.body);
  const receipt = results[0]!.body;
  expect(receipt).toEqual({ orderId: id, trackingNumber: 'FIX-12345', shippedAt: expect.any(String), photos: [{ id: expect.any(String) }] });
  const photoId = receipt.photos[0].id;
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id } })).toMatchObject({ state: 'SHIPPED', stateRevision: 2 });
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling } })).toMatchObject({ state: 'PAID_HELD', stateRevision: 1 });
  expect(await t.prisma.commerceOrderEvent.count({ where: { orderId: id, source: 'VENDOR', state: 'SHIPPED' } })).toBe(1);

  await t.http().get(buyerRoute(id!)).set(bearer(otherBuyer)).expect(404);
  await t.http().get(vendorRoute(id!)).set(bearer(secondOwner)).expect(404);
  await t.http().get(buyerRoute(id!)).set(bearer(buyer)).expect('Cache-Control', 'private, no-store').expect(200, receipt);
  await t.http().get(vendorRoute(id!)).set(bearer(owner)).expect(200, receipt);
  await t.http().get(`${buyerRoute(sibling!)}/photos/${photoId}`).set(bearer(buyer)).expect(404);
  await t.http().get(`${buyerRoute(id!)}/photos/${photoId}`).set(bearer(otherBuyer)).expect(404);
  const photo = await t.http().get(`${buyerRoute(id!)}/photos/${photoId}`).set(bearer(buyer))
    .expect('Content-Type', 'image/jpeg').expect('Cache-Control', 'private, no-store').expect('X-Content-Type-Options', 'nosniff').expect(200);
  expect(await sharp(photo.body).metadata()).toMatchObject({ format: 'jpeg', width: 12, height: 24 });
  expect((await sharp(photo.body).metadata()).exif).toBeUndefined();
  await submit(id!, owner, key, 'OTHER-456').attach('photos', image, 'fixture.jpg').expect(409);
  await t.prisma.$transaction((tx) => transitionOrder(tx, id!, 2, { state: 'DELIVERED', source: 'PROVIDER', reason: 'fixture-delivery' }));
  await send().expect(201, receipt);
});

const confirmRoute = (id: string) => `/api/v1/commerce/orders/${id}/confirm-delivery`;

function confirm(id: string, revision = 2, authToken = buyer) {
  return t.http().post(confirmRoute(id)).set(bearer(authToken)).send({ revision });
}

it('rejects unrelated, unshipped, disputed, and stale confirmations', async () => {
  const [unpaid] = await orders(false);
  await confirm(unpaid!, 0).expect(409);
  const [id, sibling] = await orders(true);
  await t.http().post(confirmRoute(id!)).send({ revision: 1 }).expect(401);
  await confirm(id!, 1, owner).expect(403);
  await confirm(id!, 1, otherBuyer).expect(404);
  await confirm(id!, 1).expect(409);
  await t.http().post(confirmRoute(id!)).set(bearer(buyer)).send({ revision: '1' }).expect(400);
  await t.http().post(confirmRoute(id!)).set(bearer(buyer)).send({}).expect(400);
  await submit(id!).attach('photos', image, 'fixture.jpg').expect(201);
  await confirm(id!, 1).expect(409);
  await t.prisma.$transaction(async (tx) => {
    await transitionOrder(tx, id!, 2, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' });
    await transitionOrder(tx, sibling!, 1, { state: 'SHIPPED', source: 'VENDOR', reason: 'fixture-without-shipment' });
  });
  await confirm(id!, 3).expect(409);
  await confirm(sibling!, 2).expect(409);
  expect(await t.prisma.commerceOrderEvent.count({ where: { orderId: { in: [id!, sibling!] }, state: 'CONFIRMED' } })).toBe(0);
});

it('records buyer receipt and confirmation once and returns the original receipt after a later dispute', async () => {
  const [id, sibling] = await orders(true);
  await submit(id!).attach('photos', image, 'fixture.jpg').expect(201);
  const checkout = await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id } });
  const readCheckout = () => t.http().get(`/api/v1/commerce/checkouts/${checkout.checkoutId}`).set(bearer(buyer)).expect(200);
  expect((await readCheckout()).body.orders).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, state: 'SHIPPED', stateRevision: 2, canConfirmDelivery: true }),
    expect.objectContaining({ id: sibling, state: 'PAID_HELD', stateRevision: 1, canConfirmDelivery: false }),
  ]));

  const [first, repeated] = await Promise.all([
    confirm(id!).expect('Cache-Control', 'private, no-store').expect(200),
    confirm(id!).expect(200),
  ]);
  expect(first.body).toEqual({ orderId: id, confirmedAt: expect.any(String), confirmedRevision: 4 });
  expect(repeated.body).toEqual(first.body);
  expect((await readCheckout()).body.orders).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, state: 'CONFIRMED', stateRevision: 4, canConfirmDelivery: false }),
    expect.objectContaining({ id: sibling, state: 'PAID_HELD', stateRevision: 1, canConfirmDelivery: false }),
  ]));
  expect(await t.prisma.commerceOrderEvent.findMany({ where: { orderId: id, source: 'BUYER' }, orderBy: { sequence: 'asc' } })).toMatchObject([
    { sequence: 3, state: 'DELIVERED', reason: 'buyer-reported-receipt' },
    { sequence: 4, state: 'CONFIRMED', reason: 'buyer-confirmed-from-shipped' },
  ]);
  await confirm(id!, 3).expect(409);
  await t.prisma.$transaction((tx) => transitionOrder(tx, id!, 4, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' }));
  await confirm(id!).expect(200, first.body);
  await confirm(id!, 5).expect(409);
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id } })).toMatchObject({ state: 'DISPUTED', stateRevision: 5 });
});

it('adds only the buyer confirmation when delivery is already recorded', async () => {
  const [id] = await orders(true);
  await submit(id!).attach('photos', image, 'fixture.jpg').expect(201);
  await t.prisma.$transaction((tx) => transitionOrder(tx, id!, 2, { state: 'DELIVERED', source: 'PROVIDER', reason: 'fixture-delivery' }));
  const original = await confirm(id!, 3).expect(200);
  await confirm(id!, 3).expect(200, original.body);
  await confirm(id!, 2).expect(409);
  expect(await t.prisma.commerceOrderEvent.findMany({
    where: { orderId: id, state: { in: ['DELIVERED', 'CONFIRMED'] } }, orderBy: { sequence: 'asc' },
  })).toMatchObject([
    { sequence: 3, state: 'DELIVERED', source: 'PROVIDER' },
    { sequence: 4, state: 'CONFIRMED', source: 'BUYER', reason: 'buyer-confirmed-from-delivered' },
  ]);
});

const hourMs = 60 * 60_000;
const delayMinutes = 10 * 60_000;

async function delivered(id: string, verifiedAt: Date, options: {
  seller?: string; source?: 'PROVIDER' | 'VENDOR'; reason?: string;
} = {}) {
  const { seller = owner, source = 'PROVIDER', reason = VERIFIED_CARRIER_DELIVERY_REASON } = options;
  await submit(id, seller).attach('photos', image, 'fixture.jpg').expect(201);
  await t.prisma.$transaction(async (tx) => {
    const event = await transitionOrder(tx, id, 2, { state: 'DELIVERED', source, reason });
    await tx.commerceShipment.update({ where: { orderId: id }, data: { shippedAt: new Date(verifiedAt.getTime() - hourMs) } });
    await tx.commerceOrderEvent.update({ where: { orderId_sequence: { orderId: id, sequence: event.sequence } }, data: { createdAt: verifiedAt } });
  });
}

it('auto-confirms only elapsed, currently verified carrier deliveries and is disabled by default', async () => {
  const [due, dispatchOnly] = await orders(true);
  const [early, vendorOnly] = await orders(true);
  const [restored, disputed] = await orders(true);
  const [unverified, missingShipment] = await orders(true);
  const [invalidChronology] = await orders(true);
  const now = Date.now();
  const expired = new Date(now - hourMs - delayMinutes);
  const notYetDue = new Date(now - hourMs + delayMinutes);
  await delivered(due!, expired);
  await submit(dispatchOnly!, secondOwner).attach('photos', image, 'fixture.jpg').expect(201);
  await delivered(early!, notYetDue);
  await delivered(vendorOnly!, expired, { seller: secondOwner, source: 'VENDOR' });
  await delivered(restored!, expired);
  await delivered(disputed!, expired, { seller: secondOwner });
  await delivered(unverified!, expired, { reason: 'unverified-external-claim' });
  await delivered(invalidChronology!, expired);
  await t.prisma.$transaction(async (tx) => {
    await tx.commerceShipment.update({ where: { orderId: invalidChronology }, data: { shippedAt: notYetDue } });
    await transitionOrder(tx, restored!, 3, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' });
    await transitionOrder(tx, restored!, 4, { state: 'RESTORE_AFTER_DISPUTE', source: 'ADMIN', reason: 'fixture-resolution' });
    await transitionOrder(tx, disputed!, 3, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' });
    await transitionOrder(tx, missingShipment!, 1, { state: 'SHIPPED', source: 'VENDOR', reason: 'fixture-without-shipment' });
    await transitionOrder(tx, missingShipment!, 2, { state: 'DELIVERED', source: 'PROVIDER', reason: VERIFIED_CARRIER_DELIVERY_REASON });
    await tx.commerceOrderEvent.update({ where: { orderId_sequence: { orderId: missingShipment!, sequence: 3 } }, data: { createdAt: expired } });
  });

  const config = t.app.get(AppConfigService);
  const worker = t.app.get(DeliveryAutoConfirmationWorker);
  expect(config.commerceAutoConfirmHours).toBe(0);
  await worker.tick();
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: due } })).toMatchObject({ state: 'DELIVERED', stateRevision: 3 });

  const setting = vi.spyOn(config, 'commerceAutoConfirmHours', 'get').mockReturnValue(1);
  try { await Promise.all([worker.tick(), new DeliveryAutoConfirmationWorker(t.prisma, config).tick()]); }
  finally { setting.mockRestore(); }
  const fixtures = [due!, dispatchOnly!, early!, vendorOnly!, restored!, disputed!, unverified!, missingShipment!, invalidChronology!];
  const state = await t.prisma.commerceOrder.findMany({ where: { id: { in: fixtures } }, select: { id: true, state: true } });
  expect(new Map(state.map(({ id, state }) => [id, state]))).toEqual(new Map([
    [due, 'CONFIRMED'], [dispatchOnly, 'SHIPPED'], [early, 'DELIVERED'], [vendorOnly, 'DELIVERED'],
    [restored, 'DELIVERED'], [disputed, 'DISPUTED'], [unverified, 'DELIVERED'], [missingShipment, 'DELIVERED'], [invalidChronology, 'DELIVERED'],
  ]));
  expect(await t.prisma.commerceOrderEvent.findMany({ where: { orderId: { in: fixtures }, state: 'CONFIRMED' } })).toMatchObject([
    { orderId: due, source: 'SYSTEM', sequence: 4, reason: 'verified-delivery-timeout' },
  ]);
  await t.prisma.$transaction((tx) => transitionOrder(tx, due!, 4, { state: 'DISPUTED', source: 'BUYER', reason: 'fixture-dispute' }));
});

it('serializes an automatic confirmation with the buyer action', async () => {
  const [id] = await orders(true);
  await delivered(id!, new Date(Date.now() - hourMs - delayMinutes));
  const config = t.app.get(AppConfigService);
  const setting = vi.spyOn(config, 'commerceAutoConfirmHours', 'get').mockReturnValue(1);
  try {
    const [response] = await Promise.all([confirm(id!, 3), t.app.get(DeliveryAutoConfirmationWorker).tick()]);
    expect([200, 409]).toContain(response.status);
    const events = await t.prisma.commerceOrderEvent.findMany({ where: { orderId: id, state: 'CONFIRMED' } });
    expect(events).toMatchObject([{ orderId: id, source: response.status === 200 ? 'BUYER' : 'SYSTEM', sequence: 4 }]);
  } finally { setting.mockRestore(); }
});

const claimRoute = (id: string) => `/api/v1/commerce/orders/${id}/claims`;
const vendorClaim = (id: string) => `/api/v1/vendor/commerce/orders/${id}/claims/open`;
function claim(id: string, revision: number, kind: string, key = randomUUID(), token = buyer) {
  return t.http().post(claimRoute(id)).set(bearer(token)).set('Idempotency-Key', key).send({ revision, kind });
}

it('opens one private dispute, keeps mixed orders independent, and returns the original receipt on replay', async () => {
  const [id, sibling] = await orders(true) as [string, string];
  await submit(id).attach('photos', image, 'fixture.jpg').expect(201);
  const key = randomUUID();
  await claim(id, 2, 'DAMAGE', key, otherBuyer).expect(404);
  await claim(id, 2, 'DAMAGE', key, owner).expect(403);
  await claim(id, 1, 'DAMAGE', key).expect(409);
  const send = () => claim(id, 2, 'DAMAGE', key);
  const [response, repeat] = await Promise.all([send().expect('Cache-Control', 'private, no-store').expect(201), send().expect(201)]);
  expect(response.body).toEqual({ id: expect.any(String), orderId: id, kind: 'DAMAGE', openedAt: expect.any(String), openedRevision: 3, disputeRevision: 3 });
  expect(repeat.body).toEqual(response.body);
  await claim(id, 2, 'WITHDRAWAL', key).expect(409).expect((result) => expect(result.body.code).toBe('COMMERCE_CLAIM_REPLAY_CONFLICT'));
  await claim(id, 3, 'WITHDRAWAL').expect(409).expect((result) => expect(result.body.code).toBe('COMMERCE_CLAIM_ALREADY_OPEN'));
  await t.http().get(`${claimRoute(id)}/open`).set(bearer(buyer)).expect(200, response.body);
  await t.http().get(`${claimRoute(id)}/open`).set(bearer(otherBuyer)).expect(404);
  await t.http().get(vendorClaim(id)).set(bearer(secondOwner)).expect(404);
  await t.http().get(vendorClaim(id)).set(bearer(member)).expect(403);
  await t.http().get(vendorClaim(id)).set(bearer(owner)).expect('Cache-Control', 'private, no-store').expect(200, response.body);
  await t.http().get(`${claimRoute(sibling)}/open`).set(bearer(buyer)).expect(404);
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: sibling } })).toMatchObject({ state: 'PAID_HELD', stateRevision: 1 });
  expect(await t.prisma.commerceOrderEvent.count({ where: { orderId: id, reason: 'buyer-claim-opened' } })).toBe(1);
  await t.prisma.$transaction((tx) => transitionOrder(tx, id, 3, { state: 'REFUNDED', source: 'PROVIDER', reason: 'fixture-refund' }));
  await send().expect(201, response.body);
  await t.http().get(`${claimRoute(id)}/open`).set(bearer(buyer)).expect(200, response.body);
});

it('validates intake eligibility and records one post-refund damage case without changing the money state', async () => {
  const [unpaid] = await orders(false) as [string, string];
  await claim(unpaid, 0, 'WITHDRAWAL').expect(409);
  await claim(unpaid, 0, 'UNKNOWN').expect(400);
  const [id, unshipped] = await orders(true) as [string, string];
  await claim(unshipped, 1, 'DAMAGE').expect(409);
  await submit(id).attach('photos', image, 'fixture.jpg').expect(201);
  await t.prisma.$transaction((tx) => transitionOrder(tx, id, 2, { state: 'REFUNDED', source: 'PROVIDER', reason: 'fixture-refund' }));
  const read = () => t.http().get(`/api/v1/commerce/orders/${id}`).set(bearer(buyer)).expect(200);
  expect((await read()).body).toMatchObject({ hasOpenClaim: false, eligibleClaimKinds: ['DAMAGE'] });
  await claim(id, 3, 'WITHDRAWAL').expect(409);
  const responses = await Promise.all([claim(id, 3, 'DAMAGE'), claim(id, 3, 'DAMAGE')]);
  expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(responses.find(({ status }) => status === 201)?.body).toMatchObject({ kind: 'DAMAGE', openedRevision: 3, disputeRevision: null });
  expect((await read()).body).toMatchObject({ hasOpenClaim: true, eligibleClaimKinds: [], state: 'REFUNDED', stateRevision: 3 });
  expect(await t.prisma.commerceOrderEvent.count({ where: { orderId: id, state: 'DISPUTED' } })).toBe(0);
});

it('stores private, side-specific claim photo batches with exact replay and independently bounded slots', async () => {
  const [orderId, sibling] = await orders(true) as [string, string];
  const opened = await claim(orderId, 1, 'WITHDRAWAL').expect(201);
  const another = await claim(sibling, 1, 'NOT_RECEIVED').expect(201);
  const claimId = opened.body.id as string;
  const path = `${claimRoute(orderId)}/${claimId}/evidence`;
  const otherPath = `${claimRoute(sibling)}/${another.body.id}/evidence`;
  const vendorPath = path.replace('/api/v1/', '/api/v1/vendor/');
  const key = randomUUID();
  const send = (endpoint: string, token: string, requestKey = key) => t.http().post(endpoint).set(bearer(token)).set('Idempotency-Key', requestKey);
  await send(path, otherBuyer).attach('photos', image, 'fixture.jpg').expect(404);
  await send(vendorPath, secondOwner).attach('photos', image, 'fixture.jpg').expect(404);
  await send(vendorPath, member).attach('photos', image, 'fixture.jpg').expect(403);
  await send(path, buyer).attach('photos', Buffer.from('<svg/>'), 'fake.jpg').expect(400);
  await send(path, buyer).field('unexpected', 'value').attach('photos', image, 'fixture.jpg').expect(400);

  const upload = () => send(path, buyer).attach('photos', image, 'private-label.jpg').expect('Cache-Control', 'private, no-store').expect(201);
  const [first, repeat] = await Promise.all([upload(), upload()]);
  expect(first.body).toEqual({ id: expect.any(String), side: 'BUYER', createdAt: expect.any(String), photos: [{ id: expect.any(String) }] });
  expect(repeat.body).toEqual(first.body);
  const photoId = first.body.photos[0].id;
  await send(path, buyer).attach('photos', Buffer.from('different'), 'fixture.jpg').expect(409);
  const ownVendor = await send(vendorPath, owner).attach('photos', image, 'fixture.jpg').expect(201);
  expect(ownVendor.body.side).toBe('VENDOR');
  expect(ownVendor.body.id).not.toBe(first.body.id);
  const lastSlots = await Promise.all([
    send(path, buyer, randomUUID()).attach('photos', image, 'fixture.jpg'),
    send(path, buyer, randomUUID()).attach('photos', image, 'fixture.jpg'),
  ]);
  expect(lastSlots.map(({ status }) => status).sort()).toEqual([201, 409]);
  await t.http().get(path).set(bearer(buyer)).expect(200).expect(({ body }) => expect(body).toMatchObject({ claimId, canUpload: false }));
  await t.http().get(vendorPath).set(bearer(owner)).expect(200).expect(({ body }) => expect(body).toMatchObject({ claimId, canUpload: true }));
  await t.http().get(`${path}/photos/${photoId}`).set(bearer(otherBuyer)).expect(404);
  await t.http().get(`${otherPath}/photos/${photoId}`).set(bearer(buyer)).expect(404);
  await t.http().get(path.replace(claimId, another.body.id)).set(bearer(buyer)).expect(404);
  const photo = await t.http().get(`${vendorPath}/photos/${photoId}`).set(bearer(owner))
    .expect('Content-Type', 'image/jpeg').expect('Cache-Control', 'private, no-store').expect('X-Content-Type-Options', 'nosniff').expect(200);
  expect(await sharp(photo.body).metadata()).toMatchObject({ format: 'jpeg', width: 12, height: 24 });
  expect((await sharp(photo.body).metadata()).exif).toBeUndefined();
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ state: 'DISPUTED', stateRevision: 2 });
});

it('keeps saved evidence readable after closure and restricts a suspended seller to reads', async () => {
  const [orderId] = await orders(true) as [string, string];
  const opened = await claim(orderId, 1, 'WITHDRAWAL').expect(201);
  const claimId = opened.body.id as string;
  const path = `${claimRoute(orderId)}/${claimId}/evidence`;
  const vendorPath = path.replace('/api/v1/', '/api/v1/vendor/');
  const key = randomUUID();
  const send = (endpoint: string, token: string, requestKey = key) => t.http().post(endpoint).set(bearer(token))
    .set('Idempotency-Key', requestKey).attach('photos', image, 'fixture.jpg');
  const initial = await send(path, buyer).expect(201);
  await send(vendorPath, owner).expect(201);
  await t.prisma.vendorProfile.update({ where: { id: vendors[0] }, data: { status: 'SUSPENDED' } });
  try {
    await t.http().get(vendorPath).set(bearer(owner)).expect(200).expect(({ body }) => expect(body.canUpload).toBe(false));
    await t.http().get(`${vendorPath}/photos/${initial.body.photos[0].id}`).set(bearer(owner)).expect(200);
    await send(vendorPath, owner).expect(403);
  } finally {
    await t.prisma.vendorProfile.update({ where: { id: vendors[0] }, data: { status: 'APPROVED' } });
  }
  await t.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${orderId} FOR UPDATE`;
    await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
  });
  await send(path, buyer).expect(201, initial.body);
  await send(path, buyer, randomUUID()).expect(409).expect(({ body }) => expect(body.code).toBe('COMMERCE_CLAIM_CLOSED'));
  await t.http().get(path).set(bearer(buyer)).expect(200).expect(({ body }) => expect(body).toMatchObject({ claimId, canUpload: false }));
});

it('rechecks the current uploader and claim state after photo decoding begins', async () => {
  const [orderId] = await orders(true) as [string, string];
  const { body } = await claim(orderId, 1, 'WITHDRAWAL').expect(201);
  const claimId = body.id as string;
  const path = `${claimRoute(orderId)}/${claimId}/evidence`;
  const send = () => t.http().post(path).set(bearer(buyer)).set('Idempotency-Key', randomUUID()).attach('photos', image, 'fixture.jpg');
  const decode = frameDecoder.run.bind(frameDecoder);
  const mocked = vi.spyOn(frameDecoder, 'run').mockImplementationOnce(async (job) => {
    await t.prisma.user.update({ where: { id: buyerId }, data: { status: 'SUSPENDED' } });
    return decode(job);
  });
  try {
    await send().expect(403).expect(({ body: error }) => expect(error.code).toBe('ACCOUNT_SUSPENDED'));
  } finally {
    mocked.mockRestore();
    await t.prisma.user.update({ where: { id: buyerId }, data: { status: 'ACTIVE' } });
  }
  const closing = vi.spyOn(frameDecoder, 'run').mockImplementationOnce(async (job) => {
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${orderId} FOR UPDATE`;
      await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
    });
    return decode(job);
  });
  try {
    await send().expect(409).expect(({ body: error }) => expect(error.code).toBe('COMMERCE_CLAIM_CLOSED'));
  } finally { closing.mockRestore(); }
  expect(await t.prisma.commerceClaimEvidence.count({ where: { claimId } })).toBe(0);
});

function inspectionRoutes(orderId: string, claimId: string) {
  const path = `${claimRoute(orderId)}/${claimId}`;
  const vendor = path.replace('/api/v1/', '/api/v1/vendor/');
  return {
    record: (key = randomUUID(), token = owner) => t.http().post(`${vendor}/inspection`).set(bearer(token)).set('Idempotency-Key', key),
    read: (token = buyer) => t.http().get(`${path}/inspection`).set(bearer(token)),
    readVendor: (token = owner) => t.http().get(`${vendor}/inspection`).set(bearer(token)),
    evidence: (side: 'BUYER' | 'VENDOR') => t.http().post(`${side === 'BUYER' ? path : vendor}/evidence`)
      .set(bearer(side === 'BUYER' ? buyer : owner)).set('Idempotency-Key', randomUUID()).attach('photos', image, 'fixture.jpg').expect(201),
  };
}

const observation = { received: true, outcome: 'DAMAGED' };

async function closeClaim(orderId: string, claimId: string) {
  await t.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM commerce_orders WHERE id = ${orderId} FOR UPDATE`;
    await tx.commerceOrderClaim.update({ where: { id: claimId }, data: { closedAt: new Date() } });
  });
}

it('requires both parties’ evidence and records one private inspection with immutable exact replay', async () => {
  const [orderId, sibling] = await orders(true) as [string, string];
  await submit(orderId).attach('photos', image, 'fixture.jpg').expect(201);
  const { body: { id: claimId } } = await claim(orderId, 2, 'DAMAGE').expect(201);
  const { body: { id: otherClaim } } = await claim(sibling, 1, 'WITHDRAWAL').expect(201);
  const { record, read, readVendor, evidence } = inspectionRoutes(orderId, claimId);
  const key = randomUUID();
  await read(otherBuyer).expect(404);
  await readVendor(secondOwner).expect(404);
  await readVendor(member).expect(403);
  await inspectionRoutes(orderId, otherClaim).record().send(observation).expect(404);
  await record(key, secondOwner).send(observation).expect(404);
  await record(key, buyer).send(observation).expect(403);
  await record(key).send({ ...observation, received: 'true' }).expect(400);
  await record(key).send({ outcome: 'DAMAGED' }).expect(400);
  await record(key).send({ ...observation, outcome: 'UNKNOWN' }).expect(400);
  await record(key).send({ ...observation, refundMinor: 0 }).expect(400);
  await readVendor().expect(200, { inspection: null, canRecord: false });
  await record(key).send(observation).expect(409);
  await evidence('VENDOR');
  await readVendor().expect(200, { inspection: null, canRecord: false });
  await record(key).send(observation).expect(409);
  await evidence('BUYER');
  await readVendor().expect(200, { inspection: null, canRecord: true });
  await read().expect(200, { inspection: null, canRecord: false });

  const write = () => record(key).send(observation).expect('Cache-Control', 'private, no-store').expect(201);
  const [saved, replay] = await Promise.all([write(), write()]);
  expect(saved.body).toEqual({ claimId, recordedAt: expect.any(String), outcome: 'DAMAGED' });
  expect(replay.body).toEqual(saved.body);
  await record().send(observation).expect(409);
  await record(key).send({ ...observation, outcome: 'INCOMPLETE' }).expect(409);
  await closeClaim(orderId, claimId);
  await write();
  const expected = { inspection: saved.body, canRecord: false };
  await read().expect('Cache-Control', 'private, no-store').expect(200, expected);
  await t.prisma.vendorProfile.update({ where: { id: vendors[0] }, data: { status: 'SUSPENDED' } });
  try {
    await readVendor().expect(200, expected);
    await record(key).send(observation).expect(403);
  } finally {
    await t.prisma.vendorProfile.update({ where: { id: vendors[0] }, data: { status: 'APPROVED' } });
  }
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ state: 'DISPUTED', stateRevision: 3 });
});

it('denies ineligible inspections and leaves an already refunded order unchanged', async () => {
  const [unshipped] = await orders(true) as [string, string];
  const [nonReceipt] = await orders(true) as [string, string];
  const [refunded] = await orders(true) as [string, string];
  for (const id of [nonReceipt, refunded]) await submit(id).attach('photos', image, 'fixture.jpg').expect(201);
  await t.prisma.$transaction((tx) => transitionOrder(tx, refunded, 2, { state: 'REFUNDED', source: 'PROVIDER', reason: 'fixture-refund' }));
  const cases = [[unshipped, 1, 'WITHDRAWAL'], [nonReceipt, 2, 'NOT_RECEIVED'], [refunded, 3, 'DAMAGE']] as const;
  for (const [id, revision, reason] of cases) {
    const { body } = await claim(id, revision, reason).expect(201);
    const routes = inspectionRoutes(id, body.id);
    await routes.evidence('BUYER');
    await routes.evidence('VENDOR');
    await routes.readVendor().expect(200, { canRecord: id === refunded, inspection: null });
    await routes.record().send(observation).expect(id === refunded ? 201 : 409);
  }
  expect(await t.prisma.commerceOrder.findUniqueOrThrow({ where: { id: refunded } })).toMatchObject({ state: 'REFUNDED', stateRevision: 3 });
});

it('serializes inspection recording with claim closure', async () => {
  const [orderId] = await orders(true) as [string, string];
  await submit(orderId).attach('photos', image, 'fixture.jpg').expect(201);
  const { body: { id: claimId } } = await claim(orderId, 2, 'WITHDRAWAL').expect(201);
  const { record, evidence, readVendor } = inspectionRoutes(orderId, claimId);
  await evidence('BUYER');
  await evidence('VENDOR');
  const [response] = await Promise.all([record().send(observation), closeClaim(orderId, claimId)]);
  expect([201, 409]).toContain(response.status);
  await record().send(observation).expect(409);
  await readVendor().expect(200, { canRecord: false, inspection: response.status === 201 ? response.body : null });
});
