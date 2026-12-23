import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Principal } from '../auth/auth.store';
import { projectKey } from './projects.api';
import { sampleLineKey } from './sampleList.store';

/** PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): sample requests of a client project. */

/**
 * Version of the text about the delivery address (`projects.samples.notice`). The API accepts only its own current version, so a new
 * text needs a new number in both places; `sampleRequests.api.test.tsx` compares them.
 */
export const SAMPLE_NOTICE_VERSION = 1;

export type SampleOutcome =
  'SENT' | 'DECLINED' | 'VENDOR_CLOSED' | 'CANCELLED' | 'RESTRICTED' | 'EXPIRED';
export type SampleRefusal =
  | 'PRODUCT_UNAVAILABLE'
  | 'NO_SAMPLES'
  | 'VARIANT_UNAVAILABLE'
  | 'INQUIRY_DISABLED'
  | 'ALREADY_REQUESTED'
  | 'VENDOR_LIMIT';

export interface SampleLine {
  productId: string;
  variantId: string | null;
}
export interface SampleItem {
  /** Null once the product is gone. */
  productId: string | null;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  kind: 'OBJECT' | 'SURFACE';
}
export interface RefusedSample extends SampleLine {
  productName: string | null;
  vendorName: string | null;
  reason: SampleRefusal;
}
export interface SamplePreview {
  professional: boolean;
  vendors: { vendorName: string; vendorSlug: string; items: SampleItem[] }[];
  refused: RefusedSample[];
}
export interface SamplePart {
  id: string;
  threadId: string;
  vendorName: string;
  vendorSlug: string;
  /** False while the store is suspended: it cannot read the address or answer. */
  vendorAvailable: boolean;
  items: SampleItem[];
  expiresAt: string;
  closedAt: string | null;
  /** Null while the request is open. */
  outcome: SampleOutcome | null;
}
export interface SampleRequest {
  id: string;
  requestKey: string;
  createdAt: string;
  parts: SamplePart[];
}
/** Personal data: only in the form and in the one send, never in a cache or in the browser's storage. */
export interface SampleAddress {
  recipientName: string;
  phone?: string;
  addressLine: string;
  district: string;
  city: string;
}
export interface SendSamplesBody {
  requestKey: string;
  items: SampleLine[];
  address: SampleAddress;
}

export const sampleRequestsKey = (projectId: string) =>
  [...projectKey(projectId), 'sample-requests'] as const;
const linesOf = (items: readonly SampleLine[]) =>
  items.map(({ productId, variantId }) => ({ productId, variantId }));

export const fetchSampleRequests = (projectId: string) =>
  api<SampleRequest[]>(`/projects/${projectId}/sample-requests`);

export const useSampleRequests = (projectId: string) =>
  useQuery({
    queryKey: sampleRequestsKey(projectId),
    queryFn: () => fetchSampleRequests(projectId),
  });

/** What a send would do now: the samples per vendor and those that cannot be requested. Nothing is sent. */
export const useSamplePreview = (projectId: string, items: readonly SampleLine[]) =>
  useQuery({
    queryKey: [...sampleRequestsKey(projectId), 'preview', items.map(sampleLineKey)],
    queryFn: () =>
      api<SamplePreview>(`/projects/${projectId}/sample-requests/preview`, {
        method: 'POST',
        body: { items: linesOf(items) },
      }),
    enabled: items.length > 0,
    placeholderData: keepPreviousData, // removing a line does not regroup the list
    staleTime: 0, // other requests and the vendors' settings change the answer
  });

/**
 * The mutation's variables hold the address: `gcTime: 0` drops them with the form, and the form calls `reset()` after a success.
 * `principalScope` stops the request when another account signs in meanwhile.
 */
export const useSendSampleRequest = (projectId: string, principal: Principal | null) =>
  useMutation({
    mutationFn: (body: SendSamplesBody) =>
      api<SampleRequest & { replayed: boolean }>(`/projects/${projectId}/sample-requests`, {
        method: 'POST',
        body: { ...body, items: linesOf(body.items), noticeVersion: SAMPLE_NOTICE_VERSION },
        principalScope: { id: principal?.id ?? '', vendorId: principal?.vendorId },
      }),
    gcTime: 0,
  });

/** Withdraws the samples asked from one vendor; the address goes with it. */
export const useCancelSamplePart = (projectId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (partId: string) =>
      api<SampleRequest>(`/projects/${projectId}/sample-requests/${partId}/cancel`, {
        method: 'POST',
      }),
    // Also after a refusal: the request may have been closed by the vendor meanwhile.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: sampleRequestsKey(projectId) });
      void qc.invalidateQueries({ queryKey: ['inquiry'] });
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
    },
  });
};
