import {
  PlanAudience,
  PlanPeriod,
  type Prisma,
  type PrismaClient,
} from '../generated/prisma/client';
import { Refusal } from './refusal';

/**
 * The plan catalogue. ONE definition, used by the development seed (`prisma/seed.ts`) and by the production
 * bootstrap (`src/bootstrap/cli.ts`), so the two cannot drift. Registration needs the default END_USER and VENDOR
 * plan (`AuthService.defaultPlan`), the importer needs `vendor_free`.
 */

/** P7 (D3): the default VENDOR plan of a self-registered vendor; zero listings, the account waits for approval. */
export const VENDOR_APPLICATION_PLAN = 'vendor_application';
/** The plan of the imported and platform vendors (catalogue importer, platform line owner). Not public. */
export const VENDOR_PLATFORM_PLAN = 'vendor_free';
export type PlanDefinitionSeed = Omit<
  Prisma.PlanDefinitionUncheckedCreateInput,
  'id' | 'createdAt'
> & {
  code: string;
  audience: PlanAudience;
};

const num = (env: NodeJS.ProcessEnv, key: string, fallback: number): number => {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
};

/** `env` supplies the PLAN_FREE_* quota overrides; pass an empty object for the pure defaults. */
export function planDefinitions(env: NodeJS.ProcessEnv = process.env): PlanDefinitionSeed[] {
  return [
    {
      code: 'user_free',
      audience: PlanAudience.END_USER,
      name: 'Ücretsiz',
      period: PlanPeriod.NONE,
      price: 0,
      roomQuota: num(env, 'PLAN_FREE_USER_ROOMS', 3),
      buildingQuota: 0,
      designQuota: num(env, 'PLAN_FREE_USER_DESIGNS', 3),
      placementQuota: num(env, 'PLAN_FREE_USER_PLACEMENTS', 100),
      captureEnabled: true,
      aiEnabled: true,
      // AI-12 F5: aiAllowance is per UTC month for every END_USER plan.
      aiAllowance: 10,
      aiDailyAttempts: 10,
      aiMonthlyCostCapCents: 50,
      chatEnabled: true,
      chatTiers: ['fast', 'balanced'],
      chatMonthlyCredits: 300,
      chatDailyMessages: 30,
      bakeMaxResolution: 1024,
      bakeMaxPerDesign: 2,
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
      buildingQuota: 3,
      designQuota: 30,
      placementQuota: 200,
      captureEnabled: true,
      aiEnabled: true,
      aiAllowance: 300,
      aiDailyAttempts: 30,
      aiMonthlyCostCapCents: 200,
      chatEnabled: true,
      chatTiers: ['fast', 'balanced', 'strong'],
      chatMonthlyCredits: 3000,
      chatDailyMessages: 200,
      bakeMaxResolution: 2048,
      bakeMaxPerDesign: 5,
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
      buildingQuota: 3,
      designQuota: 30,
      placementQuota: 200,
      captureEnabled: true,
      aiEnabled: true,
      aiAllowance: 300,
      aiDailyAttempts: 30,
      aiMonthlyCostCapCents: 200,
      chatEnabled: true,
      chatTiers: ['fast', 'balanced', 'strong'],
      chatMonthlyCredits: 3000,
      chatDailyMessages: 200,
      bakeMaxResolution: 2048,
      bakeMaxPerDesign: 5,
      isDefault: false,
      sortOrder: 2,
    },
    {
      // P7 (D3): what a self-registered vendor gets. Not a plan offer: nothing to list, no AI, no model requests,
      // hidden from every plan list. Explicit zeros, because null means unlimited.
      code: VENDOR_APPLICATION_PLAN,
      audience: PlanAudience.VENDOR,
      name: 'Başvuru',
      period: PlanPeriod.NONE,
      price: 0,
      listingQuota: 0,
      modelQuota: 0,
      aiEnabled: false,
      aiAllowance: 0,
      visualSearchQuota: 0,
      isDefault: true,
      isPublic: false,
      sortOrder: -1,
    },
    {
      // Imported and platform vendors only (the catalogue importer, the platform line owner). Never offered.
      code: VENDOR_PLATFORM_PLAN,
      audience: PlanAudience.VENDOR,
      name: 'Satıcı Başlangıç',
      period: PlanPeriod.NONE,
      price: 0,
      listingQuota: num(env, 'PLAN_FREE_VENDOR_LISTINGS', 10),
      modelQuota: 1,
      aiEnabled: true,
      aiAllowance: 10,
      visualSearchQuota: 100,
      isDefault: false,
      isPublic: false,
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
}

/** Why a plan list is unusable; empty when it satisfies what registration and the importer need. */
export function planDefinitionProblems(plans: readonly PlanDefinitionSeed[]): string[] {
  const problems: string[] = [];
  const codes = new Set<string>();
  for (const p of plans) {
    if (codes.has(p.code)) problems.push(`duplicate code ${p.code}`);
    codes.add(p.code);
  }
  for (const audience of [PlanAudience.END_USER, PlanAudience.VENDOR]) {
    const defaults = plans.filter((p) => p.audience === audience && p.isDefault);
    if (defaults.length !== 1)
      problems.push(`${audience} needs exactly one default plan, found ${defaults.length}`);
  }
  if (!codes.has(VENDOR_PLATFORM_PLAN))
    problems.push('vendor_free is missing (the catalogue importer needs it)');
  // D3: no free plan is offered and a sign-up is an application, so the VENDOR default must be the application plan.
  const vendorDefault = plans.find((p) => p.audience === PlanAudience.VENDOR && p.isDefault);
  if (vendorDefault && vendorDefault.code !== VENDOR_APPLICATION_PLAN)
    problems.push(`the VENDOR default must be ${VENDOR_APPLICATION_PLAN}, found ${vendorDefault.code}`);
  for (const p of plans)
    if (p.isDefault && p.audience === PlanAudience.VENDOR && (p.isPublic ?? true))
      problems.push(`${p.code} is the VENDOR default and must not be public`);
  return problems;
}

export interface SeedPlansResult {
  created: string[];
  updated: string[];
  kept: string[];
}

/**
 * `mode: 'create-only'` (the production default) inserts the missing codes and leaves existing rows alone, so an admin's
 * edits in the plan screen survive a re-run. `'sync'` overwrites every listed field of an existing row (the
 * development seed's behaviour).
 */
export async function seedPlans(
  prisma: Pick<PrismaClient, 'planDefinition'>,
  mode: 'create-only' | 'sync' = 'sync',
  env: NodeJS.ProcessEnv = process.env,
): Promise<SeedPlansResult> {
  const plans = planDefinitions(env);
  const problems = planDefinitionProblems(plans);
  if (problems.length) throw new Refusal(`Invalid plan definitions: ${problems.join('; ')}`);
  const result: SeedPlansResult = { created: [], updated: [], kept: [] };
  for (const plan of plans) {
    const existing = await prisma.planDefinition.findUnique({
      where: { code: plan.code },
      select: { id: true },
    });
    if (!existing) {
      await prisma.planDefinition.create({ data: plan });
      result.created.push(plan.code);
    } else if (mode === 'sync') {
      await prisma.planDefinition.update({ where: { code: plan.code }, data: plan });
      // The flag moved to another plan since the last run: exactly one default per audience must remain.
      if (plan.isDefault)
        await prisma.planDefinition.updateMany({
          where: { audience: plan.audience, isDefault: true, code: { not: plan.code } },
          data: { isDefault: false },
        });
      result.updated.push(plan.code);
    } else {
      result.kept.push(plan.code);
    }
  }
  return result;
}

/**
 * The database, not the code list, decides what registration finds: exactly one default plan per audience.
 * Throws (after the plan writes) when an admin-made default sits next to ours or the default flag was turned off.
 */
export async function assertOneDefaultPerAudience(
  prisma: Pick<PrismaClient, 'planDefinition'>,
): Promise<void> {
  const problems: string[] = [];
  for (const audience of [PlanAudience.END_USER, PlanAudience.VENDOR]) {
    const codes = (
      await prisma.planDefinition.findMany({
        where: { audience, isDefault: true },
        select: { code: true },
        orderBy: { code: 'asc' },
      })
    ).map((p) => p.code);
    if (codes.length !== 1)
      problems.push(
        `${audience}: ${codes.length} default plans [${codes.join(', ')}], expected exactly 1`,
      );
  }
  if (problems.length)
    throw new Refusal(
      `Registration would still fail or be ambiguous: ${problems.join('; ')}. Fix the default flag in the plan screen, or re-run with --sync-plans.`,
    );
}
