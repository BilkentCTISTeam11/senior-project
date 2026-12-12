import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { type PrismaService } from '../../prisma/prisma.service';

export interface PaymentReconciliationLease {
  id: string;
  wakeVersion: number;
}

export async function ownsPaymentLease(db: Pick<Prisma.TransactionClient, '$queryRaw'>, id: string, accountId: string, lease: PaymentReconciliationLease) {
  const [owned] = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM commerce_payment_attempts WHERE id = ${id} AND account_id = ${accountId}
      AND reconcile_lease_id = ${lease.id} AND reconcile_wake_version = ${lease.wakeVersion}::integer
      AND reconcile_after IS NOT NULL AND reconcile_lease_until > clock_timestamp() AT TIME ZONE 'UTC'
  `;
  return Boolean(owned);
}

export function isCommerceSerializationConflict(error: unknown) {
  if (error instanceof Error && error.name === 'DriverAdapterError') {
    // A serialization failure while committing can escape Prisma's normal P2034/P2010 wrapping.
    const cause: unknown = error.cause;
    return typeof cause === 'object' && cause !== null && 'originalCode' in cause
      && (cause.originalCode === '40001' || cause.originalCode === '40P01');
  }
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  // The pg adapter can put a raw statement's SQLSTATE in the formatted P2010 error instead of meta.code.
  return error.code === 'P2034' || (error.code === 'P2010'
    && (error.meta?.code === '40001' || error.meta?.code === '40P01' || /Raw query failed\. Code: `(?:40001|40P01)`\./.test(error.message)));
}

export async function paymentTransaction<T>(prisma: PrismaService, run: (tx: Prisma.TransactionClient) => Promise<T>, retryUnique = false) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryable = isCommerceSerializationConflict(error)
        || (retryUnique && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002');
      if (!retryable) throw error;
      if (attempt === 3) throw new ConflictException({ code: 'COMMERCE_RETRY', message: 'Retry the request.' });
    }
  }
}
