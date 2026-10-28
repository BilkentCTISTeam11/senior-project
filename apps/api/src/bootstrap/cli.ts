import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { runBootstrap, type BootstrapOptions } from './bootstrap';
import { describeError } from './refusal';

/**
 * `node dist/bootstrap/cli.js [--expect-database NAME] [--create-admin] [--sync-plans] [--no-rooms]` (the API image) or `pnpm --filter @keyif/api seed:bootstrap`.
 * Reads DATABASE_URL, NODE_ENV, PLAN_FREE_* (and ADMIN_EMAIL / ADMIN_PASSWORD, only with --create-admin) from the process
 * environment only (no .env file is loaded here). Prints the target database name (never the credentials) and what it did.
 */
export function parseArgs(argv: readonly string[]): BootstrapOptions {
  const options: BootstrapOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--sync-plans') options.syncPlans = true;
    else if (arg === '--no-rooms') options.rooms = false;
    else if (arg === '--create-admin') options.createAdmin = true;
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
  let options: BootstrapOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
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

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
