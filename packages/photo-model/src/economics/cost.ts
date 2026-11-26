/**
 * OC-12 S2 (plan rule 39): what one vendor model costs us, and which price covers it. The price is a variable: the Pro
 * plan's 999 TL is not final. Every default carries its source; `assumption: true` marks a number that was not measured.
 * Pure arithmetic, no I/O.
 */

export interface CostItem {
  /** What the line is (a call, the server's minutes, the storage). */
  name: string;
  /** USD per model at the typical (p50) and the worst case. */
  usd: { typical: number; worst: number };
  source: string;
  assumption: boolean;
}

export interface CostInputs {
  /** AI calls per model, each with its own USD per call and calls per model. */
  calls: { name: string; usdPerCall: { typical: number; worst: number }; perModel: number; source: string; assumption: boolean }[];
  /** Share of models that need a second full attempt (a re-shot or a second round), 0..1. */
  retryShare: number;
  /** Server minutes per model and what one minute costs us. */
  server: { minutesPerModel: number; usdPerMinute: number; source: string; assumption: boolean };
  /** Stored megabytes per model, the price per GB-month and the months we pay for. */
  storage: { mbPerModel: number; usdPerGbMonth: number; months: number; source: string; assumption: boolean };
}

export interface PriceInputs {
  /** TRY per USD. */
  tryPerUsd: number;
  /** Share the payment provider keeps, 0..1. */
  paymentFeeShare: number;
  /** The margin we want above cost, 0..1 (0.3 = cost is 70 % of the net price). */
  targetMargin: number;
}

export interface CostReport {
  items: CostItem[];
  /** USD per accepted model, retries included. */
  usd: { typical: number; worst: number };
  try: { typical: number; worst: number };
  /** The per-model price (TRY, before the payment fee) that leaves the target margin: from the typical to the worst cost. */
  priceRangeTry: { low: number; high: number };
  /** How many models a monthly subscription of `subscriptionTry` covers at the typical and the worst cost (with the margin). */
  modelsCovered: (subscriptionTry: number) => { typical: number; worst: number };
}

const round = (value: number, digits = 4): number => Math.round(value * 10 ** digits) / 10 ** digits;

export function modelCost(cost: CostInputs, price: PriceInputs): CostReport {
  if (cost.retryShare < 0 || cost.retryShare > 1) throw new RangeError('retryShare must be within 0..1');
  if (price.paymentFeeShare < 0 || price.paymentFeeShare >= 1) throw new RangeError('paymentFeeShare must be within 0..1 (exclusive of 1)');
  if (price.targetMargin < 0 || price.targetMargin >= 1) throw new RangeError('targetMargin must be within 0..1 (exclusive of 1)');
  if (!(price.tryPerUsd > 0)) throw new RangeError('tryPerUsd must be positive');
  const retry = 1 + cost.retryShare;
  const items: CostItem[] = cost.calls.map((call) => ({
    name: call.name,
    usd: { typical: call.usdPerCall.typical * call.perModel * retry, worst: call.usdPerCall.worst * call.perModel * retry },
    source: call.source, assumption: call.assumption,
  }));
  const serverUsd = cost.server.minutesPerModel * cost.server.usdPerMinute * retry;
  items.push({ name: 'server', usd: { typical: serverUsd, worst: serverUsd }, source: cost.server.source, assumption: cost.server.assumption });
  const storageUsd = (cost.storage.mbPerModel / 1024) * cost.storage.usdPerGbMonth * cost.storage.months;
  items.push({ name: 'storage', usd: { typical: storageUsd, worst: storageUsd }, source: cost.storage.source, assumption: cost.storage.assumption });
  const typical = items.reduce((sum, item) => sum + item.usd.typical, 0);
  const worst = items.reduce((sum, item) => sum + item.usd.worst, 0);
  // Net price after the fee must be cost / (1 - margin); the vendor's price is that over (1 - fee).
  const priceFor = (usd: number) => (usd * price.tryPerUsd) / (1 - price.targetMargin) / (1 - price.paymentFeeShare);
  const low = priceFor(typical);
  const high = priceFor(worst);
  return {
    items: items.map((item) => ({ ...item, usd: { typical: round(item.usd.typical), worst: round(item.usd.worst) } })),
    usd: { typical: round(typical), worst: round(worst) },
    try: { typical: round(typical * price.tryPerUsd, 2), worst: round(worst * price.tryPerUsd, 2) },
    priceRangeTry: { low: Math.ceil(low), high: Math.ceil(high) },
    modelsCovered: (subscriptionTry: number) => ({
      typical: low > 0 ? Math.floor(subscriptionTry / low) : Number.POSITIVE_INFINITY,
      worst: high > 0 ? Math.floor(subscriptionTry / high) : Number.POSITIVE_INFINITY,
    }),
  };
}

/**
 * The measured-skeleton route's calls per model (OC-12 §2), with today's measured prices where they exist. To be replaced
 * by the experiments' own ledger numbers (D2–D6).
 */
export const SKELETON_ROUTE_COSTS: CostInputs = {
  calls: [
    { name: 'pre-check (Haiku)', usdPerCall: { typical: 0.0023, worst: 0.03 }, perModel: 1,
      source: 'oc_test_1115 ai_calls 2026-11-26 (0.0023); OC-08 §3a estimate 0.02-0.03', assumption: false },
    { name: 'structure and materials (Opus)', usdPerCall: { typical: 0.11, worst: 0.31 }, perModel: 1,
      source: 'OC-10a part 0: draft call p50 0.11, max 0.31 USD', assumption: false },
    { name: 'fit check look (Opus)', usdPerCall: { typical: 0.135, worst: 0.36 }, perModel: 2,
      source: 'refine look 0.1349 USD (run 9d47ef80); worst case 0.36 (refine-plan.ts); two looks per model is an assumption', assumption: true },
    { name: 'judge (Opus)', usdPerCall: { typical: 0.1164, worst: 0.32 }, perModel: 1,
      source: 'oc_test_1115 2026-11-26 (0.1164); worst case 0.32 (refine-plan.ts judgeWorstCase)', assumption: false },
  ],
  retryShare: 0.3,
  server: { minutesPerModel: 5, usdPerMinute: 0.002, source: 'assumption: own PC, about 0.12 USD/hour power and wear', assumption: true },
  storage: { mbPerModel: 25, usdPerGbMonth: 0.015, months: 24,
    source: 'GLB ≤5 MB + mobile GLB + USDZ + 12 frames ≤2 MB (frames kept 30 days); R2 list price 0.015 USD/GB-month (assumption, not checked today)', assumption: true },
};

/** 2026-11-19 close (uzmanpara), a fee and margin to be set by the owner (assumptions). */
export const DEFAULT_PRICE: PriceInputs = { tryPerUsd: 50.4, paymentFeeShare: 0.03, targetMargin: 0.3 };
