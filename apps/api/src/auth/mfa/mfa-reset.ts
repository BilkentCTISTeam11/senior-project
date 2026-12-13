import { type Prisma } from '../../generated/prisma/client';

/**
 * M2: removes an account's sign-in code and recovery codes and closes its sessions, on the caller's transaction. Used by the
 * super-admin reset in the console and by the bootstrap CLI (the last super admin). The next sign-in sets a new code up.
 */
export async function resetMfa(tx: Prisma.TransactionClient, userId: string): Promise<{ hadFactor: boolean; sessionsClosed: number }> {
  const removed = await tx.userMfa.deleteMany({ where: { userId } });
  await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
  const sessions = await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  return { hadFactor: removed.count > 0, sessionsClosed: sessions.count };
}
