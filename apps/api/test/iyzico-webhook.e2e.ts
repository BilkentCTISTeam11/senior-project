import { createHmac, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { MARKETPLACE_PAYMENT, PaymentVault } from '../src/commerce/payments/payment-runtime';
import { createTestApp, type TestApp } from './helpers/app';

const sandbox = vi.hoisted(() => {
  const auth = { account: 'e2e-hpp-notifications', secret: 'sandbox-hpp-fixture', payloadKey: Buffer.alloc(32, 16) };
  Object.assign(process.env, {
    COMMERCE_ENABLED: 'on', RATE_LIMIT_ENABLED: 'false', STEP_UP: 'enforce', WEB_PUBLIC_URL: 'http://localhost:5358',
    IYZICO_SANDBOX_ENABLED: 'on', IYZICO_SANDBOX_CHECKOUT_READY: 'off', IYZICO_SANDBOX_ACCOUNT_ID: auth.account,
    IYZICO_SANDBOX_SECRET_KEY: auth.secret, IYZICO_SANDBOX_API_KEY: 'sandbox-fixture-key',
    IYZICO_SANDBOX_CALLBACK_ORIGIN: 'https://s8.example.test', IYZICO_SANDBOX_PAYLOAD_KEY: auth.payloadKey.toString('base64url'),
  });
  return auth;
});

const path = '/api/v1/commerce/iyzico/webhook';
const paymentId = '9007199254740993';
const eventType = 'CHECKOUT_FORM_AUTH';
const vault = new PaymentVault(sandbox.payloadKey);
const known = { conversationId: randomUUID(), token: randomUUID() };
const unknown = { conversationId: randomUUID(), token: randomUUID() };
const fetchGuard = vi.fn(() => { throw new Error('Unexpected provider request'); });
let app: TestApp;
let checkoutId: string;

function sign(status: string, { conversationId, token } = known, metadata: object = {}) {
  const body = `{"iyziEventType":"${eventType}","iyziPaymentId":${paymentId},"token":"${token}","paymentConversationId":"${conversationId}","status":"${status}"${Object.keys(metadata).length ? ',' + JSON.stringify(metadata).slice(1, -1) : ''}}`;
  const signature = createHmac('sha256', sandbox.secret)
    .update(sandbox.secret + eventType + paymentId + token + conversationId + status).digest('hex');
  return { body, signature };
}

function send({ body, signature }: ReturnType<typeof sign>, url = path) {
  return app.http().post(url).type('json').set('X-IYZ-SIGNATURE-V3', signature).send(body);
}

beforeAll(async () => {
  vi.stubGlobal('fetch', fetchGuard);
  app = await createTestApp();
  const checkout = await app.prisma.commerceCheckout.create({ data: {
    requestKey: randomUUID(), fingerprint: 'fixture', cartRevision: 1,
    orders: { create: { currency: 'TRY', subtotalMinor: 1999n } },
    paymentAttempts: { create: {
      accountId: sandbox.account, conversationId: known.conversationId, idempotencyKey: randomUUID(),
      fingerprint: vault.digest('checkout', sandbox.account, 'fixture'),
      state: 'DISPATCHING',
    } },
  } });
  checkoutId = checkout.id;
});

afterAll(async () => {
  try {
    if (!app) return;
    await app.prisma.commercePaymentNotification.deleteMany({ where: { accountId: sandbox.account } });
    if (checkoutId) {
      await app.prisma.commercePaymentAttempt.deleteMany({ where: { checkoutId } });
      await app.prisma.commerceOrder.deleteMany({ where: { checkoutId } });
      await app.prisma.commerceCheckout.delete({ where: { id: checkoutId } });
    }
    expect(fetchGuard).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    if (app) await app.close();
  }
});

it('refuses missing or altered signatures, unsupported fields and media, and oversized notification bodies', async () => {
  const event = sign('SUCCESS');
  const invalid = { statusCode: 401, code: 'COMMERCE_WEBHOOK_INVALID', message: 'Invalid payment notification.' };
  await app.http().post(path).type('json').send(event.body).expect(401, invalid);
  await send({ ...event, body: event.body.replace('SUCCESS', 'FAILURE') }).expect(401, invalid);
  await send({ ...event, body: event.body.replace(eventType, 'BANK_TRANSFER_AUTH') }).expect(401, invalid);
  await send({ ...event, body: '{' }).expect(401, invalid);
  await send(sign('SUCCESS', known, { extra: 'discarded-field' })).expect(401, invalid);
  await send({ ...event, body: event.body + ' '.repeat(16 * 1024) }, path + '/').expect(413);
  await app.http().post(path).type('form').send('token=fixture').expect(415);
  await app.http().post(path).type('json').set('Content-Encoding', 'gzip').send(gzipSync(event.body)).expect(415);
  expect(await app.prisma.commercePaymentNotification.count({ where: { accountId: sandbox.account } })).toBe(0);
});

it('deduplicates authenticated deliveries atomically, preserves exact IDs, and keeps payment state unchanged', async () => {
  const event = sign('SUCCESS');
  const replay = sign('SUCCESS', known, { iyziEventTime: 123, merchantId: 'unsigned-merchant', iyziReferenceCode: 'unsigned-reference' });
  await Promise.all([send(event).expect(204), send(replay).expect(204), send(event).expect(204)]);
  await send(sign('INIT_THREEDS')).expect(204);
  const where = { accountId: sandbox.account, conversationId: known.conversationId };
  const rows = await app.prisma.commercePaymentNotification.findMany({ where });
  expect(rows.map(({ status }) => status).sort()).toEqual(['INIT_THREEDS', 'SUCCESS']);
  for (const row of rows) {
    expect(row.paymentId).toBe(paymentId);
    expect(row.tokenDigest).toBe(vault.digest('token', sandbox.account, known.token));
    expect(vault.open(['notification', sandbox.account, row.eventKey], row.sealedToken)).toBe(known.token);
    expect(JSON.stringify(row)).not.toMatch(new RegExp(`${known.token}|unsigned-merchant|unsigned-reference|${event.signature}`));
  }
  expect(await app.prisma.commercePaymentAttempt.findFirstOrThrow({ where })).toMatchObject({ state: 'DISPATCHING', tokenDigest: null });
  expect(await app.prisma.commerceOrder.findFirstOrThrow({ where: { checkoutId } })).toMatchObject({ state: 'CREATED', stateRevision: 0 });
});

it('prompts a retry on storage failure and accepts an unmatched event once across an application restart', async () => {
  const event = sign('SUCCESS', unknown);
  const insert = vi.spyOn(app.prisma.commercePaymentNotification, 'createMany').mockRejectedValueOnce(new Error('private persistence failure'));
  try {
    const reply = await send(event).expect(503);
    expect(reply.body.code).toBe('COMMERCE_WEBHOOK_STORE_UNAVAILABLE');
    expect(reply.text).not.toContain('private persistence failure');
  } finally {
    insert.mockRestore();
  }
  const where = { accountId: sandbox.account, conversationId: unknown.conversationId };
  expect(await app.prisma.commercePaymentNotification.count({ where })).toBe(0);
  await send(event).expect(204);
  await app.close();
  app = await createTestApp();
  await send(event).expect(204);
  expect(await app.prisma.commercePaymentNotification.count({ where })).toBe(1);
  expect(await app.prisma.commercePaymentAttempt.count({ where })).toBe(0);
});

it('does not acknowledge notifications while the sandbox runtime is unavailable', async () => {
  const disabled = await createTestApp([{ token: MARKETPLACE_PAYMENT, useValue: null }]);
  try {
    const event = sign('SUCCESS');
    await disabled.http().post(path).type('json').set('X-IYZ-SIGNATURE-V3', event.signature).send(event.body).expect(503);
  } finally {
    await disabled.close();
  }
});
