import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';
import { type ReasonCode } from './api';
import { type AdminRole } from './access.api';
import { type AdminArea } from './nav';

/** Faz 5 — admin team (A14), customers (A24), reports & appeals queue (A15), message reports (A28). */

export interface TeamMember {
  userId: string;
  name: string;
  email: string;
  role: AdminRole;
  status: 'ACTIVE' | 'DISABLED';
  createdAt: string;
  disabledAt: string | null;
  activeSessions: number;
  lastSignIn: string | null;
  /** M2: a sign-in code is set up (never the secret). */
  mfaEnabled?: boolean;
  /** Bounce tracking: the mail provider reported this address as undeliverable (false while the flag is off). */
  undeliverable?: boolean;
}

export interface TeamInvite {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  expiresAt: string;
  createdAt: string;
  expired: boolean;
  /** Bounce tracking: mail to this address bounced or was refused (false while the flag is off). */
  undeliverable?: boolean;
}

export interface TeamOverview {
  members: TeamMember[];
  invites: TeamInvite[];
  roles: { role: AdminRole; areas: AdminArea[]; readOnly: boolean; members: number }[];
  counts: { active: number; superAdmins: number; disabled: number; pendingInvites: number; invitesLastWeek: number; activeSessions: number };
  security: { accessTokenTtl: string; sessionTtl: string };
}

export type Risk = 'HIGH' | 'MEDIUM' | 'LOW';

export interface CustomerRow {
  id: string;
  name: string;
  email: string;
  status: 'ACTIVE' | 'SUSPENDED';
  suspendedUntil: string | null;
  statusReason: string | null;
  createdAt: string;
  lastActiveAt: string;
  risk: Risk;
  signals: { repeatedMessage: number; vendorsTargeted: number; reports: number };
}

export interface CustomerDetail extends CustomerRow {
  plan: { code: string; name: string };
  activity: { threads: number; messages: number; reviews: number; rooms: number };
  history: { id: string; action: string; reasonCode: string | null; note: string | null; createdAt: string; actor: string | null }[];
}

export interface CustomerCounts {
  active: number;
  newLast30Days: number;
  highRisk: number;
  suspended: number;
  openMessageReports: number;
  thresholds: { high: { repeated: number; vendors: number; reports: number }; medium: { repeated: number; vendors: number; reports: number } };
}

export type QueueKind = 'APPEAL' | 'REVIEW' | 'MESSAGE';

export interface QueueItem {
  kind: QueueKind;
  id: string;
  number: number;
  subject: string;
  summary: string | null;
  status: string;
  openedAt: string;
  priority: Risk;
  detail: {
    message?: string;
    vendorId?: string;
    vendorStatus?: 'REJECTED' | 'SUSPENDED' | string;
    decisionReason?: string | null;
    decidedAt?: string | null;
    documents?: number;
    reportedBy?: string;
    type?: 'product' | 'store';
    reporterSide?: 'USER' | 'VENDOR';
    threadNumber?: number;
  };
}

export interface QueueCounts {
  total: number;
  appeals: number;
  reviews: number;
  messages: number;
  high: number;
  targetHours: number;
}

export type MessageReportReason = 'SPAM' | 'MISLEADING' | 'ABUSIVE' | 'OFF_PLATFORM' | 'PERSONAL_DATA' | 'OTHER';
export type MessageReportStatus = 'OPEN' | 'NO_VIOLATION' | 'WARNED' | 'RESTRICTED';
export const MESSAGE_REPORT_REASONS: MessageReportReason[] = ['SPAM', 'MISLEADING', 'ABUSIVE', 'OFF_PLATFORM', 'PERSONAL_DATA', 'OTHER'];

export interface MessageReportRow {
  id: string;
  number: number;
  reason: MessageReportReason;
  reporterSide: 'USER' | 'VENDOR';
  status: MessageReportStatus;
  createdAt: string;
  thread: { number: number; vendor: string; user: string; restricted: boolean; hasDesign: boolean };
}

export interface MessageReportDetail {
  id: string;
  number: number;
  reason: MessageReportReason;
  note: string;
  reporterSide: 'USER' | 'VENDOR';
  status: MessageReportStatus;
  createdAt: string;
  decidedAt: string | null;
  risk: Risk;
  priorViolations: number;
  reported: { side: 'USER' | 'VENDOR'; name: string };
  contactsMasked: boolean;
  thread: {
    id: string;
    number: number;
    vendor: { id: string; companyName: string };
    user: { id: string; name: string };
    product: { id: string; name: string } | null;
    restrictedAt: string | null;
    status: 'OPEN' | 'CLOSED';
  };
  messages: {
    id: string;
    side: 'USER' | 'VENDOR';
    body: string;
    sentAt: string;
    reported: boolean;
    design: { name: string; lines: number; total: number | null; currency: string } | null;
  }[];
}

export const reportNumber = (prefix: 'APL' | 'RPT' | 'MSG', n: number) => `#${prefix}-${n}`;

function useScopedMutation<T, R = unknown>(fn: (vars: T) => Promise<R>, scopes: string[]) {
  const qc = useQueryClient();
  const refresh = () => Promise.all(scopes.map((s) => qc.invalidateQueries({ queryKey: ['admin', s] })));
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void refresh(),
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void refresh();
    },
  });
}

// A14
export const useTeam = () => useQuery({ queryKey: ['admin', 'team'], queryFn: () => api<TeamOverview>('/admin/admins') });
export const useInviteAdmin = () =>
  useScopedMutation((body: { email: string; name: string; role: AdminRole }) => api<TeamInvite>('/admin/admins/invites', { method: 'POST', body }), ['team']);
/** Bounce tracking: clear the "mail does not reach this address" mark of an invitation or a member (audited). */
export const useClearUndeliverable = () =>
  useScopedMutation(({ kind, id }: { kind: 'invite' | 'member'; id: string }) =>
    api(kind === 'invite' ? `/admin/admins/invites/${id}/clear-undeliverable` : `/admin/admins/${id}/clear-undeliverable`, { method: 'POST' }), ['team']);
export const useInviteAction = () =>
  useScopedMutation(({ id, action }: { id: string; action: 'revoke' | 'resend' }) => api(`/admin/admins/invites/${id}/${action}`, { method: 'POST' }), ['team']);
export const useChangeRole = () =>
  useScopedMutation(({ userId, role, note }: { userId: string; role: AdminRole; note?: string }) => api(`/admin/admins/${userId}/role`, { method: 'PATCH', body: { role, note } }), ['team']);
export const useMemberAction = () =>
  useScopedMutation(
    ({ userId, action, reasonCode, note }: { userId: string; action: 'disable' | 'enable' | 'sessions/revoke' | 'mfa/reset'; reasonCode?: ReasonCode; note?: string }) =>
      api(`/admin/admins/${userId}/${action}`, { method: 'POST', body: action === 'sessions/revoke' || action === 'mfa/reset' ? undefined : { reasonCode, note } }),
    ['team'],
  );

// A24
export const useCustomerCounts = () => useQuery({ queryKey: ['admin', 'users', 'counts'], queryFn: () => api<CustomerCounts>('/admin/users/counts') });
export const useCustomer = (id: string | undefined) =>
  useQuery({ queryKey: ['admin', 'users', 'detail', id], queryFn: () => api<CustomerDetail>(`/admin/users/${id}`), enabled: Boolean(id) });
export const useCustomerAction = () =>
  useScopedMutation(
    ({ id, action, reasonCode, note, days }: { id: string; action: 'warn' | 'suspend' | 'unsuspend'; reasonCode?: ReasonCode; note: string; days?: number }) =>
      api(`/admin/users/${id}/${action}`, { method: 'POST', body: { reasonCode, note, days } }),
    ['users'],
  );

// A15
export const useQueueCounts = () => useQuery({ queryKey: ['admin', 'queue', 'counts'], queryFn: () => api<QueueCounts>('/admin/queue/counts') });
export const useAppealDecision = () =>
  useScopedMutation(
    ({ id, action, reasonCode, note }: { id: string; action: 'accept' | 'reject'; reasonCode?: ReasonCode; note: string }) =>
      api(`/admin/vendor-appeals/${id}/${action}`, { method: 'POST', body: { reasonCode, note } }),
    ['queue', 'vendors'],
  );
export const appealDocumentLink = (id: string, index: number) => api<{ url: string; name: string }>(`/admin/vendor-appeals/${id}/documents/${index}`);

// A28
export const useMessageReport = (id: string | undefined) =>
  useQuery({
    queryKey: ['admin', 'message-report-view', id],
    queryFn: () => api<MessageReportDetail>(`/admin/message-reports/${id}`),
    enabled: Boolean(id),
    // Every opening is an audited read: kept out of the list's invalidations and never re-fetched in the background.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

/** After a decision the opened report is dropped from the cache: opening it again is a new (audited) read. */
export function useMessageReportDecision() {
  const qc = useQueryClient();
  const scoped = useScopedMutation(
    ({ id, decision, reasonCode, note }: { id: string; decision: 'NO_VIOLATION' | 'WARN' | 'RESTRICT'; reasonCode?: ReasonCode; note: string }) =>
      api(`/admin/message-reports/${id}/decide`, { method: 'POST', body: { decision, reasonCode, note } }),
    ['message-reports', 'queue', 'users'],
  );
  return {
    ...scoped,
    mutate: (vars: Parameters<typeof scoped.mutate>[0], options?: Parameters<typeof scoped.mutate>[1]) =>
      scoped.mutate(vars, {
        ...options,
        onSettled: (...args) => {
          qc.removeQueries({ queryKey: ['admin', 'message-report-view', vars.id] });
          options?.onSettled?.(...args);
        },
      }),
  };
}
