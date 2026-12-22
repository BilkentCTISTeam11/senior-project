/**
 * S6 §4.1 — the plan and credit catalogue (owner's revenue model, 2026-12-07/08). Pure TypeScript, no DB, no Prisma:
 * `bootstrap/plans.ts` builds the plan rows from it, the credit service and `GET /plans` read the job costs from it.
 *
 * The data migration `prisma/migrations/20261208121000_s6_plans_credits/migration.sql` writes the same plan values to
 * existing databases (production bootstrap is create-only); `catalogue.spec.ts` checks that the two agree.
 */

/** Hızlı, Otomatik, Dengeli, Güçlü. */
export const AI_MODES = ['fast', 'auto', 'balanced', 'strong'] as const;
export type AiMode = (typeof AI_MODES)[number];
export const DEFAULT_AI_MODE: AiMode = 'auto';

export const CREDIT_JOBS = ['room_design', 'product_suggestion', 'chat_message', 'realistic_image'] as const;
export type CreditJob = (typeof CREDIT_JOBS)[number];

/** Credits one job costs per mode (owner's table). */
export const CREDIT_COSTS: Readonly<Record<CreditJob, Readonly<Record<AiMode, number>>>> = {
  room_design: { fast: 1, auto: 2, balanced: 4, strong: 14 },
  product_suggestion: { fast: 1, auto: 1, balanced: 2, strong: 5 },
  chat_message: { fast: 1, auto: 1, balanced: 2, strong: 3 },
  realistic_image: { fast: 4, auto: 4, balanced: 4, strong: 7 },
};

/**
 * Modes a job can actually run with today; a mode outside this list answers MODE_UNAVAILABLE (§4.4). The propose pipeline
 * runs one model and does not route by mode, so room design and product suggestion offer `auto` only: fast, balanced and
 * strong open (with their CREDIT_COSTS prices) once the pipeline routes by mode. Realistic image has no server job yet.
 */
export const JOB_MODES: Readonly<Record<CreditJob, readonly AiMode[]>> = {
  room_design: ['auto'],
  product_suggestion: ['auto'],
  chat_message: ['fast', 'auto', 'balanced', 'strong'],
  realistic_image: [],
};

/**
 * S6 §4.4: provider-cost ceiling of ONE chat turn (router, every tool round, delegate and visual_search together) in
 * micro-USD, per chosen mode. A turn costs a fixed number of credits, so this bounds what one paid message may burn; the
 * user's monthly `aiMonthlyCostCapCents` stays the margin guard on top (the turn budget is the smaller of the two).
 *
 * Owner-approved ceilings. At 25K input and 4K output tokens the current price table reserves $0.005125 for Haiku,
 * $0.1025 for Sonnet and $0.205 for Opus. Automatic chooses an affordable model before the first reply. Every call
 * still compares the counted prompt and maximum output with the remaining turn budget.
 */
export const CHAT_TURN_COST_CAP_MICRO_USD: Readonly<Record<AiMode, bigint>> = {
  fast: 10_000n,
  auto: 30_000n,
  balanced: 130_000n,
  strong: 260_000n,
};

/** Add-on credits: blocks of 100 at $6 / 309 TL; web usage billing stops at the user's cap (default $20). */
export const ADDON = {
  blockCredits: 100,
  blockPriceUsdCents: 600,
  blockPriceTry: 309,
  webUsageCapUsdCents: 2000,
} as const;

/** Vendors: one product scan costs 10 scan credits; unused scan credits accumulate for up to 3 months. */
export const VENDOR_SCAN = { creditsPerProductScan: 10, carryMonths: 3 } as const;

/**
 * S6-5: the work that draws scan credits (owner Q2: only work our own infrastructure does; uploading a ready 3D file is free,
 * Tier 1 model requests keep `modelQuota`). `image_to_3d` costs the same as a product scan for now: PROVISIONAL until the
 * owner prices it (the generation endpoint is not in this repo yet). The `photo_model_*` kinds are the photo-model rounds (owner,
 * 2026-12-13/14; the first correction of a run is free and never charged). Values are held by a CHECK in the migration.
 */
export const VENDOR_SCAN_KINDS = ['product_scan', 'image_to_3d', 'photo_model_fast', 'photo_model_detailed', 'photo_model_revision'] as const;
export type VendorScanKind = (typeof VENDOR_SCAN_KINDS)[number];
export const VENDOR_SCAN_COSTS: Readonly<Record<VendorScanKind, number>> = {
  product_scan: VENDOR_SCAN.creditsPerProductScan,
  image_to_3d: VENDOR_SCAN.creditsPerProductScan,
  photo_model_fast: 10,
  photo_model_detailed: 20,
  photo_model_revision: 5,
};

/** Paid checkout stays off until the owner opens it. */
export const PAYMENTS_ENABLED_DEFAULT = false;

/** Router tiers (internal cap for `auto` and delegate, never shown to users). */
export const CHAT_TIERS = ['fast', 'balanced', 'strong'] as const;
export type ChatTier = (typeof CHAT_TIERS)[number];

export type UserTier = 'free' | 'plus' | 'pro' | 'studio';
export type VendorTier = 'pro' | 'business';

export interface UserPlanSpec {
  /** Display name stem; the plan rows add "(Aylık)" / "(Yıllık)" for paid plans. */
  name: string;
  /** Fixed TL price per month, VAT included; null for the free plan. */
  monthlyTry: number | null;
  /** Fixed TL price per year, VAT included (owner Q4, 2026-12-08: 10 × the monthly TL price); null for free. */
  annualTry: number | null;
  monthlyUsdCents: number | null;
  annualUsdCents: number | null;
  /** The plan's monthly credit pool (annual plans grant the same amount every month). Admin-editable in the DB. */
  monthlyCredits: number;
  modes: readonly AiMode[];
  rooms: number;
  placementsPerRoom: number;
  placementsTotal: number;
  /**
   * Hidden safety limits (not plan features, never on the public plan list; admin-editable plan columns):
   * - `aiMonthlyCostCapCents`: 30 % of the monthly USD price (free: 50¢), the provider-cost guard that protects the
   *   margin (Studio's 1,500 credits may exceed it; the owner can lower `monthly_credits`).
   * - `aiDailyAttempts`, `chatDailyMessages`: abuse caps per UTC day.
   * - `chatTiers`: the router's internal cap for `auto` and delegate.
   */
  aiMonthlyCostCapCents: number;
  aiDailyAttempts: number;
  chatDailyMessages: number;
  chatTiers: readonly ChatTier[];
  /**
   * PRO-V1-1: the Pro tools of docs/strategy/02 §5 (clients and projects, layout plan, PDF sheet, ...) are on. Payment
   * only: it never gives the verified-professional badge, the professional inquiry label or trade prices (those follow
   * an admin-approved professional profile, professional/professional.service.ts).
   */
  proTools: boolean;
}

export const USER_PLANS: Readonly<Record<UserTier, UserPlanSpec>> = {
  free: {
    name: 'Ücretsiz',
    monthlyTry: null,
    annualTry: null,
    monthlyUsdCents: null,
    annualUsdCents: null,
    monthlyCredits: 20,
    modes: ['fast', 'auto'],
    rooms: 3,
    placementsPerRoom: 10,
    placementsTotal: 30,
    aiMonthlyCostCapCents: 50,
    aiDailyAttempts: 10,
    chatDailyMessages: 30,
    chatTiers: ['fast', 'balanced'],
    proTools: false,
  },
  plus: {
    name: 'Plus',
    monthlyTry: 499,
    annualTry: 4990,
    monthlyUsdCents: 999,
    annualUsdCents: 9900,
    monthlyCredits: 200,
    modes: AI_MODES,
    rooms: 20,
    placementsPerRoom: 50,
    placementsTotal: 1000,
    aiMonthlyCostCapCents: 300,
    aiDailyAttempts: 30,
    chatDailyMessages: 200,
    chatTiers: CHAT_TIERS,
    proTools: false,
  },
  pro: {
    name: 'Pro',
    monthlyTry: 999,
    annualTry: 9990,
    monthlyUsdCents: 1999,
    annualUsdCents: 19900,
    monthlyCredits: 400,
    modes: AI_MODES,
    rooms: 60,
    placementsPerRoom: 100,
    placementsTotal: 6000,
    aiMonthlyCostCapCents: 600,
    aiDailyAttempts: 60,
    chatDailyMessages: 400,
    chatTiers: CHAT_TIERS,
    proTools: true,
  },
  studio: {
    name: 'Studio',
    monthlyTry: 2499,
    annualTry: 24990,
    monthlyUsdCents: 4900,
    annualUsdCents: 49000,
    monthlyCredits: 1500,
    modes: AI_MODES,
    rooms: 200,
    placementsPerRoom: 200,
    placementsTotal: 40000,
    aiMonthlyCostCapCents: 1470,
    aiDailyAttempts: 200,
    chatDailyMessages: 1000,
    chatTiers: CHAT_TIERS,
    proTools: true,
  },
};

export interface VendorPlanSpec {
  name: string;
  /** Fixed TRY prices. Annual is ten times the monthly price. */
  monthlyTry: number;
  annualTry: number;
  monthlyUsdCents: number;
  annualUsdCents: number;
  listings: number;
  scanCreditsMonthly: number;
  /** Hidden limits kept from the previous vendor plan: Tier 1 model requests, visual searches, listing assistant. */
  modelQuota: number;
  visualSearchQuota: number;
  aiAllowance: number;
}

/** Vendors: no free plan, no trial (vendor_application / vendor_free stay as hidden non-offers in plans.ts). */
export const VENDOR_PLANS: Readonly<Record<VendorTier, VendorPlanSpec>> = {
  pro: {
    name: 'Satıcı Pro',
    monthlyTry: 2499,
    annualTry: 24990,
    monthlyUsdCents: 4900,
    annualUsdCents: 49000,
    listings: 200,
    scanCreditsMonthly: 200,
    modelQuota: 5,
    visualSearchQuota: 500,
    aiAllowance: 30,
  },
  business: {
    name: 'Satıcı Business',
    monthlyTry: 7599,
    annualTry: 75990,
    monthlyUsdCents: 14900,
    annualUsdCents: 149000,
    listings: 1000,
    scanCreditsMonthly: 700,
    modelQuota: 5,
    visualSearchQuota: 500,
    aiAllowance: 30,
  },
};
