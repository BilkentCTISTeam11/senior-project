import { z } from 'zod';
import { conversation } from './iyzico-wire';

const field = z.string().min(1).max(250).refine((value) => value.trim().length > 0);
const key = z.string().min(1).max(250);
const legalType = z.enum(['PERSONAL', 'PRIVATE_COMPANY', 'LIMITED_OR_JOINT_STOCK_COMPANY']);

export const turkishIban = z.string().regex(/^TR\d{24}$/).refine((value) => {
  // ISO 13616 check using numeric codes for T and R.
  const rotated = value.slice(4) + '2927' + value.slice(2, 4);
  return /^\d+$/.test(rotated) && BigInt(rotated) % 97n === 1n;
});

export const bankLookup = z.object({ conversationId: conversation, externalId: field, submerchantKey: key, type: legalType });
export type BankLookup = z.infer<typeof bankLookup>;

const shared = {
  name: field, email: z.email().max(254), gsmNumber: z.string().regex(/^\+[1-9]\d{7,14}$/),
  address: z.string().min(1).max(500).refine((value) => value.trim().length > 0), identityNumber: field,
};
const company = { ...shared, taxOffice: field, legalCompanyTitle: field, taxNumber: field };
const profile = z.discriminatedUnion('type', [
  z.object({ ...shared, type: z.literal('PERSONAL'), contactName: field, contactSurname: field }),
  z.object({ ...company, type: z.literal('PRIVATE_COMPANY') }),
  z.object({ ...company, type: z.literal('LIMITED_OR_JOINT_STOCK_COMPANY') }),
]);

export const bankRecipient = z.object({
  subMerchantExternalId: field, subMerchantKey: key, subMerchantType: legalType, iban: turkishIban, currency: z.literal('TRY'),
});

export function bankProfile(data: unknown, type: BankLookup['type']) {
  if (!data || typeof data !== 'object') return null;
  const parsed = profile.safeParse({ ...data, type });
  return parsed.success ? parsed.data : null;
}

export const bankUpdate = bankLookup.omit({ externalId: true, type: true }).extend({ iban: turkishIban, profile });
export type BankUpdate = z.infer<typeof bankUpdate>;
export type BankRecipient = { iban: string; profile: z.infer<typeof profile> | null };
