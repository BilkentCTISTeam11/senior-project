import { createHash, createHmac } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { IyzicoSandboxProvider, type IyzicoSandboxConfig } from './iyzico-sandbox';
import { decimal, iyzicoAuthorization, minorAmount, verifyCheckoutWebhook } from './iyzico-wire';

const apiKey = 'sandbox-fixture-api';
const secretKey = 'sandbox-fixture-secret';
const accountId = 'merchant-fixture';
const callbackOrigin = 'https://s8-callback.example.test';
const hostedOrigin = 'https://sandbox-cpp.iyzipay.com';
const conversationId = '774a48e0-3e07-4f64-b689-e4dfe2f45644';
const basketId = '33d68174-3afd-4cb7-912d-681fa1773214';
const token = '1e1b2496-ae17-4b92-a068-2182e0b8f583';
const paymentId = '9007199254740993';
const lineId = '9ea7c1d1-9453-4cb3-a2bc-c5360c7b3864';
const config: IyzicoSandboxConfig = {
  accountId, apiKey, secretKey, callbackOrigin,
  readiness: { accountId, callbackOrigin, hostedOrigins: [hostedOrigin], apiKeyFingerprint: createHash('sha256').update(apiKey).digest('hex') },
};
const address = { address: 'Provider test address', contactName: 'Test Buyer', city: 'Ankara', country: 'Turkey' };
const checkout = {
  conversationId, basketId, grossMinor: 1050n,
  buyer: {
    id: '4863b837-b9b5-4b40-9812-321915dfcf67', name: 'Test', surname: 'Buyer',
    email: 'sandbox-fixture@example.test', gsmNumber: '+905550000000', identityNumber: 'fixture',
    registrationAddress: address.address, city: address.city, country: address.country, ip: '127.0.0.1',
  },
  shippingAddress: address, billingAddress: address,
  items: [{ id: lineId, name: 'Test chair', category: 'Chairs', grossMinor: 1050n, sellerMinor: 924n, submerchantKey: 'fixture-key' }],
};
const signed = (...fields: string[]) => createHmac('sha256', secretKey).update(fields.join(':')).digest('hex');
const envelope = { status: 'success', conversationId };
const hpp = `{"iyziEventType":"CHECKOUT_FORM_AUTH","iyziPaymentId":${paymentId},"token":"${token}","paymentConversationId":"${conversationId}","status":"SUCCESS"}`;
const hppSignature = 'ded869a6484143158e137ea26ebc6cca4d1ab03a4121da0166483e4026e8885b';
const initResponse = {
  ...envelope, token, paymentPageUrl: `${hostedOrigin}/checkout?token=${token}`,
  signature: signed(conversationId, token), checkoutFormContent: 'provider HTML',
};
const reply = (data: object) => new Response(JSON.stringify(data));
const mockFetch = () => vi.fn<typeof fetch>();

afterEach(() => vi.unstubAllEnvs());

it('matches an independent request-signature vector', () => {
  const headers = iyzicoAuthorization(apiKey, secretKey, '/payment/test', '{"x":1}', 'nonce');
  expect(headers['x-iyzi-rnd']).toBe('nonce');
  expect(headers.authorization.startsWith('IYZWSv2 ')).toBe(true);
  expect(Buffer.from(headers.authorization.slice(8), 'base64').toString()).toBe(
    'apiKey:sandbox-fixture-api&randomKey:nonce&signature:252a8423486a638cbf437306e2fd987f9a05b0cd9b8a893b1a779d1f971e12e7',
  );
});

it('authenticates HPP losslessly and ignores unsigned fields for dedupe', () => {
  const event = verifyCheckoutWebhook(hpp, hppSignature, secretKey, accountId);
  expect(event).toMatchObject({ paymentId, conversationId, accountId, token, status: 'SUCCESS' });
  const modified = hpp.slice(0, -1) + ',"iyziReferenceCode":"other","merchantId":"different","iyziEventTime":2}';
  expect(verifyCheckoutWebhook(modified, hppSignature, secretKey, accountId)).toEqual(event);
  expect(verifyCheckoutWebhook(hpp, hppSignature, secretKey, 'other-account')?.eventKey).not.toBe(event?.eventKey);
  expect(verifyCheckoutWebhook(hpp.replace(paymentId, '9007199254740992'), hppSignature, secretKey, accountId)).toBeNull();
  expect(verifyCheckoutWebhook(hpp.replace('SUCCESS', 'FAILURE'), hppSignature, secretKey, accountId)).toBeNull();
  expect(verifyCheckoutWebhook(hpp.replace('CHECKOUT_FORM_AUTH', 'BANK_TRANSFER_AUTH'), hppSignature, secretKey, accountId)).toBeNull();
  expect(verifyCheckoutWebhook(hpp, undefined, secretKey, accountId)).toBeNull();
  expect(verifyCheckoutWebhook(hpp, hppSignature + 'ab', secretKey, accountId)).toBeNull();
  expect(verifyCheckoutWebhook(hpp + ' '.repeat(16 * 1024), hppSignature, secretKey, accountId)).toBeNull();
  const nextSecret = 'sandbox-rotated-secret';
  const newSignature = createHmac('sha256', nextSecret).update(nextSecret + 'CHECKOUT_FORM_AUTH' + paymentId + token + conversationId + 'SUCCESS').digest('hex');
  expect(verifyCheckoutWebhook(hpp, newSignature, nextSecret, accountId)?.eventKey).toBe(event?.eventKey);
});

it('normalizes exact provider decimals and rejects sub-kuruş charge amounts', () => {
  expect(decimal.parse('0E-8')).toBe('0');
  expect(decimal.parse('8E-8')).toBe('0.00000008');
  expect(minorAmount.parse('1050E-2')).toBe(1050n);
  expect(minorAmount.safeParse('8E-8').success).toBe(false);
  expect(decimal.safeParse('1E99').success).toBe(false);
});

it('requires sandbox credentials, an isolated callback and readiness matched to the account key before initiating checkout', async () => {
  const fetch = mockFetch();
  expect(() => new IyzicoSandboxProvider({ ...config, apiKey: 'production-key' }, fetch)).toThrow('non-production');
  expect(() => new IyzicoSandboxProvider({ ...config, callbackOrigin: 'https://partner.renoda.app' }, fetch)).toThrow('isolated');
  expect(() => new IyzicoSandboxProvider({ ...config, callbackOrigin: 'https://partner.renoda.app.' }, fetch)).toThrow('isolated');
  expect(() => new IyzicoSandboxProvider({ ...config, apiKey: 'sandbox-second-key' }, fetch)).toThrow('readiness');
  expect(() => new IyzicoSandboxProvider({ ...config, readiness: { ...config.readiness!, hostedOrigins: ['https://api.iyzipay.com'] } }, fetch)).toThrow('readiness');
  expect(await new IyzicoSandboxProvider({ ...config, readiness: undefined }, fetch).initialize(checkout)).toEqual({
    kind: 'rejected', reason: 'sandbox-not-ready',
  });
  vi.stubEnv('NODE_ENV', 'production');
  expect(() => new IyzicoSandboxProvider(config, fetch)).toThrow('non-production');
  expect(fetch).not.toHaveBeenCalled();
});

it('starts only a balanced physical-goods checkout and projects card fields and provider HTML away', async () => {
  const fetch = mockFetch().mockImplementation(async (target, options) => {
    const url = new URL(String(target));
    expect(url.href).toBe('https://sandbox-api.iyzipay.com/payment/iyzipos/checkoutform/initialize/auth/ecom');
    expect(options?.redirect).toBe('error');
    const headers = new Headers(options?.headers);
    const body = String(options?.body);
    expect(headers.get('authorization')).toBe(iyzicoAuthorization(apiKey, secretKey, url.pathname, body, headers.get('x-iyzi-rnd')!).authorization);
    const data = JSON.parse(body);
    expect(data).toMatchObject({
      price: '10.50', paidPrice: '10.50', currency: 'TRY', enabledInstallments: [1],
      callbackUrl: callbackOrigin + '/api/v1/commerce/iyzico/callback',
      basketItems: [{ id: lineId, price: '10.50', subMerchantPrice: '9.24', subMerchantKey: 'fixture-key', itemType: 'PHYSICAL' }],
    });
    expect(body).not.toMatch(/cardNumber|cvc/);
    return reply(initResponse);
  });
  const provider = new IyzicoSandboxProvider(config, fetch);
  const input = { ...checkout, buyer: { ...checkout.buyer, cardNumber: 'not-sent', cvc: 'not-sent' } };
  expect(await provider.initialize(input)).toEqual({ kind: 'ok', value: { token, hostedUrl: initResponse.paymentPageUrl } });
  expect(await provider.initialize({ ...checkout, grossMinor: 1049n })).toMatchObject({ kind: 'rejected' });
  expect(await provider.initialize({ ...checkout, items: [{ ...checkout.items[0]!, sellerMinor: 1051n }] })).toMatchObject({ kind: 'rejected' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('fails closed on invalid signatures, correlation, and deceptive hosted URLs', async () => {
  const fetch = mockFetch();
  const provider = new IyzicoSandboxProvider(config, fetch);
  for (const paymentPageUrl of ['https://sandbox-ode.iyzico.com.example.test/', 'https://user@sandbox-ode.iyzico.com/', 'http://sandbox-ode.iyzico.com/']) {
    fetch.mockResolvedValueOnce(reply({ ...initResponse, paymentPageUrl }));
    expect(await provider.initialize(checkout)).toEqual({ kind: 'unresolved', reason: 'unsafe-redirect' });
  }
  fetch.mockResolvedValueOnce(reply({ ...initResponse, signature: '0'.repeat(64) }));
  expect(await provider.initialize(checkout)).toEqual({ kind: 'unresolved', reason: 'signature' });
  fetch.mockResolvedValueOnce(reply({ ...initResponse, conversationId: basketId }));
  expect(await provider.initialize(checkout)).toEqual({ kind: 'unresolved', reason: 'correlation' });
  for (const suffix of ['', `?token=${basketId}`, `?token=${token}&token=${token}`]) {
    fetch.mockResolvedValueOnce(reply({ ...initResponse, paymentPageUrl: hostedOrigin + '/checkout' + suffix }));
    expect(await provider.initialize(checkout)).toEqual({ kind: 'unresolved', reason: 'correlation' });
  }
});

it('projects a signed Checkout Form result without rounding IDs or leaking card metadata', async () => {
  const raw = JSON.stringify({
    ...envelope, token, basketId, currency: 'TRY', paymentId: 'unsafe-number-placeholder',
    paymentStatus: 'SUCCESS', price: '10.50', paidPrice: '10.500', installment: 1, fraudStatus: 0,
    signature: signed('SUCCESS', paymentId, 'TRY', basketId, conversationId, '10.5', '10.5', token),
    binNumber: 'fixture-bin', lastFourDigits: 'fixture-last-four',
    itemTransactions: [{ itemId: lineId, paymentTransactionId: '812', transactionStatus: 0, price: '10.5', paidPrice: '10.5' }],
  }).replace('"unsafe-number-placeholder"', paymentId);
  const fetch = mockFetch().mockResolvedValueOnce(new Response(raw));
  expect(await new IyzicoSandboxProvider(config, fetch).retrieve({ token, basketId, conversationId })).toEqual({
    kind: 'ok',
    value: {
      paymentStatus: 'SUCCESS', paymentId, fraudStatus: 'review', installment: 1, priceMinor: 1050n, chargedMinor: 1050n,
      items: [{ id: lineId, transactionId: '812', status: '0', priceMinor: 1050n, chargedMinor: 1050n, sellerMinor: null, submerchantKey: null, sellerPayout: null }],
    },
  });
});

it('rejects successful replies with missing or duplicate split identities', async () => {
  const fields = {
    ...envelope, token, basketId, currency: 'TRY', paymentId, paymentStatus: 'SUCCESS', price: '10.5', paidPrice: '10.5',
    installment: 1, fraudStatus: 1, signature: signed('SUCCESS', paymentId, 'TRY', basketId, conversationId, '10.5', '10.5', token),
  };
  const line = { itemId: lineId, paymentTransactionId: '812', transactionStatus: 1, price: '10.5', paidPrice: '10.5', subMerchantPrice: '0E-8' };
  const fetch = mockFetch()
    .mockResolvedValueOnce(reply({ ...fields, itemTransactions: [] }))
    .mockResolvedValueOnce(reply({ ...fields, itemTransactions: [line, { ...line, paymentTransactionId: '813' }] }))
    .mockResolvedValueOnce(reply({ ...fields, itemTransactions: [line, { ...line, itemId: basketId }] }));
  const provider = new IyzicoSandboxProvider(config, fetch);
  for (let i = 0; i < 3; i++) {
    expect(await provider.retrieve({ token, basketId, conversationId })).toEqual({ kind: 'unresolved', reason: 'invalid-response' });
  }
});

it('reads reported 3DS and separates allocation, fee-adjusted payout and refund evidence', async () => {
  const fetch = mockFetch().mockImplementation(async (target, options) => {
    const url = new URL(String(target));
    expect(url.pathname).toBe('/v2/reporting/payment/details');
    expect(url.searchParams.get('paymentConversationId')).toBe(conversationId);
    expect(options?.method).toBe('GET');
    expect(options?.body).toBeUndefined();
    return reply({ ...envelope, payments: [{
      paymentId, paymentConversationId: conversationId, basketId, currency: 'TRY', threeDS: true, fraudStatus: 1, paymentStatus: 1,
      price: '10.50', paidPrice: '10.50', paymentRefundStatus: 'PARTIALLY_REFUNDED',
      consumerName: 'not retained', itemTransactions: [{
        paymentTransactionId: '812', transactionStatus: 1, subMerchantPrice: '9.24', subMerchantPayoutAmount: '8.99999999',
        price: '10.50', paidPrice: '10.50',
        iyziCommissionFee: '0.15', refunds: [{ refundTxId: '555', refundConversationId: conversationId, refundPrice: '1.25', refundStatus: 1,
          currencyCode: 'TRY', isAfterSettlement: false }],
      }],
    }] });
  });
  expect(await new IyzicoSandboxProvider(config, fetch).report({ conversationId })).toEqual({
    kind: 'ok', value: { payments: [{
      paymentId, basketId, paymentStatus: '1', fraudStatus: '1', threeDS: true,
      priceMinor: 1050n, chargedMinor: 1050n, refundStatus: 'PARTIALLY_REFUNDED', cancellationsObserved: false, cancellations: [],
      items: [{ transactionId: '812', status: '1', sellerMinor: 924n, sellerPayout: '8.99999999',
        priceMinor: 1050n, chargedMinor: 1050n,
        processingFee: '0.15', processingCommission: null,
        refundsObserved: true, refunds: [{ id: '555', conversationId, amountMinor: 125n, status: '1', currency: 'TRY', afterSettlement: false }] }],
    }] },
  });
});

it('preserves absent lists and invalid claim metadata without rejecting legacy report evidence', async () => {
  const fetch = mockFetch().mockResolvedValueOnce(reply({ ...envelope, payments: [{
    paymentId, paymentConversationId: conversationId, basketId, currency: 'TRY', threeDS: true, fraudStatus: 1, paymentStatus: 1, cancels: [],
    itemTransactions: [
      { paymentTransactionId: '811', transactionStatus: 1 },
      { paymentTransactionId: '812', transactionStatus: 1, refunds: [] },
      { paymentTransactionId: '813', transactionStatus: 1, refunds: [
        { refundTxId: '555', refundConversationId: conversationId, refundPrice: '1.25', refundStatus: 1, currencyCode: {}, isAfterSettlement: 'false' },
        { refundTxId: '556', refundConversationId: conversationId, refundPrice: '1.25', refundStatus: 1, currencyCode: 'USD' },
      ] },
    ],
  }] }));
  const report = await new IyzicoSandboxProvider(config, fetch).report({ conversationId });
  expect(report).toMatchObject({ kind: 'ok', value: { payments: [{ cancellationsObserved: true, items: [
    { refundsObserved: false, refunds: [] }, { refundsObserved: true, refunds: [] },
    { refundsObserved: true, refunds: [
      { currency: 'invalid', afterSettlement: 'invalid', amountMinor: 125n }, { currency: 'USD', afterSettlement: null, amountMinor: 125n },
    ] },
  ] }] } });
});

it('acknowledges provider split operations and authenticates an exact item refund', async () => {
  const fetch = mockFetch()
    .mockResolvedValueOnce(reply({ ...envelope, paymentTransactionId: '812' }))
    .mockResolvedValueOnce(reply({ ...envelope, paymentTransactionId: '811' }))
    .mockResolvedValueOnce(reply({
      ...envelope, paymentId, paymentTransactionId: '812', price: '1.2500', currency: 'TRY',
      signature: signed(paymentId, '1.25', 'TRY', conversationId),
    }));
  const provider = new IyzicoSandboxProvider(config, fetch);
  expect(await provider.approve({ conversationId, transactionId: '812' })).toEqual({ kind: 'ok', value: { transactionId: '812' } });
  expect(await provider.disapprove({ conversationId, transactionId: '812' })).toEqual({ kind: 'unresolved', reason: 'correlation' });
  expect(await provider.refund({ conversationId, paymentId, transactionId: '812', amountMinor: 125n })).toEqual({
    kind: 'ok', value: { transactionId: '812', amountMinor: 125n },
  });
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/payment/iyzipos/item/approve', '/payment/iyzipos/item/disapprove', '/payment/refund',
  ]);
});

it('uses the submerchant external reference for lookup and projects away identity and bank details', async () => {
  const fetch = mockFetch()
    .mockResolvedValueOnce(reply({ ...envelope, subMerchantKey: 'sub-key' }))
    .mockResolvedValueOnce(reply({ ...envelope, subMerchantExternalId: 'test-vendor', iban: 'private', subMerchantKey: 'sub-key' }))
    .mockResolvedValueOnce(reply({ ...envelope, subMerchantExternalId: 'other-vendor', subMerchantKey: 'sub-key' }));
  const provider = new IyzicoSandboxProvider(config, fetch);
  expect(await provider.createSubmerchant({
    conversationId, externalId: 'test-vendor', type: 'PERSONAL', name: 'Vendor', contactName: 'Test', contactSurname: 'Vendor',
    identityNumber: 'fixture', email: 'sandbox-fixture@example.test', gsmNumber: '+905550000000',
    address: 'test fixture', iban: 'TR001234567890123456789012',
  })).toEqual({ kind: 'ok', value: { submerchantKey: 'sub-key' } });
  expect(await provider.retrieveSubmerchant({ conversationId, externalId: 'test-vendor' })).toEqual({ kind: 'ok', value: { submerchantKey: 'sub-key' } });
  expect(await provider.retrieveSubmerchant({ conversationId, externalId: 'test-vendor' })).toEqual({ kind: 'unresolved', reason: 'correlation' });
});

it('returns unresolved outcomes without retrying or exposing raw provider errors', async () => {
  const fetch = mockFetch()
    .mockRejectedValueOnce(new Error('secret provider values'))
    .mockResolvedValueOnce(new Response('gateway error', { status: 502 }))
    .mockResolvedValueOnce(reply({ status: 'failure', conversationId, errorMessage: 'bank details' }))
    .mockResolvedValueOnce(new Response('x'.repeat(513 * 1024)));
  const provider = new IyzicoSandboxProvider(config, fetch);
  for (const reason of ['transport', 'http', 'provider-failure', 'invalid-response']) {
    expect(await provider.initialize(checkout)).toEqual({ kind: 'unresolved', reason });
  }
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('replaces only the bank field of a fully correlated provider profile via sandbox PUT', async () => {
  const fetch = mockFetch();
  const provider = new IyzicoSandboxProvider(config, fetch);
  const lookup = { conversationId, externalId: 'fixture-vendor', submerchantKey: 'fixture-key', type: 'PERSONAL' } as const;
  const oldIban = 'TR330006100519786457841326';
  const newIban = 'TR180006200119000006672315';
  const fields = { name: 'Fixture shop', email: 'fixture@example.test', gsmNumber: '+905550000000', address: 'Fixture address',
    identityNumber: 'fixture-identity', contactName: 'Fixture', contactSurname: 'Seller' };
  const recipient = {
    ...envelope, ...fields, iban: oldIban, currency: 'TRY', subMerchantExternalId: lookup.externalId,
    subMerchantKey: lookup.submerchantKey, subMerchantType: lookup.type,
  };
  fetch.mockResolvedValueOnce(reply({ ...recipient, subMerchantExternalId: 'different-vendor' }));
  expect(await provider.readSubmerchantBank(lookup)).toEqual({ kind: 'unresolved', reason: 'correlation' });
  fetch.mockResolvedValueOnce(reply({ ...recipient, contactSurname: undefined }));
  expect(await provider.readSubmerchantBank(lookup)).toEqual({ kind: 'ok', value: { iban: oldIban, profile: null } });
  fetch.mockResolvedValueOnce(reply(recipient));
  const read = await provider.readSubmerchantBank(lookup);
  expect(read).toEqual({ kind: 'ok', value: { iban: oldIban, profile: { type: lookup.type, ...fields } } });
  if (read.kind !== 'ok' || !read.value.profile) throw new Error('Incomplete fixture');
  const update = { conversationId, submerchantKey: lookup.submerchantKey, iban: newIban, profile: read.value.profile };
  expect(await provider.changeSubmerchantBank({ ...update, iban: newIban.replace('18', '00') })).toMatchObject({ kind: 'rejected' });
  fetch.mockResolvedValueOnce(reply(envelope));
  expect(await provider.changeSubmerchantBank(update)).toEqual({ kind: 'ok', value: null });
  const [url, options] = fetch.mock.lastCall!;
  expect(String(url)).toBe('https://sandbox-api.iyzipay.com/onboarding/submerchant');
  expect(options).toMatchObject({ method: 'PUT', redirect: 'error' });
  expect(JSON.parse(String(options?.body))).toEqual({ ...fields, iban: newIban, currency: 'TRY', conversationId, subMerchantKey: lookup.submerchantKey });
});
