import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { parsePlanCatalogue, type PlanCatalogue } from '@keyif/api-client';
import { api, type TokenPair } from '../api/client';
import { isEmbedded } from '../embed/host';
import { purgeAllResume } from '../editor/ai/aiResume';
import { clearAllPendingTrays } from '../editor/pendingPlacements';
import i18n from '../i18n';
import { clearSampleLists } from '../projects/sampleList.store';
import { clearRoomDraft } from '../rooms/roomDraft';
import { useAuthStore } from './auth.store';
import { logoutKey } from './personCache';

export interface QuotaLine {
  used: number;
  limit: number | null;
}

export interface UserEntitlements {
  plan: { id: string; code: string; name: string; period: string };
  rooms: QuotaLine;
  designs: QuotaLine;
  placementsPerDesign: QuotaLine;
  /** S6: placements across all designs (the limit; `used` is counted from S6-3 on). */
  placementsTotal?: QuotaLine;
  captureEnabled: boolean;
  aiEnabled: boolean;
  /** S6: the credit pool (plan bucket of this UTC month, promo, add-on). */
  credits: CreditBalance;
  /** S6: AI modes the user may choose explicitly. */
  modes: string[];
  variantsEnabled: boolean;
  bakeMaxResolution?: number;
  bakeMaxPerDesign?: number;
  /** PRO-V1-1: Pro tools are on (Pro and Studio plans). Never a professional badge. */
  proTools?: boolean;
}

export interface CreditBalance {
  plan: { limit: number; used: number; remaining: number; periodStart: string; periodEnd: string };
  promo: number;
  addon: number;
  total: number;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  role: 'END_USER' | 'VENDOR_USER' | 'ADMIN';
  emailVerified: boolean;
  onboardingSeen: boolean;
  locale: string;
  createdAt: string;
  vendor: { id: string; status: string; companyName: string; slug: string } | null;
  /** PRO-V1-1: an admin-approved professional profile (the badge); a plan never sets it. Optional for older API builds. */
  verifiedProfessional?: boolean;
  entitlements: UserEntitlements;
  consents: { type: string; grantedAt: string; withdrawnAt: string | null; textVersion?: number | null }[];
  /** The OBJECT_CAPTURE policy as the server applies it (OC-08 part 4). Absent from a server older than this page. */
  objectCaptureConsent?: {
    enabled: boolean; grantable: boolean; latest: number; required: number;
    /** Where this person's grant stands per purpose, as every use decides it. Absent from an older server. */
    scanFrames?: 'CURRENT' | 'OUTDATED' | 'NONE';
    productPhotos?: 'CURRENT' | 'OUTDATED' | 'NONE';
  };
}

/** S6 §4.8: one public END_USER plan of `GET /plans` (a whitelisted field set; vendor plans are never public). */
export interface PlanDefinition {
  code: string;
  name: string;
  period: 'NONE' | 'MONTHLY' | 'ANNUAL';
  /** Fixed TL price of the period. */
  price: number;
  currency: string;
  priceUsdCents: number | null;
  monthlyCredits: number;
  roomQuota: number | null;
  placementQuota: number | null;
  placementTotalQuota: number | null;
  captureEnabled: boolean;
  modes: string[];
  bakeMaxResolution?: number;
  bakeMaxPerDesign?: number;
  isDefault: boolean;
  sortOrder: number;
}

export type PlanList = PlanCatalogue;

export const meQueryKey = ['me'] as const;

export function useMe(enabled = true) {
  const authed = useAuthStore((s) => s.principal !== null);
  return useQuery({
    queryKey: meQueryKey,
    queryFn: () => api<Me>('/users/me'),
    enabled: enabled && authed,
    staleTime: 60_000,
  });
}

/** The public END_USER plans (S6: vendor plans are never public; their screens read `GET /vendor/plan`). */
export function usePlanCatalogue() {
  return useQuery({
    queryKey: ['plans', 'END_USER'],
    queryFn: () => api<PlanList>('/plans?audience=END_USER', { anonymous: true }).then(parsePlanCatalogue),
    staleTime: 5 * 60_000,
  });
}

function useTokenMutation<TVars>(path: string) {
  const setTokens = useAuthStore((s) => s.setTokens);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: TVars) => api<TokenPair>(path, { method: 'POST', body: vars, anonymous: true }),
    onSuccess: (pair) => {
      setTokens(pair);
      void qc.invalidateQueries({ queryKey: meQueryKey });
      // The account's language (set at sign-up from the admin default, or chosen in Settings) applies on sign-in;
      // in the mobile app the host decides the language.
      if (!isEmbedded()) {
        void qc
          .fetchQuery({ queryKey: meQueryKey, queryFn: () => api<Me>('/users/me') })
          .then((me) => {
            if ((me.locale === 'tr' || me.locale === 'en') && me.locale !== i18n.resolvedLanguage) void i18n.changeLanguage(me.locale);
          })
          .catch(() => undefined);
      }
    },
  });
}

export const useLogin = () => useTokenMutation<{ email: string; password: string }>('/auth/login');

export const useForgotPassword = () =>
  useMutation({
    mutationFn: (email: string) =>
      api<void>('/auth/forgot-password', { method: 'POST', body: { email }, anonymous: true }),
  });

export const useResetPassword = () =>
  useMutation({
    mutationFn: (vars: { token: string; password: string }) =>
      api<void>('/auth/reset-password', { method: 'POST', body: vars, anonymous: true }),
    onSuccess: () => useAuthStore.getState().clear(),
  });

export function useChangePassword() {
  const setTokens = useAuthStore((s) => s.setTokens);
  return useMutation({
    mutationFn: (vars: { currentPassword: string; newPassword: string }) =>
      api<TokenPair>('/auth/change-password', { method: 'POST', body: vars }),
    onSuccess: (pair) => setTokens(pair),
  });
}

/**
 * M9-3D: deletes the signed-in customer's account (re-authenticated with the password). The caller ends the local session
 * (see `DeleteAccountPage`): doing it here would send the guarded page to the sign-in screen before it can navigate away.
 */
export function useDeleteAccount() {
  return useMutation({
    mutationFn: (vars: { password: string }) =>
      api<{ status: 'scheduled'; hardDeleteAt: string; purge: 'done' | 'pending' }>('/users/me/delete', { method: 'POST', body: vars }),
  });
}

export function useWithdrawCaptureConsent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('/users/me/consents/capture/withdraw', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: meQueryKey }),
  });
}

export function useUpdateMe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { name?: string; locale?: 'tr' | 'en' }) =>
      api<Me>('/users/me', { method: 'PATCH', body: vars }),
    onSuccess: (me) => qc.setQueryData(meQueryKey, me),
  });
}

export const useRegisterUser = () =>
  useTokenMutation<{
    name: string;
    email: string;
    password: string;
    privacyConsent: true;
    marketingConsent?: boolean;
  }>('/auth/register');

export const useRegisterVendor = () =>
  useTokenMutation<{
    name: string;
    email: string;
    password: string;
    companyName: string;
    taxId: string;
    contactPhone?: string;
    websiteUrl?: string;
    description?: string;
    privacyConsent: true;
    location: { name: string; address: string; city: string; district?: string };
  }>('/auth/register-vendor');

export const useAcceptVendorInvite = () =>
  useTokenMutation<{ token: string; password: string }>('/auth/vendor-invites/accept');

/** A14: an invitation to the admin team (new account only; an existing e-mail is refused). */
export const useAcceptAdminInvite = () => useTokenMutation<{ token: string; password: string }>('/auth/admin-invites/accept');

export const useAdminInviteInfo = (token: string | null) =>
  useQuery({
    queryKey: ['admin-invite', token],
    queryFn: () => api<{ email: string; name: string; role: string }>(`/auth/admin-invites/${encodeURIComponent(token ?? '')}`, { anonymous: true }),
    enabled: Boolean(token),
    retry: false,
  });

export const useVendorInviteInfo = (token: string | null) =>
  useQuery({
    queryKey: ['vendor-invite', token],
    queryFn: () =>
      api<{
        email: string;
        name: string;
        companyName: string;
        jobTitle: string | null;
        existingAccount: boolean;
      }>(
        `/auth/vendor-invites/${encodeURIComponent(token ?? '')}`,
        { anonymous: true },
      ),
    enabled: Boolean(token),
    retry: false,
  });

export function useLogout() {
  const clear = useAuthStore((s) => s.clear);
  return useMutation({
    mutationKey: logoutKey,
    mutationFn: () => api<void>('/auth/logout', { method: 'POST', body: {} }),
    onSettled: () => {
      // AI-06: a stored AI request belongs to the signed-in user and must not outlive the session.
      purgeAllResume();
      clearAllPendingTrays(); // M9-1f N5: the per-design tray records of the previous user
      clearRoomDraft(); // GENEL-02: the drawing kept after a full room quota
      clearSampleLists(); // PRO-V1-25: the samples collected for a project
      clear(); // the cached answers go with it (personCache.ts)
    },
  });
}

export function useSetOnboardingSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('/users/me/onboarding', { method: 'PATCH', body: { seen: true } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: meQueryKey }),
  });
}

export function useSwitchPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (planCode: string) =>
      api<UserEntitlements>('/users/me/plan', { method: 'POST', body: { planCode } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: meQueryKey }),
  });
}

/** FR-ACC-01: asks for a new verification link for the signed-in account (204; the API ignores it once verified, 3/min). */
export function useResendVerification() {
  return useMutation({
    mutationFn: () => api<void>('/auth/resend-verification', { method: 'POST' }),
  });
}

export function useVerifyEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      api<void>('/auth/verify-email', { method: 'POST', body: { token }, anonymous: true }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: meQueryKey }),
  });
}
