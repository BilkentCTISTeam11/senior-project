import { type Prisma } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';

/** The first instant of the UTC calendar month of `date`. */
export const utcMonth = (date: Date): Date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
export const nextUtcMonth = (date: Date): Date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));

/**
 * The per-user lock every plan-gated write takes (quota checks, credit spends and refunds, plan switches). Called with the
 * root client it opens its own transaction; called with a transaction client it locks inside the caller's transaction and the
 * lock is held to commit. Taking it twice in one transaction is harmless (the same transaction already holds the row lock).
 *
 * Lock order across the API: building row, then home rows (FOR NO KEY UPDATE), then this user lock, then the rows the action
 * touches (adopted designs, credit rows). Never take a home or building lock after this one.
 *
 * NO KEY UPDATE still serialises every locker (they conflict with each other) but, unlike FOR UPDATE, does not conflict with
 * the FOR KEY SHARE that any FK insert referencing users takes: no blocked inserts and no KEY SHARE -> UPDATE upgrade
 * deadlock when a caller transaction already inserted a user-referencing row (S-1).
 */
export async function withUserLock<T>(
  prisma: PrismaService,
  userId: string,
  db: Prisma.TransactionClient,
  action: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (db === prisma) return prisma.$transaction((tx) => withUserLock(prisma, userId, tx, action));
  await db.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;
  return action(db);
}
