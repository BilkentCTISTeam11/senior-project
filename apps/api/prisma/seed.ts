/**
 * Development seed. Idempotent: safe to re-run.
 * Faz 0: plan definitions + admin account. Faz 2 adds categories, vendors, products, rooms.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { hashPassword } from '../src/auth/password';
import { config as loadEnv } from 'dotenv';
import { AdminRole, PlanAudience, PlanPeriod, PrismaClient, Role } from '../src/generated/prisma/client';
import { seedCatalog } from './seed/catalog';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const num = (key: string, fallback: number): number => {
  const v = Number(process.env[key]);
  return Number.isFinite(v) ? v : fallback;
};

async function seedPlans(): Promise<void> {
  const plans = [
    {
      code: 'user_free',
      audience: PlanAudience.END_USER,
      name: 'Ücretsiz',
      period: PlanPeriod.NONE,
      price: 0,
      roomQuota: num('PLAN_FREE_USER_ROOMS', 1),
      designQuota: num('PLAN_FREE_USER_DESIGNS', 1),
      placementQuota: num('PLAN_FREE_USER_PLACEMENTS', 15),
      captureEnabled: false,
      aiEnabled: false,
      aiAllowance: 0,
      isDefault: true,
      sortOrder: 0,
    },
    {
      code: 'user_premium_monthly',
      audience: PlanAudience.END_USER,
      name: 'Premium (Aylık)',
      period: PlanPeriod.MONTHLY,
      price: 149,
      roomQuota: 10,
      designQuota: 30,
      placementQuota: 200,
      captureEnabled: true,
      aiEnabled: true,
      aiAllowance: 50,
      isDefault: false,
      sortOrder: 1,
    },
    {
      code: 'user_premium_annual',
      audience: PlanAudience.END_USER,
      name: 'Premium (Yıllık)',
      period: PlanPeriod.ANNUAL,
      price: 1490,
      roomQuota: 10,
      designQuota: 30,
      placementQuota: 200,
      captureEnabled: true,
      aiEnabled: true,
      aiAllowance: 600,
      isDefault: false,
      sortOrder: 2,
    },
    {
      code: 'vendor_free',
      audience: PlanAudience.VENDOR,
      name: 'Satıcı Başlangıç',
      period: PlanPeriod.NONE,
      price: 0,
      listingQuota: num('PLAN_FREE_VENDOR_LISTINGS', 10),
      modelQuota: 1,
      aiEnabled: true,
      aiAllowance: 10,
      visualSearchQuota: 100,
      isDefault: true,
      sortOrder: 0,
    },
    {
      code: 'vendor_pro_monthly',
      audience: PlanAudience.VENDOR,
      name: 'Satıcı Pro (Aylık)',
      period: PlanPeriod.MONTHLY,
      price: 999,
      listingQuota: 200,
      modelQuota: 5,
      aiEnabled: true,
      aiAllowance: 30,
      visualSearchQuota: 500,
      isDefault: false,
      sortOrder: 1,
    },
    {
      code: 'vendor_pro_annual',
      audience: PlanAudience.VENDOR,
      name: 'Satıcı Pro (Yıllık)',
      period: PlanPeriod.ANNUAL,
      price: 9990,
      listingQuota: 200,
      modelQuota: 5,
      aiEnabled: true,
      aiAllowance: 30,
      visualSearchQuota: 500,
      isDefault: false,
      sortOrder: 2,
    },
  ];

  for (const plan of plans) {
    await prisma.planDefinition.upsert({
      where: { code: plan.code },
      create: plan,
      update: plan,
    });
  }
  console.log(`plans: ${plans.length} upserted`);
}

async function seedAdmin(): Promise<void> {
  const email = process.env.ADMIN_EMAIL ?? 'admin@keyif.local';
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
  await seedPlans();
  await seedAdmin();
  await seedCatalog(prisma);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
