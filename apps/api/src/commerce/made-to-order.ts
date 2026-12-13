import { type CommerceFulfillmentMode, type Prisma } from '../generated/prisma/client';

export const MADE_TO_ORDER_CONSENT_VERSION = 1;

type FulfillmentLine = { fulfillmentMode: CommerceFulfillmentMode };
type ConsentEvidence = { madeToOrderConsentVersion: number | null; madeToOrderConsentedAt: Date | null };

export function requiresMadeToOrderConsent(lines: FulfillmentLine[]) {
  return lines.some(({ fulfillmentMode }) => fulfillmentMode === 'MADE_TO_ORDER');
}

export function checkoutConsentMatches(lines: FulfillmentLine[], evidence: ConsentEvidence) {
  return requiresMadeToOrderConsent(lines)
    ? evidence.madeToOrderConsentVersion === MADE_TO_ORDER_CONSENT_VERSION && evidence.madeToOrderConsentedAt !== null
    : evidence.madeToOrderConsentVersion === null && evidence.madeToOrderConsentedAt === null;
}

export function lockCommerceApprovals(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, productIds: string[]) {
  return tx.$queryRaw`
    SELECT product_id FROM commerce_approvals WHERE product_id = ANY(${productIds}::text[]) ORDER BY product_id FOR SHARE
  `;
}
