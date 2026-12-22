import {
  PlanAudience,
  PlanPeriod,
  type Prisma,
  type PrismaClient,
} from '../generated/prisma/client';
import { USER_PLANS, VENDOR_PLANS, type UserTier, type VendorTier } from '../billing/catalogue';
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

/** Monthly and annual rows of one paid END_USER tier; the free tier is one row without a period. */
function userPlanRows(tier: UserTier, sortOrder: number): PlanDefinitionSeed[] {
  const spec = USER_PLANS[tier];
  const paid = tier !== 'free';
  const common = {
    audience: PlanAudience.END_USER,
    monthlyCredits: spec.monthlyCredits,
    modes: [...spec.modes],
    roomQuota: spec.rooms,
    // Not in the revenue model: one design per room, buildings bounded by rooms (free: none, as before).
    designQuota: spec.rooms,
    buildingQuota: paid ? spec.rooms : 0,
    placementQuota: spec.placementsPerRoom,
    placementTotalQuota: spec.placementsTotal,
    captureEnabled: true,
    aiEnabled: true,
    // Hidden safety limits (see UserPlanSpec): cost guard, daily caps, router tiers.
    aiMonthlyCostCapCents: spec.aiMonthlyCostCapCents,
    aiDailyAttempts: spec.aiDailyAttempts,
    chatDailyMessages: spec.chatDailyMessages,
    chatTiers: [...spec.chatTiers],
    // S6-1 interim: the legacy columns unchanged code still reads until S6-2 switches to the credit pool (and S6-7
    // drops them): the monthly proposal allowance and the cost-derived chat credit (1 credit = 1/1000 USD of spend).
    aiAllowance: spec.monthlyCredits,
    chatEnabled: true,
    chatMonthlyCredits: spec.monthlyCredits * 10,
    bakeMaxResolution: paid ? 2048 : 1024,
    bakeMaxPerDesign: paid ? 5 : 2,
    proTools: spec.proTools,
    isDefault: !paid,
  } satisfies Partial<PlanDefinitionSeed>;
  if (!paid)
    return [{ ...common, code: 'user_free', name: spec.name, period: PlanPeriod.NONE, price: 0, sortOrder }];
  return [
    {
      ...common,
      code: `user_${tier}_monthly`,
      name: `${spec.name} (Aylık)`,
      period: PlanPeriod.MONTHLY,
      price: spec.monthlyTry!,
      priceUsdCents: spec.monthlyUsdCents,
      sortOrder,
    },
    {
      ...common,
      code: `user_${tier}_annual`,
      name: `${spec.name} (Yıllık)`,
      period: PlanPeriod.ANNUAL,
      price: spec.annualTry!,
      priceUsdCents: spec.annualUsdCents,
      sortOrder: sortOrder + 1,
    },
  ];
}

/** Monthly and annual rows of one paid VENDOR tier. Vendor chat fields stay at the database defaults. */
function vendorPlanRows(tier: VendorTier, sortOrder: number): PlanDefinitionSeed[] {
  const spec = VENDOR_PLANS[tier];
  const common = {
    audience: PlanAudience.VENDOR,
    listingQuota: spec.listings,
    scanCreditsMonthly: spec.scanCreditsMonthly,
    modelQuota: spec.modelQuota,
    aiEnabled: true,
    aiAllowance: spec.aiAllowance,
    visualSearchQuota: spec.visualSearchQuota,
    isDefault: false,
  } satisfies Partial<PlanDefinitionSeed>;
  return [
    {
      ...common,
      code: `vendor_${tier}_monthly`,
      name: `${spec.name} (Aylık)`,
      period: PlanPeriod.MONTHLY,
      price: spec.monthlyTry,
      priceUsdCents: spec.monthlyUsdCents,
      sortOrder,
    },
    {
      ...common,
      code: `vendor_${tier}_annual`,
      name: `${spec.name} (Yıllık)`,
      period: PlanPeriod.ANNUAL,
      price: spec.annualTry,
      priceUsdCents: spec.annualUsdCents,
      sortOrder: sortOrder + 1,
    },
  ];
}

/** The plan rows, built from the catalogue (`billing/catalogue.ts`), the single definition. No env overrides. */
export function planDefinitions(): PlanDefinitionSeed[] {
  return [
    ...userPlanRows('free', 0),
    ...userPlanRows('plus', 1),
    ...userPlanRows('pro', 3),
    ...userPlanRows('studio', 5),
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
      listingQuota: 10,
      modelQuota: 1,
      aiEnabled: true,
      aiAllowance: 10,
      visualSearchQuota: 100,
      isDefault: false,
      isPublic: false,
      sortOrder: 0,
    },
    ...vendorPlanRows('pro', 1),
    ...vendorPlanRows('business', 3),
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
): Promise<SeedPlansResult> {
  const plans = planDefinitions();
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
