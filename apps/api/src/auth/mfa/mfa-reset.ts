import { type Prisma } from '../../generated/prisma/client';
import { closeAllSessions } from '../events/close-sessions';

/**
 * M2: removes an account's sign-in code and recovery codes and closes its sessions, on the caller's transaction. Used by the
 * super-admin reset in the console, by the reset of a vendor account (GENEL-17) and by the bootstrap CLI (the last super admin).
 * The next sign-in needs the password alone (or sets a new code up, where one is required). The sessions are closed as `remote`:
 * an old device that refreshes later is refused without the theft alarm, which would close the new session too.
 * `hadFactor`: a code was on; a set-up that was only started is removed as well but does not count. Of two calls at once one gets true.
 */
export async function resetMfa(tx: Prisma.TransactionClient, userId: string): Promise<{ hadFactor: boolean; sessionsClosed: number }> {
  // First, so a sign-in with the code that runs beside it either ends before (and is closed here) or finds the code gone.
  const sessionsClosed = await closeAllSessions(tx, userId);
  const removed = await tx.userMfa.deleteMany({ where: { userId, enabledAt: { not: null } } });
  await tx.userMfa.deleteMany({ where: { userId } });
  await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
  return { hadFactor: removed.count > 0, sessionsClosed };
}

/**
 * GENEL-20: with every new password. A set-up that was started with the old one and is not switched on yet goes, so nobody can finish it. The
 * account's lock is held already; `startEnrollment` writes under the same lock and checks the password again.
 */
export async function dropStartedSetUp(tx: Pick<Prisma.TransactionClient, 'userMfa'>, userId: string): Promise<void> {
  await tx.userMfa.deleteMany({ where: { userId, enabledAt: null } });
}
