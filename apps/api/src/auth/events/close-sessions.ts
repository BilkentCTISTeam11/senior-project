import { type Prisma } from '../../generated/prisma/client';
import { REVOKE_ENDED, REVOKE_REMOTE, REVOKE_REPLACED } from './revoke-reasons';

/**
 * GENEL-17, GENEL-20: the one place that ends sessions. Everything here runs in the caller's transaction and takes the account's lock,
 * which has to be the first lock of that transaction ({@link lockSessions} when something else is written before the closing).
 * A sign-in or refresh writes its row under the same lock, a refresh together with using its old token up, so it comes either before a
 * closing (its new row is closed) or after it (it finds the mark, {@link sessionOver}, and is refused).
 * No imports of the app here: the bootstrap CLI uses it too.
 */
type Tx = Pick<Prisma.TransactionClient, '$executeRaw' | 'refreshToken'>;

/** Every session, all but one, or these. A row from before M3 has no session id; its own id stands in. */
export type SessionTarget = 'all' | { keep: string } | { only: readonly string[] };

/**
 * Sign-ins, refreshes and closings of one account wait for each other; held to the end of the transaction. Whoever comes
 * second sees what the first one wrote.
 */
export async function lockSessions(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`auth-sessions:${userId}`}, 0))`;
}

/** Spelled without NOT over the nullable column (SQL's NULL would silently leave the rows from before M3 out). */
function rowsOf(target: SessionTarget): Prisma.RefreshTokenWhereInput {
  if (target === 'all') return {};
  if ('only' in target) return { OR: [{ sessionId: { in: [...target.only] } }, { sessionId: null, id: { in: [...target.only] } }] };
  return { OR: [{ sessionId: { not: target.keep } }, { sessionId: null, id: { not: target.keep } }] };
}

/**
 * Closes sessions from outside and returns how many tokens were live. An old device that refreshes later is refused without the theft
 * alarm, and the access tokens stop at once (JwtAuthGuard, while AUTH_EVENTS=on). With `all` and `keep` the rows that are already used up are
 * marked too, so the access token of a session that was over before stops as well; with `only`, a session that is not open stays as it is.
 */
export async function closeSessions(tx: Tx, userId: string, target: SessionTarget): Promise<number> {
  await lockSessions(tx, userId);
  const now = new Date();
  const rows = rowsOf(target);
  const live = await tx.refreshToken.updateMany({ where: { userId, revokedAt: null, ...rows }, data: { revokedAt: now, revokeReason: REVOKE_REMOTE } });
  if (target === 'all' || 'keep' in target) {
    await tx.refreshToken.updateMany({ where: { userId, expiresAt: { gt: now }, ...rows }, data: { revokeReason: REVOKE_REMOTE } });
  }
  return live.count;
}

export const closeAllSessions = (tx: Tx, userId: string): Promise<number> => closeSessions(tx, userId, 'all');

/**
 * For the session that goes on with a new token (call it after closing the others), or for an account that is being deleted: what is left is
 * over, without the alarm when an old token comes back, but its access token finishes its minutes and a refresh beside it goes on.
 */
export async function replaceSessions(tx: Tx, userId: string): Promise<void> {
  await lockSessions(tx, userId);
  const now = new Date();
  await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now, revokeReason: REVOKE_REPLACED } });
  await tx.refreshToken.updateMany({ where: { userId, revokeReason: null, expiresAt: { gt: now } }, data: { revokeReason: REVOKE_REPLACED } });
}

/** The theft alarm: every live token ends, and each one that comes back raises the alarm again. */
export async function endAllSessions(tx: Tx, userId: string): Promise<void> {
  await lockSessions(tx, userId);
  await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: REVOKE_ENDED } });
}

/**
 * Signing out with a genuine token: ends its session, also when a refresh has just used that token up. False when there is nothing to end:
 * the session was closed or the token replaced (password change) before.
 */
export async function signOutSession(tx: Tx, userId: string, tokenId: string): Promise<boolean> {
  await lockSessions(tx, userId);
  const now = new Date();
  const row = await tx.refreshToken.findFirst({ where: { id: tokenId, userId, revokeReason: null, OR: [{ revokedAt: null }, { expiresAt: { gt: now } }] } });
  if (!row) return false;
  await tx.refreshToken.update({ where: { id: row.id }, data: { revokedAt: row.revokedAt ?? now, revokeReason: REVOKE_ENDED } });
  if (row.sessionId) await tx.refreshToken.updateMany({ where: { userId, sessionId: row.sessionId, revokedAt: null }, data: { revokedAt: now, revokeReason: REVOKE_ENDED } });
  return true;
}

/** Whether a session (or the one row of a session from before M3) was closed or signed out for good: nothing may continue it. */
export async function sessionOver(db: Pick<Prisma.TransactionClient, 'refreshToken'>, session: { sessionId?: string; tokenId?: string }): Promise<boolean> {
  const { sessionId, tokenId } = session;
  const which: Prisma.RefreshTokenWhereInput[] = [...(sessionId ? [{ sessionId }] : []), ...(tokenId ? [{ id: tokenId }] : [])];
  if (!which.length) return false;
  return (await db.refreshToken.findFirst({ where: { OR: which, revokeReason: { in: [REVOKE_REMOTE, REVOKE_ENDED] } }, select: { id: true } })) !== null;
}
