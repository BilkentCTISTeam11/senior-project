/**
 * Development seed. Idempotent: safe to re-run.
 * Faz 0: plan definitions + admin account. Faz 2 adds categories, vendors, products, rooms.
 * CV3-02c: the Renoda standard kitchen line (activated, the dev admin as actor) and, opt-in (CV3_PERF_SEED=1 with
 * PERF_PASSWORD, local keyif_cv3* databases only), the "CV3 perf — U mutfak" design.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { hashPassword } from '../src/auth/password';
import { config as loadEnv } from 'dotenv';
import { AdminRole, PrismaClient, Role } from '../src/generated/prisma/client';
import { seedPlans } from '../src/bootstrap/plans';
import { loadRenodaStandardLine } from '../src/config-lines/seed/line-data';
import { runLineSeed } from '../src/config-lines/seed/line-seed';
import { devKitchenServices, perfSeedGate, seedPerfKitchen } from './dev/perf-kitchen';
import { seedPassword } from './dev/seed-credentials';
import { seedCatalog } from './seed/catalog';
import { createEnvLightProfileStorage, seedLightProfiles } from '../src/catalog/seed-light-profiles';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

async function seedPlansStep(): Promise<void> {
  const result = await seedPlans(prisma, 'sync');
  console.log(`plans: ${result.created.length + result.updated.length} upserted`);
}

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@keyif.local';

async function seedAdmin(): Promise<void> {
  const email = ADMIN_EMAIL;
  // No fixed password: ADMIN_PASSWORD, or a random one for this run (printed once below). The password is written on
  // every run, so what the developer holds after `pnpm seed` works on a fresh and on an already-seeded database.
  const password = seedPassword('ADMIN_PASSWORD', process.env.ADMIN_PASSWORD);
  const passwordHash = await hashPassword(password.value);
  const admin = await prisma.user.upsert({
    where: { email },
    create: { email, passwordHash, role: Role.ADMIN, name: 'Platform Admin', emailVerified: true },
    update: { passwordHash, role: Role.ADMIN, emailVerified: true },
  });
  // A14: every admin account has a membership; the seed admin is the first super admin.
  await prisma.adminMember.upsert({
    where: { userId: admin.id },
    create: { userId: admin.id, role: AdminRole.SUPER_ADMIN },
    update: {},
  });
  console.log(`admin: ${email}`);
  if (password.generated)
    console.log(
      `admin password (random, this run only; set ADMIN_PASSWORD in .env to choose your own): ${password.value}`,
    );
}

async function main(): Promise<void> {
  // The development seed creates the legacy demo vendors and an admin; their passwords come from ADMIN_PASSWORD /
  // SEED_VENDOR_PASSWORD or are random per run (printed once). Never on production.
  if (process.env.NODE_ENV === 'production')
    throw new Error(
      'Refusing to run the development seed with NODE_ENV=production; use seed:bootstrap',
    );
  await seedPlansStep();
  await seedAdmin();
  await seedCatalog(prisma);
  const lpStorage = await createEnvLightProfileStorage(process.env);
  const lpResult = await seedLightProfiles(prisma, lpStorage);
  console.log(`light-profiles: ${lpResult.profiles} profiles, ${lpResult.typeMappings} type mappings seeded`);
  await seedKitchenLine();
}

/** CV3-02c: the line seed through the real service (as the CLI does), then the 02b performance design (dev only). */
async function seedKitchenLine(): Promise<void> {
  // Decided before any write: a refused perf target stops the seed here.
  const perf = perfSeedGate(process.env, process.env.DATABASE_URL ?? '');
  const services = devKitchenServices();
  try {
    // Dev only: the expected name comes from the same URL, so this guard only catches a pooler alias mismatch. A live
    // run must name the database independently (`--expect-database keyif`, CV3-02c-seed-runbook.md); never copy this.
    const database = new URL(services.databaseUrl).pathname.replace(/^\//, '');
    await runLineSeed(
      { prisma: services.prisma, lines: services.lines, databaseUrl: services.databaseUrl },
      loadRenodaStandardLine(),
      { actorEmail: ADMIN_EMAIL, apply: true, activate: true, expectDatabase: database },
      (line) => console.log(line),
    );
    if (!perf.run) console.log(perf.message);
    else {
      const { designId, userEmail } = await seedPerfKitchen(services, perf.password);
      console.log(`perf design: /editor/${designId} (sign in as ${userEmail} with PERF_PASSWORD)`);
    }
  } finally {
    await services.prisma.$disconnect();
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
