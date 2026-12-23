import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload } from '../api/client';

// ───────────────────────── plan & quota (V27) ─────────────────────────

export type QuotaKey = 'products' | 'ai' | 'models' | 'visualSearch';

export interface PlanCard {
  id: string;
  code: string;
  name: string;
  period: 'NONE' | 'MONTHLY' | 'ANNUAL';
  price: number;
  currency: string;
  /** The USD price in cents for this row's period. */
  priceUsdCents: number | null;
  scanCreditsMonthly: number;
  listingQuota: number | null;
  modelQuota: number | null;
  aiAllowance: number;
  visualSearchQuota: number | null;
}

/** P7 (D3): the plan a self-registered vendor holds while listing terms do not exist yet. */
export const VENDOR_APPLICATION_PLAN = 'vendor_application';
export const isApplicationPlan = (plan: { code: string } | null | undefined): boolean =>
  plan?.code === VENDOR_APPLICATION_PLAN;

export interface PlanOverview {
  currentPlanId: string;
  currentPlanCode: string;
  /** True for an applicant: `plans` is empty and the page shows the application state, no prices. */
  application: boolean;
  /** S4-01: the panel demo store; `plans` is empty and the plan page is not shown. */
  planHidden?: boolean;
  vendorStatus: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  period: { start: string; end: string };
  usage: { key: QuotaKey; used: number; limit: number | null }[];
  /**
   * S6-5: scan credits (null for a vendor that is not approved); unused plan credits accumulate for up to 3 months. OC-36:
   * `granted` is the part our team gave (it does not expire); `nextExpiry` is null when only such credits are left.
   */
  scanCredits: { balance: number; monthly: number; granted?: number; nextExpiry: { at: string; amount: number } | null } | null;
  plans: PlanCard[];
}

export const planKey = ['vendor', 'plan'] as const;

export const useVendorPlan = () =>
  useQuery({ queryKey: planKey, queryFn: () => api<PlanOverview>('/vendor/plan') });


// ───────────────────────── team & notifications (V19) ─────────────────────────

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: 'OWNER' | 'MEMBER';
  jobTitle: string | null;
  self: boolean;
  joinedAt: string;
}

export interface TeamInvite {
  id: string;
  name: string;
  email: string;
  jobTitle: string | null;
  expiresAt: string;
  expired: boolean;
}

export interface TeamOverview {
  members: TeamMember[];
  invites: TeamInvite[];
}

export type NotificationEvent =
  'newInquiry' | 'newMessage' | 'criticalStock' | 'newReview' | 'weeklyReport';
export type NotificationChannel = 'off' | 'panel' | 'email' | 'email_panel' | 'instant' | 'digest';

export interface NotificationPrefs {
  events: NotificationEvent[];
  channels: NotificationChannel[];
  prefs: Record<NotificationEvent, NotificationChannel>;
}

const teamKey = ['vendor', 'team'] as const;

export const useTeam = () =>
  useQuery({ queryKey: teamKey, queryFn: () => api<TeamOverview>('/vendor/team') });

const useTeamMutation = <T>(fn: (vars: T) => Promise<unknown>) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: teamKey }),
  });
};

export const useInviteMember = () =>
  useTeamMutation((vars: { name: string; email: string; jobTitle?: string }) =>
    api('/vendor/team/invites', { method: 'POST', body: vars }),
  );
export const useResendInvite = () =>
  useTeamMutation((id: string) => api(`/vendor/team/invites/${id}/resend`, { method: 'POST' }));
export const useRevokeInvite = () =>
  useTeamMutation((id: string) => api(`/vendor/team/invites/${id}`, { method: 'DELETE' }));
export const useRemoveMember = () =>
  useTeamMutation((id: string) => api(`/vendor/team/members/${id}`, { method: 'DELETE' }));

export const useNotificationPrefs = () =>
  useQuery({
    queryKey: [...teamKey, 'notifications'],
    queryFn: () => api<NotificationPrefs>('/vendor/team/notifications'),
  });

export function useSaveNotificationPrefs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (prefs: Record<NotificationEvent, NotificationChannel>) =>
      api('/vendor/team/notifications', { method: 'PUT', body: { prefs } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...teamKey, 'notifications'] }),
  });
}

// ───────────────────────── account decision & appeal (V30) ─────────────────────────

export type AppealStatus = 'DRAFT' | 'SUBMITTED' | 'IN_REVIEW' | 'ACCEPTED' | 'REJECTED';

export interface AppealView {
  id: string;
  status: AppealStatus;
  message: string;
  documents: { name: string; size: number; contentType: string }[];
  submittedAt: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
}

export interface AppealOverview {
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  decisionReason: string | null;
  decidedAt: string | null;
  deadlineAt: string | null;
  canAppeal: boolean;
  windowDays: number;
  minMessage: number;
  maxDocuments: number;
  appeal: AppealView | null;
  history: { kind: string; at: string; note: string | null }[];
}

const appealKey = ['vendor', 'appeal'] as const;

export const useAppeal = () =>
  useQuery({ queryKey: appealKey, queryFn: () => api<AppealOverview>('/vendor/appeal') });

/** `untilListed`: stay pending until the new list is there. */
function useAppealMutation<T>(fn: (vars: T) => Promise<unknown>, untilListed = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      const listed = qc.invalidateQueries({ queryKey: appealKey });
      return untilListed ? listed : undefined;
    },
  });
}

export const useSaveAppeal = () =>
  useAppealMutation((message: string) =>
    api('/vendor/appeal', { method: 'PUT', body: { message } }),
  );
export const useUploadAppealDocument = () =>
  useAppealMutation((file: File) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload('/vendor/appeal/documents', form);
  });
/** The files are private: a short-lived link is requested when one is opened. */
export const fetchAppealDocumentLink = (appealId: string, index: number) =>
  api<{ url: string; name: string }>(`/vendor/appeal/documents/${appealId}/${index}`);

export const useRemoveAppealDocument = () =>
  // Files are removed by their position in the list, so the old list must not be used again.
  useAppealMutation(
    (index: number) => api(`/vendor/appeal/documents/${index}`, { method: 'DELETE' }),
    true,
  );
export const useSubmitAppeal = () =>
  useAppealMutation(() => api('/vendor/appeal/submit', { method: 'POST' }));

// ───────────────────────── campaigns (V17) ─────────────────────────

export type CampaignType = 'COLLECTION' | 'STORE_PROMO' | 'EDITORS_PICK';
export type CampaignPhase =
  'DRAFT' | 'PENDING_REVIEW' | 'REJECTED' | 'CANCELLED' | 'PLANNED' | 'ACTIVE' | 'ENDED';

export interface CampaignItem {
  id: string;
  name: string;
  type: CampaignType;
  status: string;
  phase: CampaignPhase;
  startsAt: string | null;
  endsAt: string | null;
  adminNote: string | null;
  visibility: number;
  products: {
    id: string;
    name: string;
    hiddenReason: 'notPublished' | 'noImage' | 'outOfStock' | null;
  }[];
}

export interface CampaignsOverview {
  stats: {
    active: number;
    startedThisWeek: number;
    views: number;
    viewsDelta: number | null;
    leads: number;
  };
  interactions: { views: number; favourites: number; placements: number; leads: number };
  items: CampaignItem[];
}

export interface CampaignInput {
  name: string;
  type: CampaignType;
  startsAt?: string;
  endsAt?: string;
  productIds: string[];
}

const campaignsKey = ['vendor', 'campaigns'] as const;

export const useCampaigns = () =>
  useQuery({ queryKey: campaignsKey, queryFn: () => api<CampaignsOverview>('/vendor/campaigns') });

function useCampaignMutation<T>(fn: (vars: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: campaignsKey }),
  });
}

export const useSaveCampaign = () =>
  useCampaignMutation((vars: { id?: string; input: CampaignInput }) =>
    vars.id
      ? api(`/vendor/campaigns/${vars.id}`, { method: 'PUT', body: vars.input })
      : api('/vendor/campaigns', { method: 'POST', body: vars.input }),
  );
export const usePublishCampaign = () =>
  useCampaignMutation((id: string) => api(`/vendor/campaigns/${id}/publish`, { method: 'POST' }));
export const useCancelCampaign = () =>
  useCampaignMutation((id: string) => api(`/vendor/campaigns/${id}/cancel`, { method: 'POST' }));
export const useDeleteCampaign = () =>
  useCampaignMutation((id: string) => api(`/vendor/campaigns/${id}`, { method: 'DELETE' }));
