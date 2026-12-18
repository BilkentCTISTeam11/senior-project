import { ConflictException, NotFoundException } from '@nestjs/common';
import { type Prisma } from '../../generated/prisma/client';

type ReadTransaction = Pick<Prisma.TransactionClient, '$queryRaw'>;

export async function qualifyingNewBuyer(tx: ReadTransaction, buyerId: string, ageHours: number) {
  const [buyer] = await tx.$queryRaw<{ withinWindow: boolean }[]>`
    SELECT EXTRACT(EPOCH FROM ((statement_timestamp() AT TIME ZONE 'UTC') - u.created_at)) < ${ageHours}::bigint * 3600 AS "withinWindow"
    FROM users u WHERE u.id = ${buyerId} AND u.role = 'END_USER' AND u.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)
    FOR SHARE OF u
  `;
  if (!buyer) throw new NotFoundException('Checkout not found.');
  return buyer.withinWindow;
}

export async function checkNewBuyerPaymentLimit(
  tx: ReadTransaction, buyerId: string, checkoutId: string, grossMinor: bigint, limitMinor: bigint,
) {
  if (grossMinor > limitMinor) throw new ConflictException({ code: 'COMMERCE_NEW_BUYER_PAYMENT_LIMIT' });
  const [prior] = await tx.$queryRaw<{ gross: string }[]>`
    SELECT COALESCE(SUM(o.subtotal_minor), 0)::text AS gross
    FROM commerce_checkouts c JOIN commerce_orders o ON o.checkout_id = c.id
    WHERE c.buyer_id = ${buyerId} AND c.id <> ${checkoutId}
      AND EXISTS (
        SELECT 1 FROM commerce_payment_attempts a WHERE a.checkout_id = c.id
          AND (a.state <> 'NO_CHARGE' OR a.provider_payment_id IS NOT NULL)
      )
  `;
  if (grossMinor + BigInt(prior!.gross) > limitMinor) {
    throw new ConflictException({ code: 'COMMERCE_NEW_BUYER_PAYMENT_LIMIT' });
  }
}
