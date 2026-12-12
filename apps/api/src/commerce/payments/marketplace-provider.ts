import { z } from 'zod';
import { type BankLookup, type BankRecipient, type BankUpdate } from './submerchant-bank-contract';
import { conversation, numericId, token } from './iyzico-wire';

const field = z.string().min(1).max(250);
const addressLine = z.string().min(1).max(500);
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const email = z.email().max(254);
const iban = z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/);
const positiveMinor = z.bigint().min(1n).max(10n ** 18n - 1n);
const correlation = { conversationId: conversation };
export const submerchantLookup = z.object({ ...correlation, externalId: field });
const commonSeller = {
  ...submerchantLookup.shape, name: field, email, gsmNumber: phone, address: addressLine, iban,
};
export const newSubmerchant = z.discriminatedUnion('type', [
  z.object({ ...commonSeller, type: z.literal('PERSONAL'), contactName: field, contactSurname: field, identityNumber: field }),
  z.object({
    ...commonSeller, type: z.literal('PRIVATE_COMPANY'), taxOffice: field, legalCompanyTitle: field,
    taxNumber: field.optional(), identityNumber: field.optional(),
  }),
  z.object({ ...commonSeller, type: z.literal('LIMITED_OR_JOINT_STOCK_COMPANY'), taxOffice: field, legalCompanyTitle: field, taxNumber: field }),
]);
const address = z.object({ address: addressLine, contactName: field, city: field, country: field, zipCode: field.optional() });
export const newPayment = z.object({
  ...correlation, basketId: conversation, grossMinor: positiveMinor,
  buyer: z.object({
    id: conversation, name: field, surname: field, identityNumber: field, email, gsmNumber: phone,
    registrationAddress: addressLine, city: field, country: field, zipCode: field.optional(), ip: z.union([z.ipv4(), z.ipv6()]),
  }),
  shippingAddress: address,
  billingAddress: address,
  items: z.array(z.object({
    id: conversation, name: field, category: field, grossMinor: positiveMinor, sellerMinor: positiveMinor, submerchantKey: field,
  })).min(1).max(50),
});
export const lookupPayment = z.object({ ...correlation, basketId: conversation, token });
export const paymentReport = z.object({ ...correlation, paymentId: numericId.optional() });
export const splitAction = z.object({ ...correlation, transactionId: numericId });
export const splitRefund = splitAction.extend({ paymentId: numericId, amountMinor: positiveMinor });

export type ProviderResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'rejected'; reason: 'invalid-input' | 'sandbox-not-ready' }
  | { kind: 'unresolved'; reason: 'transport' | 'http' | 'invalid-response' | 'provider-failure' | 'correlation' | 'signature' | 'unsafe-redirect' };

export interface CheckoutResult {
  paymentId: string;
  paymentStatus: 'SUCCESS' | 'FAILURE';
  fraudStatus: 'approved' | 'review' | 'rejected';
  installment: number;
  priceMinor: bigint;
  chargedMinor: bigint;
  items: {
    id: string;
    transactionId: string;
    status: '0' | '-1' | '1' | '2';
    priceMinor: bigint;
    chargedMinor: bigint;
    sellerMinor: bigint | null;
    submerchantKey: string | null;
    sellerPayout: string | null;
  }[];
}

export interface PaymentReport {
  payments: {
    paymentId: string;
    basketId: string;
    threeDS: boolean | null;
    paymentStatus: '1' | '2' | '3';
    fraudStatus: '-1' | '0' | '1';
    priceMinor: bigint | null;
    chargedMinor: bigint | null;
    refundStatus: 'NOT_REFUNDED' | 'PARTIALLY_REFUNDED' | 'TOTALLY_REFUNDED' | null;
    cancellationsObserved?: boolean;
    cancellations: { id: string; conversationId: string; amountMinor: bigint; currency: 'TRY'; status: string }[];
    items: {
      transactionId: string;
      status: '0' | '-1' | '1' | '2';
      priceMinor: bigint | null;
      chargedMinor: bigint | null;
      sellerMinor: bigint | null;
      sellerPayout: string | null;
      processingFee: string | null;
      processingCommission: string | null;
      refundsObserved?: boolean;
      refunds: { id: string; conversationId: string; amountMinor: bigint; status: string;
        currency?: 'TRY' | 'USD' | 'EUR' | 'GBP' | 'NOK' | 'CHF' | 'invalid' | null;
        afterSettlement?: boolean | 'invalid' | null }[];
    }[];
  }[];
}

export interface MarketplacePaymentProvider {
  readSubmerchantBank(input: BankLookup): Promise<ProviderResult<BankRecipient>>;
  changeSubmerchantBank(input: BankUpdate): Promise<ProviderResult<null>>;
  createSubmerchant(input: z.input<typeof newSubmerchant>): Promise<ProviderResult<{ submerchantKey: string }>>;
  retrieveSubmerchant(input: z.input<typeof submerchantLookup>): Promise<ProviderResult<{ submerchantKey: string }>>;
  initialize(input: z.input<typeof newPayment>): Promise<ProviderResult<{ token: string; hostedUrl: string }>>;
  retrieve(input: z.input<typeof lookupPayment>): Promise<ProviderResult<CheckoutResult>>;
  report(input: z.input<typeof paymentReport>): Promise<ProviderResult<PaymentReport>>;
  approve(input: z.input<typeof splitAction>): Promise<ProviderResult<{ transactionId: string }>>;
  disapprove(input: z.input<typeof splitAction>): Promise<ProviderResult<{ transactionId: string }>>;
  refund(input: z.input<typeof splitRefund>): Promise<ProviderResult<{ transactionId: string; amountMinor: bigint }>>;
}
