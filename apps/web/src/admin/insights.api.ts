import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';

/** Faz 6 — overview (A09), analytics (A16), plans and limits (A19), costs and infrastructure (A26). */

export interface Overview {
  generatedAt: string;
  cards: {
    pendingVendors: { count: number; oldestHours: number | null };
    productReview: { count: number; highRisk: number };
    openReports: { count: number; withinTargetPercent: number | null };
    activeVendors: { count: number; approvedThisMonth: number };
  };
  queues: { key: 'vendors' | 'products' | 'reports' | 'appeals'; count: number; oldestHours: number | null; priority: 'HIGH' | 'NORMAL'; to: string }[];
  responseTimes: {
    windowDays: number;
    actual: { vendor: number | null; product: number | null; report: number | null };
    target: { vendor: number; product: number; report: number };
  };
  health: { liveProducts: number; incompleteProducts: number; idleVendors: number; idleWindowDays: number; checkedAt: string };
}

export type Period = '7' | '30' | '90';

export interface Analytics {
  period: { days: number; from: string; to: string; bucket: 'day' | 'week' };
  cards: {
    views: { value: number; change: number | null };
    places: { value: number; change: number | null };
    inquiries: { value: number; change: number | null };
    activeVendors: { value: number; newlyApproved: number };
  };
  trend: { at: string; views: number; places: number; inquiries: number }[];
  categories: { id: string; name: string; views: number }[];
  quality: {
    groups: Record<'complete' | 'incomplete' | 'model' | 'noModel', { products: number; views: number; inquiries: number } | undefined>;
    completeLift: number | null;
    modelLift: number | null;
  };
}

/** S6: END_USER plans are edited through monthlyCredits / modes / placementTotalQuota; aiAllowance is a vendor limit only. */
export type LimitKey = 'listingQuota' | 'modelQuota' | 'visualSearchQuota' | 'scanCreditsMonthly' | 'roomQuota' | 'designQuota' | 'placementQuota' | 'placementTotalQuota' | 'monthlyCredits' | 'modes' | 'aiEnabled' | 'aiAllowance' | 'captureEnabled' | 'aiDailyAttempts' | 'aiMonthlyCostCapCents' | 'chatEnabled' | 'chatTiers' | 'chatDailyMessages';
/** Only the keys of the plan's own audience are present. */
export type Limits = Partial<Record<LimitKey, number | boolean | string[] | null>>;

export interface PlanRow {
  id: string;
  code: string;
  name: string;
  audience: 'VENDOR' | 'END_USER';
  period: 'NONE' | 'MONTHLY' | 'ANNUAL';
  price: number;
  currency: string;
  /** S6: the row's USD price for its period (read-only). */
  priceUsdCents?: number | null;
  isDefault: boolean;
  limits: Limits;
  members: number;
  usage: { products: number; models: number; visual: number; ai: number } | null;
}

export interface PlansOverview {
  month: { start: string; end: string };
  plans: PlanRow[];
  endUserAiThisMonth: number;
}

export interface PlanImpact {
  members: number;
  overLimit: Partial<Record<'products' | 'models' | 'visualSearch' | 'rooms', number>>;
}

export interface MonthUsage {
  month: string;
  visualSearches: number;
  vendorAi: number;
  userAi: number;
  modelJobs: number;
  estimate: { visualSearch: number | null; ai: number | null; models: number | null };
}

export interface CostsOverview {
  month: string;
  units: { visualSearchPer1000: number; aiPer1000: number; modelJob: number; aiBudget: number };
  usage: Omit<MonthUsage, 'estimate'>;
  estimate: MonthUsage['estimate'];
  aiBudgetUsedPercent: number | null;
  trend: MonthUsage[];
  queue: { waiting: number; byStatus: Record<string, number>; failedThisMonth: number; avgProcessingMs: number | null };
  failed: {
    id: string;
    version: number;
    tier: string;
    sourceFormat: string;
    rejectionReason: string | null;
    updatedAt: string;
    retryable: boolean;
    product: { id: string; name: string; vendor: { companyName: string } };
  }[];
}

/** AI-23: costs are integer micro-USD strings to preserve the API ledger's BigInt precision. */
export interface AiCostsOverview {
  month: string;
  threshold: 'ok' | 'warning' | 'exceeded';
  totals: {
    calls: number; successfulCalls: number; costMicroUsd: string;
    inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
    budgetMicroUsd: string; usedPercent: number | null;
  };
  byFeature: {
    feature: string; calls: number;
    outcomes: Record<'success' | 'refusal' | 'truncated' | 'invalid_output' | 'provider_error' | 'aborted', number>;
    inputTokens: number; outputTokens: number; costMicroUsd: string; avgDurationMs: number;
  }[];
  byDay: { date: string; calls: number; costMicroUsd: string }[];
  topUsers: { id: string; name: string; calls: number; costMicroUsd: string }[];
  topVendors: { id: string; name: string; calls: number; costMicroUsd: string }[];
  recentFailures: { createdAt: string; feature: string; outcome: string; stopReason: string | null; durationMs: number }[];
}

export const useAiCosts = (month: string) =>
  useQuery({ queryKey: ['admin', 'costs', 'ai', month], queryFn: () => api<AiCostsOverview>(`/admin/costs/ai?month=${month}`) });

export const useOverview = () => useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<Overview>('/admin/overview'), refetchInterval: 60_000 });

export const analyticsQuery = (filter: { days: Period; categoryId?: string; vendorId?: string }) => {
  const qs = new URLSearchParams({ days: filter.days });
  if (filter.categoryId) qs.set('categoryId', filter.categoryId);
  if (filter.vendorId) qs.set('vendorId', filter.vendorId);
  return qs.toString();
};
export const useAnalytics = (filter: { days: Period; categoryId?: string; vendorId?: string }) =>
  useQuery({ queryKey: ['admin', 'analytics', filter], queryFn: () => api<Analytics>(`/admin/analytics?${analyticsQuery(filter)}`), placeholderData: keepPreviousData });

export const usePlans = (enabled = true) => useQuery({ queryKey: ['admin', 'plans'], queryFn: () => api<PlansOverview>('/admin/plans'), enabled });
export const usePlanPreview = (planId: string | undefined, limits: Partial<Limits>) =>
  useQuery({
    queryKey: ['admin', 'plans', 'preview', planId, limits],
    queryFn: () => api<PlanImpact>(`/admin/plans/${planId}/preview`, { method: 'POST', body: { limits } }),
    enabled: Boolean(planId) && Object.keys(limits).length > 0,
  });
export function useUpdatePlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, limits, expected, note }: { id: string; limits: Partial<Limits>; expected: Partial<Limits>; note: string }) =>
      api<{ id: string; limits: Limits; impact: PlanImpact }>(`/admin/plans/${id}`, { method: 'PATCH', body: { limits, expected, note } }),
    onSettled: (_data, error) => {
      if (!error || (isApiError(error) && error.statusCode === 409)) void qc.invalidateQueries({ queryKey: ['admin', 'plans'] });
    },
  });
}

export const useCosts = (month: string | undefined) =>
  useQuery({ queryKey: ['admin', 'costs', month], queryFn: () => api<CostsOverview>(`/admin/costs${month ? `?month=${month}` : ''}`), placeholderData: keepPreviousData });
export function useRetryAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ id: string; status: string }>(`/admin/costs/assets/${id}/retry`, { method: 'POST' }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['admin', 'costs'] }),
  });
}
