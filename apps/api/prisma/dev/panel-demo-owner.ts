import { type Prisma, type User } from '../../src/generated/prisma/client';
import { closeAllSessions } from '../../src/auth/events/close-sessions';
import { dropStartedSetUp } from '../../src/auth/mfa/mfa-reset';

/**
 * The owner account of the panel demo store, in the caller's transaction. `create`: the password hash of a new account; without it the
 * account exists and keeps its password, unless the operator asked for a reset (`reset`, --reset-owner-password).
 */
export async function saveDemoOwner(
  tx: Prisma.TransactionClient,
  email: string,
  fields: Pick<Prisma.UserCreateInput, 'role' | 'name' | 'emailVerified'>,
  hashes: { create: string | null; reset: string | null },
): Promise<User> {
  if (hashes.create) return tx.user.create({ data: { email, passwordHash: hashes.create, ...fields } });
  if (!hashes.reset) return tx.user.update({ where: { email }, data: fields });
  // As a password change (AuthService.changePassword), every session of the owner ends. The account's lock comes before its row.
  const { id } = await tx.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await closeAllSessions(tx, id);
  await dropStartedSetUp(tx, id);
  return tx.user.update({ where: { id }, data: { ...fields, passwordHash: hashes.reset } });
}
