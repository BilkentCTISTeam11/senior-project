import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { runBootstrap, type BootstrapOptions } from './bootstrap';
import { describeError } from './refusal';
import { resetMfa } from '../auth/mfa/mfa-reset';

/**
 * `node dist/bootstrap/cli.js [--expect-database NAME] [--create-admin] [--sync-plans] [--no-rooms]` (the API image) or `pnpm --filter @keyif/api seed:bootstrap`.
 * Reads DATABASE_URL, NODE_ENV, PLAN_FREE_* (and ADMIN_EMAIL / ADMIN_PASSWORD, only with --create-admin) from the process
 * environment only (no .env file is loaded here). Prints the target database name (never the credentials) and what it did.
 *
 * `node dist/bootstrap/cli.js --reset-mfa EMAIL [--expect-database NAME]` (M2): removes that admin's sign-in code and recovery
 * codes and closes their sessions, for the last super admin who lost the phone and the recovery codes (anyone else is reset by
 * another super admin in the console). Does nothing else; recorded in the audit log.
 */
export function parseArgs(argv: readonly string[]): BootstrapOptions & { resetMfa?: string } {
  const options: BootstrapOptions & { resetMfa?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--sync-plans') options.syncPlans = true;
    else if (arg === '--no-rooms') options.rooms = false;
    else if (arg === '--create-admin') options.createAdmin = true;
    else if (arg === '--reset-mfa' || arg.startsWith('--reset-mfa=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--reset-mfa needs an e-mail address');
      options.resetMfa = value.trim().toLowerCase();
    }
    else if (arg === '--expect-database' || arg.startsWith('--expect-database=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!value || value.startsWith('--'))
        throw new Error('--expect-database needs a database name');
      options.expectDatabase = value;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env = process.env,
): Promise<number> {
  const url = env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    return 1;
  }
  let options: BootstrapOptions & { resetMfa?: string };
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  if (options.resetMfa) {
    try {
      return await resetMfaCli(prisma, options.resetMfa, options.expectDatabase);
    } catch (error) {
      console.error(`reset-mfa failed: ${describeError(error)}`);
      return 1;
    } finally {
      await prisma.$disconnect();
    }
  }
  try {
    const summary = await runBootstrap(prisma, env, options, (db) =>
      console.log(`bootstrap: database=${db} NODE_ENV=${env.NODE_ENV ?? '(unset)'}`),
    );
    console.log(
      `plans: created [${summary.plans.created.join(', ')}] updated [${summary.plans.updated.join(', ')}] kept [${summary.plans.kept.join(', ')}]`,
    );
    console.log(
      summary.roomTemplates === 'skipped'
        ? 'room templates: skipped'
        : `room templates: ${summary.roomTemplates.templates} upserted, ${summary.roomTemplates.openings} openings`,
    );
    console.log(`admin: ${summary.admin}`);
    return 0;
  } catch (error) {
    console.error(`bootstrap failed: ${describeError(error)}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

/** M2: the server-side way back in for the last super admin (see the file comment). */
export async function resetMfaCli(prisma: PrismaClient, email: string, expectDatabase?: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  const db = rows[0]?.db ?? '(unknown)';
  console.log(`reset-mfa: database=${db}`);
  if (expectDatabase && expectDatabase !== db) {
    console.error(`reset-mfa: refused, the database is ${db}, not ${expectDatabase}`);
    return 2;
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, name: true, role: true, deletedAt: true } });
  if (!user || user.deletedAt || user.role !== 'ADMIN') {
    console.error('reset-mfa: no admin account with that e-mail');
    return 1;
  }
  const out = await prisma.$transaction(async (tx) => {
    const result = await resetMfa(tx, user.id);
    await tx.adminAuditLog.create({
      data: { actorId: user.id, action: 'admin.mfa_reset_cli', targetType: 'admin', targetId: user.id, targetLabel: user.name, metadata: result },
    });
    return result;
  });
  console.log(`reset-mfa: ${out.hadFactor ? 'sign-in code removed' : 'no sign-in code was set up'}, ${out.sessionsClosed} session(s) closed`);
  return 0;
}

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
