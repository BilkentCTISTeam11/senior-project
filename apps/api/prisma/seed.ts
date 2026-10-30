/**
 * Development seed. Idempotent: safe to re-run.
 * Faz 0: plan definitions + admin account. Faz 2 adds categories, vendors, products, rooms.
 * CV3-02c: the Renoda standard kitchen line (activated, the dev admin as actor) and the "CV3 perf — U mutfak" design.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { hashPassword } from '../src/auth/password';
import { config as loadEnv } from 'dotenv';
import { AdminRole, PrismaClient, Role } from '../src/generated/prisma/client';
import { seedPlans } from '../src/bootstrap/plans';
import { loadRenodaStandardLine } from '../src/config-lines/seed/line-data';
import { runLineSeed } from '../src/config-lines/seed/line-seed';
import { devKitchenServices, seedPerfKitchen } from './dev/perf-kitchen';
import { seedCatalog } from './seed/catalog';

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
  const password = process.env.ADMIN_PASSWORD ?? 'admin12345';
  const passwordHash = await hashPassword(password);
  const admin = await prisma.user.upsert({
    where: { email },
    create: { email, passwordHash, role: Role.ADMIN, name: 'Platform Admin', emailVerified: true },
    update: { role: Role.ADMIN, emailVerified: true },
  });
  // A14: every admin account has a membership; the seed admin is the first super admin.
  await prisma.adminMember.upsert({
    where: { userId: admin.id },
    create: { userId: admin.id, role: AdminRole.SUPER_ADMIN },
    update: {},
  });
  console.log(`admin: ${email}`);
}

async function main(): Promise<void> {
  // The development seed creates the legacy demo vendors (public password) and an admin with default credentials.
  if (process.env.NODE_ENV === 'production')
    throw new Error(
      'Refusing to run the development seed with NODE_ENV=production; use seed:bootstrap',
    );
  await seedPlansStep();
  await seedAdmin();
  await seedCatalog(prisma);
  await seedKitchenLine();
}

/** CV3-02c: the line seed through the real service (as the CLI does), then the 02b performance design (dev only). */
async function seedKitchenLine(): Promise<void> {
  const services = devKitchenServices();
  try {
    const database = new URL(services.databaseUrl).pathname.replace(/^\//, '');
    await runLineSeed(
      { prisma: services.prisma, lines: services.lines, databaseUrl: services.databaseUrl },
      loadRenodaStandardLine(),
      { actorEmail: ADMIN_EMAIL, apply: true, activate: true, expectDatabase: database },
      (line) => console.log(line),
    );
    const { designId, userEmail } = await seedPerfKitchen(services);
    console.log(`perf design: /editor/${designId} (sign in as ${userEmail})`);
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
