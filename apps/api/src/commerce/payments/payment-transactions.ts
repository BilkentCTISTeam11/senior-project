import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { type PrismaService } from '../../prisma/prisma.service';

export async function paymentTransaction<T>(prisma: PrismaService, run: (tx: Prisma.TransactionClient) => Promise<T>, retryUnique = false) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
      // The pg adapter can put a raw statement's SQLSTATE in the formatted P2010 error instead of meta.code.
      const rawConcurrencyFailure = error.code === 'P2010'
        && (error.meta?.code === '40001' || error.meta?.code === '40P01' || /Raw query failed\. Code: `(?:40001|40P01)`\./.test(error.message));
      const retryable = error.code === 'P2034' || (retryUnique && error.code === 'P2002') || rawConcurrencyFailure;
      if (!retryable) throw error;
      if (attempt === 3) throw new ConflictException({ code: 'COMMERCE_RETRY', message: 'Retry the request.' });
    }
  }
}
