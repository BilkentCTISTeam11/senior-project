import { hashPassword } from '../auth/password';
import { AdminRole, type PrismaClient, Role } from '../generated/prisma/client';
import { Refusal } from './refusal';

/** The development seed's well-known credentials: never acceptable to the bootstrap, whatever NODE_ENV says. */
export const DEV_ADMIN_PASSWORD = 'admin12345';
export const MIN_ADMIN_PASSWORD = 12;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AdminInput {
  email: string;
  password: string;
}

/**
 * Read only with `--create-admin`. Both variables must be set (non-blank); the password is used as is.
 */
export function adminFromEnv(env: NodeJS.ProcessEnv): AdminInput {
  const email = env.ADMIN_EMAIL?.trim() ?? '';
  const password = env.ADMIN_PASSWORD ?? '';
  if (!email || !password.trim())
    throw new Refusal('--create-admin needs both ADMIN_EMAIL and ADMIN_PASSWORD to be set');
  return { email: email.toLowerCase(), password };
}

/** Always applied (not only under NODE_ENV=production): a developer machine pointed at the live URL is the risk. */
export function assertAdminAcceptable(admin: AdminInput): void {
  if (!EMAIL.test(admin.email)) throw new Refusal('ADMIN_EMAIL is not an e-mail address');
  // infra/.env.production.example ships `<random, 16+ characters>`: an unfilled placeholder is long enough to pass the length rule.
  if (/^<.*>$/.test(admin.password.trim()))
    throw new Refusal('ADMIN_PASSWORD is an unfilled placeholder');
  if (admin.password === DEV_ADMIN_PASSWORD)
    throw new Refusal(`Refusing the default admin password (${DEV_ADMIN_PASSWORD})`);
  if (admin.password.length < MIN_ADMIN_PASSWORD)
    throw new Refusal(`ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD} characters`);
}

/** Read-only: refuses an e-mail that belongs to a non-admin account. Part of the preflight, before any write. */
export async function assertAdminTarget(
  prisma: Pick<PrismaClient, 'user'>,
  admin: AdminInput,
): Promise<void> {
  const existing = await prisma.user.findUnique({
    where: { email: admin.email },
    select: { role: true },
  });
  if (existing && existing.role !== Role.ADMIN)
    throw new Refusal(
      'ADMIN_EMAIL belongs to an existing non-admin account; refusing to promote it',
    );
}

export type AdminResult = 'created' | 'existing';

/**
 * Creates the SUPER_ADMIN account. An existing account is never modified: its password is left alone, and an account
 * that is not already an ADMIN is refused rather than silently promoted.
 */
export async function ensureAdmin(
  prisma: Pick<PrismaClient, 'user' | 'adminMember'>,
  admin: AdminInput,
): Promise<AdminResult> {
  const existing = await prisma.user.findUnique({
    where: { email: admin.email },
    select: { id: true, role: true },
  });
  if (existing && existing.role !== Role.ADMIN) {
    throw new Refusal(
      'ADMIN_EMAIL belongs to an existing non-admin account; refusing to promote it',
    );
  }
  const user =
    existing ??
    (await prisma.user.create({
      data: {
        email: admin.email,
        passwordHash: await hashPassword(admin.password),
        role: Role.ADMIN,
        name: 'Platform Admin',
        emailVerified: true,
      },
    }));
  // A14: every admin account has a membership; the bootstrap admin is the first super admin.
  await prisma.adminMember.upsert({
    where: { userId: user.id },
    create: { userId: user.id, role: AdminRole.SUPER_ADMIN },
    update: {},
  });
  return existing ? 'existing' : 'created';
}
