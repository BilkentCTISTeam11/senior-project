import { z } from 'zod';
import { createHash } from 'node:crypto';
import {
  conversation, decimal, formatMinor, iyzicoAuthorization, minorAmount, numericId,
  parseIyzicoJson, signaturePrice, token, verifyIyzicoResponse,
} from './iyzico-wire';
import {
  lookupPayment, newPayment, newSubmerchant, paymentReport, splitAction, splitRefund, submerchantLookup,
  type CheckoutResult, type MarketplacePaymentProvider, type PaymentReport, type ProviderResult,
} from './marketplace-provider';
import { bankLookup, bankProfile, bankRecipient, bankUpdate, type BankLookup, type BankUpdate } from './submerchant-bank-contract';

const sandboxApi = 'https://sandbox-api.iyzipay.com';
const maxResponseBytes = 512 * 1024;
const callbackPath = '/api/v1/commerce/iyzico/callback';
const paymentPaths = {
  initialize: '/payment/iyzipos/checkoutform/initialize/auth/ecom',
  retrieve: '/payment/iyzipos/checkoutform/auth/ecom/detail',
  report: '/v2/reporting/payment/details',
  register: '/onboarding/submerchant',
  submerchant: '/onboarding/submerchant/detail',
  approve: '/payment/iyzipos/item/approve',
  disapprove: '/payment/iyzipos/item/disapprove',
  refund: '/payment/refund',
} as const;
type Path = typeof paymentPaths[keyof typeof paymentPaths];

const resultHeader = z.object({ status: z.enum(['success', 'failure']), conversationId: conversation.optional() });
const submerchantResult = z.object({ subMerchantKey: z.string().min(1).max(250), subMerchantExternalId: z.string().optional() });
const initialization = z.object({ token, paymentPageUrl: z.string().max(4096), signature: z.string() });
const splitStatus = z.enum(['-1', '0', '1', '2']);
const fraudStatus = z.enum(['-1', '0', '1']);
const checkoutLine = z.object({
  itemId: conversation, paymentTransactionId: numericId, transactionStatus: splitStatus,
  price: minorAmount, paidPrice: minorAmount, subMerchantPrice: minorAmount.nullish(),
  subMerchantKey: z.string().min(1).max(250).nullish(), subMerchantPayoutAmount: decimal.nullish(),
});
const checkoutResult = z.object({
  token, basketId: conversation, paymentId: numericId, paymentStatus: z.enum(['SUCCESS', 'FAILURE']), currency: z.literal('TRY'),
  fraudStatus, installment: z.string().regex(/^[1-9]\d?$/), paidPrice: decimal, price: decimal, signature: z.string(),
  itemTransactions: z.array(checkoutLine).max(50),
});
const reportLine = z.object({
  paymentTransactionId: numericId, transactionStatus: splitStatus,
  price: minorAmount.nullish(), paidPrice: minorAmount.nullish(),
  subMerchantPrice: minorAmount.nullish(), subMerchantPayoutAmount: decimal.nullish(),
  iyziCommissionFee: decimal.nullish(), iyziCommissionRateAmount: decimal.nullish(),
  refunds: z.array(z.object({
    refundTxId: numericId, refundConversationId: conversation, refundPrice: minorAmount, refundStatus: z.string().regex(/^-?\d{1,4}$/),
    currencyCode: z.unknown().optional(), isAfterSettlement: z.unknown().optional(),
  })).max(100).optional(),
});
const reportCurrency = z.enum(['TRY', 'USD', 'EUR', 'GBP', 'NOK', 'CHF']);

function refundCurrency(value: unknown) {
  if (value == null) return null;
  const currency = reportCurrency.safeParse(value);
  return currency.success ? currency.data : 'invalid' as const;
}
const reportResult = z.object({
  payments: z.array(z.object({
    paymentId: numericId, paymentConversationId: conversation, basketId: conversation, currency: z.literal('TRY'),
    paymentStatus: z.enum(['1', '2', '3']), fraudStatus,
    price: minorAmount.nullish(), paidPrice: minorAmount.nullish(),
    paymentRefundStatus: z.enum(['NOT_REFUNDED', 'PARTIALLY_REFUNDED', 'TOTALLY_REFUNDED']).nullish(),
    cancels: z.array(z.object({
      refundId: numericId, cancelConversationId: conversation, refundPrice: minorAmount,
      currencyCode: z.literal('TRY'), refundStatus: z.string().regex(/^-?\d{1,4}$/),
    })).max(100).optional(),
    threeDS: z.union([z.boolean(), z.enum(['0', '1'])]).nullish(),
    itemTransactions: z.array(reportLine).max(50).optional(),
  })).max(50),
});
const itemResponse = z.object({ paymentTransactionId: numericId });
const refundResult = itemResponse.extend({
  paymentId: numericId, price: decimal, currency: z.literal('TRY'), signature: z.string(),
});

export interface IyzicoSandboxConfig {
  accountId: string;
  apiKey: string;
  secretKey: string;
  callbackOrigin: string;
  /** Enter after verifying hosted 3DS, signed HPP, hold and reporting on this merchant profile. */
  readiness?: {
    accountId: string;
    apiKeyFingerprint: string;
    callbackOrigin: string;
    hostedOrigins: readonly string[];
  };
}

function httpsOrigin(value: string) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && value === url.origin ? url : null;
}

function sandboxHostedOrigin(value: string) {
  const url = httpsOrigin(value);
  return url && /^sandbox(?:-[a-z0-9-]+)?\.(?:iyzico\.com|iyzipay\.com)$/.test(url.hostname) ? url.origin : null;
}

function ok<T>(value: T): ProviderResult<T> {
  return { kind: 'ok', value };
}

function unresolved(reason: Extract<ProviderResult<never>, { kind: 'unresolved' }>['reason']): ProviderResult<never> {
  return { kind: 'unresolved', reason };
}

const invalidInput = { kind: 'rejected', reason: 'invalid-input' } as const;
const sandboxNotReady = { kind: 'rejected', reason: 'sandbox-not-ready' } as const;

async function readJson(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get('content-length') ?? 0) > maxResponseBytes) {
    await response.body?.cancel();
    throw new Error('Invalid iyzico response size');
  }
  const reader = response.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) {
        await reader.cancel();
        throw new Error('Invalid iyzico response size');
      }
      chunks.push(value);
    }
    return parseIyzicoJson(Buffer.concat(chunks, bytes).toString('utf8'));
  } finally {
    reader.releaseLock();
  }
}

export class IyzicoSandboxProvider implements MarketplacePaymentProvider {
  private readonly config: Readonly<Pick<IyzicoSandboxConfig, 'apiKey' | 'secretKey'>>;
  private readonly callbackUrl: string;
  private readonly hostedOrigins: ReadonlySet<string>;

  constructor(config: IyzicoSandboxConfig, private readonly transport: typeof fetch = fetch) {
    if (
      process.env.NODE_ENV === 'production' || !config.accountId ||
      !/^sandbox-[\w-]+$/.test(config.apiKey) || !/^sandbox-[\w-]+$/.test(config.secretKey)
    ) {
      throw new Error('The iyzico adapter requires a non-production sandbox account');
    }
    const origin = httpsOrigin(config.callbackOrigin);
    if (!origin || origin.hostname.endsWith('.') || /(?:^|\.)renoda\.app$/i.test(origin.hostname)) {
      throw new Error('The iyzico callback requires an isolated HTTPS origin');
    }
    this.config = { apiKey: config.apiKey, secretKey: config.secretKey };
    this.callbackUrl = new URL(callbackPath, origin).href;
    const readiness = config.readiness;
    if (!readiness) {
      this.hostedOrigins = new Set();
      return;
    }
    const origins = readiness.hostedOrigins.map(sandboxHostedOrigin);
    const fingerprint = createHash('sha256').update(config.apiKey).digest('hex');
    if (readiness.accountId !== config.accountId || readiness.apiKeyFingerprint !== fingerprint || readiness.callbackOrigin !== origin.origin || !origins.length || origins.some((url) => url === null)) {
      throw new Error('Invalid iyzico sandbox readiness profile');
    }
    this.hostedOrigins = new Set(origins.filter((url) => url !== null));
  }

  private async request(path: Path, conversationId: string, body?: object, query?: URLSearchParams, method?: 'PUT'): Promise<ProviderResult<unknown>> {
    const url = new URL(path, sandboxApi);
    if (query) url.search = query.toString();
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    let response: Response;
    try {
      response = await this.transport(url, {
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          ...iyzicoAuthorization(this.config.apiKey, this.config.secretKey, url.pathname, serialized),
          'content-type': 'application/json',
        },
        body: serialized,
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return unresolved('transport');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return unresolved('http');
    }

    let data: unknown;
    try {
      data = await readJson(response);
    } catch {
      return unresolved('invalid-response');
    }
    const header = resultHeader.safeParse(data);
    if (!header.success) return unresolved('invalid-response');
    if (header.data.conversationId !== conversationId) return unresolved('correlation');
    // A provider failure envelope alone is not proof that a dispatched operation cannot have taken effect.
    if (header.data.status === 'failure') return unresolved('provider-failure');
    return ok(data);
  }

  async readSubmerchantBank(input: BankLookup) {
    const parsed = bankLookup.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { conversationId, externalId, submerchantKey, type } = parsed.data;
    const result = await this.request(paymentPaths.submerchant, conversationId, { conversationId, subMerchantExternalId: externalId });
    if (result.kind !== 'ok') return result;
    const recipient = bankRecipient.safeParse(result.value);
    if (!recipient.success) return unresolved('invalid-response');
    if (recipient.data.subMerchantKey !== submerchantKey || recipient.data.subMerchantExternalId !== externalId
      || recipient.data.subMerchantType !== type) return unresolved('correlation');
    return ok({ iban: recipient.data.iban, profile: bankProfile(result.value, type) });
  }

  async changeSubmerchantBank(input: BankUpdate) {
    const parsed = bankUpdate.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { conversationId, submerchantKey, iban, profile: { type: _type, ...fields } } = parsed.data;
    const result = await this.request(paymentPaths.register, conversationId, {
      ...fields, conversationId, subMerchantKey: submerchantKey, iban, currency: 'TRY',
    }, undefined, 'PUT');
    return result.kind === 'ok' ? ok(null) : result;
  }

  async createSubmerchant(input: z.input<typeof newSubmerchant>) {
    const parsed = newSubmerchant.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { type, externalId, ...fields } = parsed.data;
    return this.readSubmerchant(paymentPaths.register, fields.conversationId, {
      ...fields, subMerchantType: type, subMerchantExternalId: externalId, currency: 'TRY',
    });
  }

  async retrieveSubmerchant(input: z.input<typeof submerchantLookup>) {
    const parsed = submerchantLookup.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { conversationId, externalId } = parsed.data;
    return this.readSubmerchant(paymentPaths.submerchant, conversationId, { conversationId, subMerchantExternalId: externalId }, externalId);
  }

  private async readSubmerchant(path: typeof paymentPaths.register | typeof paymentPaths.submerchant, conversationId: string, body: object, externalId?: string) {
    const result = await this.request(path, conversationId, body);
    if (result.kind !== 'ok') return result;
    const parsed = submerchantResult.safeParse(result.value);
    if (!parsed.success) return unresolved('invalid-response');
    if (externalId !== undefined && parsed.data.subMerchantExternalId !== externalId) return unresolved('correlation');
    return ok({ submerchantKey: parsed.data.subMerchantKey });
  }

  async initialize(input: z.input<typeof newPayment>) {
    if (!this.hostedOrigins.size) return sandboxNotReady;
    const parsed = newPayment.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { conversationId, basketId, buyer, shippingAddress, billingAddress, grossMinor, items } = parsed.data;
    if (
      new Set(items.map((item) => item.id)).size !== items.length ||
      items.some((item) => item.sellerMinor > item.grossMinor) ||
      items.reduce((total, item) => total + item.grossMinor, 0n) !== grossMinor
    ) return invalidInput;

    const result = await this.request(paymentPaths.initialize, conversationId, {
      conversationId, basketId, buyer, shippingAddress, billingAddress,
      price: formatMinor(grossMinor), paidPrice: formatMinor(grossMinor), currency: 'TRY',
      callbackUrl: this.callbackUrl, enabledInstallments: [1], paymentGroup: 'PRODUCT',
      basketItems: items.map((item) => ({
        id: item.id, name: item.name, category1: item.category, itemType: 'PHYSICAL',
        price: formatMinor(item.grossMinor), subMerchantKey: item.submerchantKey,
        subMerchantPrice: formatMinor(item.sellerMinor),
      })),
    });
    if (result.kind !== 'ok') return result;
    const response = initialization.safeParse(result.value);
    if (!response.success) return unresolved('invalid-response');
    const { token, signature, paymentPageUrl } = response.data;
    if (!verifyIyzicoResponse(this.config.secretKey, [conversationId, token], signature)) return unresolved('signature');
    if (!URL.canParse(paymentPageUrl)) return unresolved('unsafe-redirect');
    const url = new URL(paymentPageUrl);
    if (url.username || url.password || url.hash || !this.hostedOrigins.has(url.origin)) return unresolved('unsafe-redirect');
    const hostedTokens = url.searchParams.getAll('token');
    if (hostedTokens.length !== 1 || hostedTokens[0] !== token) return unresolved('correlation');
    return ok({ token, hostedUrl: url.href });
  }

  async retrieve(input: z.input<typeof lookupPayment>): Promise<ProviderResult<CheckoutResult>> {
    const parsed = lookupPayment.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { token, basketId, conversationId } = parsed.data;
    const result = await this.request(paymentPaths.retrieve, conversationId, { token, conversationId });
    if (result.kind !== 'ok') return result;
    const response = checkoutResult.safeParse(result.value);
    if (!response.success) return unresolved('invalid-response');
    const item = response.data;
    if (item.token !== token || item.basketId !== basketId) return unresolved('correlation');
    const signed = [
      item.paymentStatus, item.paymentId, item.currency, basketId, conversationId,
      signaturePrice(item.paidPrice), signaturePrice(item.price), token,
    ];
    if (!verifyIyzicoResponse(this.config.secretKey, signed, item.signature)) return unresolved('signature');
    const lines = item.itemTransactions;
    if ((item.paymentStatus === 'SUCCESS' && lines.length === 0) ||
      new Set(lines.map((line) => line.itemId)).size !== lines.length ||
      new Set(lines.map((line) => line.paymentTransactionId)).size !== lines.length) return unresolved('invalid-response');
    const price = minorAmount.safeParse(item.price);
    const paid = minorAmount.safeParse(item.paidPrice);
    if (!price.success || !paid.success) return unresolved('invalid-response');
    return ok({
      paymentId: item.paymentId, paymentStatus: item.paymentStatus,
      fraudStatus: ({ '1': 'approved', '0': 'review', '-1': 'rejected' } as const)[item.fraudStatus],
      installment: Number(item.installment), priceMinor: price.data, chargedMinor: paid.data,
      items: lines.map((line) => ({
        id: line.itemId, transactionId: line.paymentTransactionId, status: line.transactionStatus,
        priceMinor: line.price, chargedMinor: line.paidPrice, submerchantKey: line.subMerchantKey ?? null,
        sellerMinor: line.subMerchantPrice ?? null, sellerPayout: line.subMerchantPayoutAmount ?? null,
      })),
    });
  }

  async report(input: z.input<typeof paymentReport>): Promise<ProviderResult<PaymentReport>> {
    const parsed = paymentReport.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { conversationId, paymentId } = parsed.data;
    const query = new URLSearchParams({ conversationId });
    if (paymentId) query.set('paymentId', paymentId);
    else query.set('paymentConversationId', conversationId);
    const result = await this.request(paymentPaths.report, conversationId, undefined, query);
    if (result.kind !== 'ok') return result;
    const response = reportResult.safeParse(result.value);
    if (!response.success) return unresolved('invalid-response');
    const payments = response.data.payments;
    if (payments.some((item) => item.paymentConversationId !== conversationId || (paymentId && item.paymentId !== paymentId))) {
      return unresolved('correlation');
    }
    return ok({
      payments: payments.map((item) => ({
        paymentId: item.paymentId, basketId: item.basketId, paymentStatus: item.paymentStatus, fraudStatus: item.fraudStatus,
        priceMinor: item.price ?? null, chargedMinor: item.paidPrice ?? null, refundStatus: item.paymentRefundStatus ?? null,
        threeDS: item.threeDS == null ? null : item.threeDS === true || item.threeDS === '1',
        cancellationsObserved: item.cancels !== undefined,
        cancellations: (item.cancels ?? []).map((cancel) => ({
          id: cancel.refundId, conversationId: cancel.cancelConversationId, amountMinor: cancel.refundPrice,
          status: cancel.refundStatus, currency: cancel.currencyCode,
        })),
        items: (item.itemTransactions ?? []).map((line) => ({
          transactionId: line.paymentTransactionId, status: line.transactionStatus,
          priceMinor: line.price ?? null, chargedMinor: line.paidPrice ?? null,
          sellerMinor: line.subMerchantPrice ?? null, sellerPayout: line.subMerchantPayoutAmount ?? null,
          processingFee: line.iyziCommissionFee ?? null, processingCommission: line.iyziCommissionRateAmount ?? null,
          refundsObserved: line.refunds !== undefined,
          refunds: (line.refunds ?? []).map((refund) => ({
            id: refund.refundTxId, conversationId: refund.refundConversationId,
            amountMinor: refund.refundPrice, status: refund.refundStatus,
            currency: refundCurrency(refund.currencyCode),
            afterSettlement: refund.isAfterSettlement == null ? null
              : typeof refund.isAfterSettlement === 'boolean' ? refund.isAfterSettlement : 'invalid',
          })),
        })),
      })),
    });
  }

  approve(input: z.input<typeof splitAction>) {
    return this.changeApproval(paymentPaths.approve, input);
  }

  disapprove(input: z.input<typeof splitAction>) {
    return this.changeApproval(paymentPaths.disapprove, input);
  }

  private async changeApproval(path: typeof paymentPaths.approve | typeof paymentPaths.disapprove, input: z.input<typeof splitAction>) {
    const parsed = splitAction.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { conversationId, transactionId } = parsed.data;
    const result = await this.request(path, conversationId, { conversationId, paymentTransactionId: transactionId });
    if (result.kind !== 'ok') return result;
    const response = itemResponse.safeParse(result.value);
    if (!response.success) return unresolved('invalid-response');
    if (response.data.paymentTransactionId !== transactionId) return unresolved('correlation');
    return ok({ transactionId });
  }

  async refund(input: z.input<typeof splitRefund>) {
    const parsed = splitRefund.safeParse(input);
    if (!parsed.success) return invalidInput;
    const { conversationId, paymentId, transactionId, amountMinor } = parsed.data;
    const result = await this.request(paymentPaths.refund, conversationId, {
      conversationId, paymentTransactionId: transactionId, price: formatMinor(amountMinor), currency: 'TRY',
    });
    if (result.kind !== 'ok') return result;
    const response = refundResult.safeParse(result.value);
    if (!response.success) return unresolved('invalid-response');
    const item = response.data;
    const amount = minorAmount.safeParse(item.price);
    if (!amount.success || item.paymentId !== paymentId || item.paymentTransactionId !== transactionId || amount.data !== amountMinor) {
      return unresolved('correlation');
    }
    if (!verifyIyzicoResponse(this.config.secretKey, [paymentId, signaturePrice(item.price), item.currency, conversationId], item.signature)) {
      return unresolved('signature');
    }
    return ok({ transactionId, amountMinor });
  }
}
