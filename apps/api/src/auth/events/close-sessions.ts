import { type Prisma } from '../../generated/prisma/client';
import { REVOKE_REMOTE } from './revoke-reasons';

/**
 * Sign-ins, refreshes and "close everything" of one account wait for each other; held to the end of the transaction. Whoever comes
 * second sees what the first one wrote.
 */
export async function lockSessions(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`auth-sessions:${userId}`}, 0))`;
}

/**
 * GENEL-17: ends every session of an account (code reset, new password from the mail link) and returns how many were live. Rows that
 * are already used up or replaced are marked `remote` too: a refresh that has used its old token up and not yet written the new one finds
 * the mark and is refused, and so is an access token that outlives its row (JwtAuthGuard, while AUTH_EVENTS=on).
 * No imports of the app here: the bootstrap CLI uses it too.
 */
export async function closeAllSessions(tx: Pick<Prisma.TransactionClient, '$executeRaw' | 'refreshToken'>, userId: string): Promise<number> {
  await lockSessions(tx, userId);
  const now = new Date();
  const live = await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now, revokeReason: REVOKE_REMOTE } });
  await tx.refreshToken.updateMany({ where: { userId, expiresAt: { gt: now } }, data: { revokeReason: REVOKE_REMOTE } });
  return live.count;
}
