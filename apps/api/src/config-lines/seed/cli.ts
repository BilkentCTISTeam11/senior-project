import { NestFactory } from '@nestjs/core';
import { type INestApplicationContext } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ConfigLinesService } from '../config-lines.service';
import { loadRenodaStandardLine, type SeedLineData } from './line-data';
import { describeSeedError, runLineSeed, type LineSeedOptions, type SeedResult } from './line-seed';
import { ConfigLineSeedModule } from './seed.module';

/**
 * CV3-02 §11 — seeds the frozen Renoda standard line (`packages/catalog-manifest/data/renoda-standard-line.v1.json`).
 *
 *   pnpm --filter @keyif/api config-line:seed --actor-email <admin> --expect-database <name> [--apply] [--activate] [--revise-templates]
 *   node /app/api/dist/config-lines/seed/cli.js --actor-email <admin> --expect-database keyif [--apply] [--activate]   (API image)
 *
 * Live: docs/tasks/catalog/CV3-02c-seed-runbook.md (backup first, the owner's go, dry run → apply → activate).
 * `--revise-templates` reverts seed templates whose current payload or default size differs from the data (an admin
 * edit, on live); without it such differences are notes and nothing is written for them.
 *
 * The local script builds first (`nest build`): the Nest context needs decorator metadata, which tsx does not emit.
 * The development seed (`prisma/seed.ts`) runs the same `runLineSeed` with the services wired by hand.
 *
 * Dry run unless `--apply`. Reads its configuration like the API (process environment, then `.env` files through
 * AppConfigModule). Prints the target database name, the plan as JSON and a summary; never credentials. A live run
 * needs the owner's go and a manual backup first. Exit codes: 0 done, 1 refused or failed, 2 bad arguments.
 */
export function parseArgs(argv: readonly string[]): LineSeedOptions {
  let actorEmail: string | undefined;
  let expectDatabase: string | undefined;
  let apply = false;
  let activate = false;
  let reviseTemplates = false;
  const value = (arg: string, i: number): [string, number] => {
    const v = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[i + 1];
    if (!v || v.startsWith('--')) throw new Error(`${arg.split('=')[0]} needs a value`);
    return [v, arg.includes('=') ? i : i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--apply') apply = true;
    else if (arg === '--activate') activate = true;
    else if (arg === '--revise-templates') reviseTemplates = true;
    else if (arg === '--actor-email' || arg.startsWith('--actor-email=')) [actorEmail, i] = value(arg, i);
    else if (arg === '--expect-database' || arg.startsWith('--expect-database=')) [expectDatabase, i] = value(arg, i);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!actorEmail) throw new Error('--actor-email is required (an active ADMIN account)');
  if (!expectDatabase) throw new Error('--expect-database is required (the database name the run must reach)');
  return { actorEmail, expectDatabase, apply, activate, reviseTemplates };
}

/** Runs the seed in its own application context and closes it. Throws what `runLineSeed` throws. */
export async function seedInContext(
  options: LineSeedOptions,
  log: (line: string) => void = (line) => console.log(line),
  data?: SeedLineData,
): Promise<SeedResult> {
  const lineData = data ?? loadRenodaStandardLine();
  // abortOnError false: an initialisation error is thrown to the caller (printed by `main`), never `process.exit`.
  const app: INestApplicationContext = await NestFactory.createApplicationContext(ConfigLineSeedModule, { logger: ['error', 'warn'], abortOnError: false });
  try {
    return await runLineSeed(
      { prisma: app.get(PrismaService), lines: app.get(ConfigLinesService), databaseUrl: app.get(AppConfigService).get('DATABASE_URL') },
      lineData,
      options,
      log,
    );
  } finally {
    await app.close();
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let options: LineSeedOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  try {
    await seedInContext(options);
    return 0;
  } catch (error) {
    console.error(`config-line seed failed: ${describeSeedError(error)}`);
    return 1;
  }
}

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
