import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { clearSampleLists } from './sampleList.store';

/**
 * PRO-V1-2 client projects API (hand-written, as the rest of the web; shapes follow `ProjectSummaryResponse`,
 * `ProjectDetailResponse`, `ClientResponse` and `PublicProjectResponse` in packages/api-client/src/schema.d.ts).
 */
export const PROJECT_STATUSES = ['ACTIVE', 'ON_HOLD', 'COMPLETED', 'ARCHIVED'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export interface ProjectClient {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  note: string | null;
}
export interface Client extends ProjectClient {
  projectCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface ProjectSummary {
  id: string;
  name: string;
  status: ProjectStatus;
  note: string | null;
  client: ProjectClient | null;
  homeCount: number;
  /** PRO-V1-5: the client answered a presentation since the designer last opened it. */
  presentationUnseen: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface ProjectDesignSet {
  id: string;
  name: string;
  memberCount: number;
  thumbnailUrl: string | null;
  updatedAt: string;
}
export interface ProjectDesign {
  id: string;
  name: string;
  roomId: string;
  roomName: string;
  thumbnailUrl: string | null;
  updatedAt: string;
}
export interface ProjectHome {
  id: string;
  name: string;
  levelCount: number;
  spaceCount: number;
  primaryRoomId: string | null;
  linkedAt: string;
  designSets: ProjectDesignSet[];
  designs: ProjectDesign[];
}
export interface ProjectDetail extends ProjectSummary {
  homes: ProjectHome[];
  /** What this environment has switched on; absent from an older API. PRO-V1-8: external products; PRO-V1-25: sample requests; PRO-V1-7b: stored renders, and saving cameras; PRO-V1-24: moodboard. */
  features?: { externalProducts?: boolean; sampleRequests?: boolean; projectRenders?: boolean; savedCameras?: boolean; moodboard?: boolean };
}
export interface ProjectShare {
  id: string;
  tokenHint: string; // B1: last 4 chars for row distinction
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  active: boolean;
}
export interface ProjectShareCreated {
  id: string;
  token: string;
  url: string;
  createdAt: string;
  expiresAt: string | null;
}
export interface PublicProject {
  name: string;
  status: ProjectStatus;
  designerName: string;
  updatedAt: string;
  homes: {
    name: string;
    spaceCount: number;
    designSets: { name: string; memberCount: number; thumbnailUrl: string | null }[];
    designs: { name: string; roomName: string; thumbnailUrl: string | null }[];
  }[];
  /** PRO-V1-5: the latest published presentation, or null before the first one. */
  presentation: PublicPresentation | null;
}

/** PRO-V1-5 client presentations (`Presentation*Response` in packages/api-client/src/schema.d.ts). */
export type PresentationResponseKind = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENT';
export interface PresentationComment {
  kind: PresentationResponseKind;
  body: string;
  authorName: string | null;
  createdAt: string;
}
export interface PresentationItemFeedback {
  itemKey: string;
  status: 'APPROVED' | 'CHANGES_REQUESTED' | null;
  statusAt: string | null;
  comments: PresentationComment[];
}
export interface PresentationItem {
  key: string;
  kind: 'product' | 'surface';
  name: string;
  variantName: string | null;
  vendorName: string;
  imageUrl: string | null;
  quantity: number;
  unit: 'PIECE' | 'M2' | 'LITRE';
  unitPrice: number;
  total: number;
  /** PRO-V1-8: an off-platform product; `vendorName` is "" and the page writes the label. */
  external?: true;
  /** PRO-V1-8: no price was typed; `unitPrice` and `total` are 0 and must not be shown as an amount. */
  priceMissing?: true;
  status: 'APPROVED' | 'CHANGES_REQUESTED' | null;
  statusAt: string | null;
  comments: PresentationComment[];
}
export interface PresentationRoom {
  name: string;
  total: number;
  items: PresentationItem[];
  quoteOnly: string[];
}
export interface PresentationCounts {
  approved: number;
  changesRequested: number;
  comments: number;
}
export interface PresentationSummary {
  version: number;
  title: string;
  note: string | null;
  homeName: string;
  setName: string;
  itemCount: number;
  publishedAt: string;
  lastResponseAt: string | null;
  unseen: boolean;
  counts: PresentationCounts;
}
export interface PresentationDetail extends PresentationSummary {
  currency: string;
  total: number;
  /** PRO-V1-8: pieces without a price, which `total` leaves out. */
  unpricedCount?: number;
  renders: { url: string; width: number; height: number }[];
  plans: { level: string; url: string }[];
  rooms: PresentationRoom[];
}
/** The answer of publishing (PRO-V1-8): how many off-platform product photos are missing from this version, when there are some. */
export interface PublishedPresentation extends PresentationDetail {
  /** Could not be copied. */
  photosLeftOut?: number;
  /** The product belongs to another project than the home does now. */
  photosOtherProject?: number;
}
export interface PublicPresentation {
  version: number;
  title: string;
  note: string | null;
  homeName: string;
  setName: string;
  publishedAt: string;
  currency: string;
  total: number;
  unpricedCount?: number;
  renders: { url: string; width: number; height: number }[];
  plans: { level: string; url: string }[];
  rooms: PresentationRoom[];
}
export interface PublishPresentationInput {
  homeDesignId: string;
  title: string;
  note?: string;
  /** PRO-V1-7b: stored renders of the project; they come before the files. */
  renderIds?: string[];
  renders: File[];
  plans: { level: string; svg: string }[];
}
export interface PresentationRespondBody {
  version: number;
  itemKey: string;
  kind: PresentationResponseKind;
  body?: string;
  authorName?: string;
}

export interface ClientInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  note?: string | null;
}
export interface CreateProjectBody {
  name: string;
  status?: ProjectStatus;
  note?: string | null;
  clientId?: string;
  client?: ClientInput;
}
export interface UpdateProjectBody {
  name?: string;
  status?: ProjectStatus;
  note?: string | null;
  clientId?: string | null;
}

export const projectsKey = ['projects'] as const;
export const projectKey = (id: string) => ['projects', id] as const;
export const projectSharesKey = (id: string) => ['projects', id, 'shares'] as const;
export const clientsKey = ['clients'] as const;
export const presentationsKey = (id: string) => ['projects', id, 'presentations'] as const;

export const useProjects = (status?: ProjectStatus) =>
  useQuery({
    queryKey: [...projectsKey, 'list', status ?? 'all'],
    queryFn: () => api<ProjectSummary[]>(status ? `/projects?status=${status}` : '/projects'),
  });
export const useProject = (id: string | undefined) =>
  useQuery({ queryKey: projectKey(id ?? ''), queryFn: () => api<ProjectDetail>(`/projects/${id}`), enabled: Boolean(id) });
export const useClients = (enabled = true) => useQuery({ queryKey: clientsKey, queryFn: () => api<Client[]>('/clients'), enabled });
export const useProjectShares = (id: string) =>
  useQuery({ queryKey: projectSharesKey(id), queryFn: () => api<ProjectShare[]>(`/projects/${id}/shares`) });
export const usePublicProject = (token: string | undefined) =>
  useQuery({
    queryKey: ['public-project', token],
    queryFn: () => api<PublicProject>(`/public/project-shares/${token}`),
    enabled: Boolean(token),
    retry: false,
  });

/** Every project write answers the fresh detail: put it in the cache and refresh the lists and the client counts. */
function useProjectWrite<V>(id: string, fn: (v: V) => Promise<ProjectDetail>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (detail) => {
      qc.setQueryData(projectKey(id), detail);
      void qc.invalidateQueries({ queryKey: [...projectsKey, 'list'] });
      void qc.invalidateQueries({ queryKey: clientsKey });
    },
  });
}

export const useCreateProject = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateProjectBody) => api<ProjectDetail>('/projects', { method: 'POST', body }),
    onSuccess: (detail) => {
      qc.setQueryData(projectKey(detail.id), detail);
      void qc.invalidateQueries({ queryKey: [...projectsKey, 'list'] });
      void qc.invalidateQueries({ queryKey: clientsKey });
    },
  });
};
export const useUpdateProject = (id: string) =>
  useProjectWrite(id, (body: UpdateProjectBody) => api<ProjectDetail>(`/projects/${id}`, { method: 'PATCH', body }));
export const useLinkHome = (id: string) =>
  useProjectWrite(id, (homeId: string) => api<ProjectDetail>(`/projects/${id}/homes/${homeId}`, { method: 'PUT' }));
export const useUnlinkHome = (id: string) =>
  useProjectWrite(id, (homeId: string) => api<ProjectDetail>(`/projects/${id}/homes/${homeId}`, { method: 'DELETE' }));

/** Deleting must not refetch the deleted project: drop its entry, refresh the lists; the caller navigates with `replace`. */
export const useDeleteProject = (id: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/projects/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.cancelQueries({ queryKey: projectKey(id) });
      qc.removeQueries({ queryKey: projectKey(id) });
      clearSampleLists(id); // PRO-V1-25
      void qc.invalidateQueries({ queryKey: [...projectsKey, 'list'] });
      void qc.invalidateQueries({ queryKey: clientsKey });
    },
  });
};

export const useUpdateClient = (projectId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<ClientInput> }) => api<Client>(`/clients/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: projectKey(projectId) });
      void qc.invalidateQueries({ queryKey: [...projectsKey, 'list'] });
      void qc.invalidateQueries({ queryKey: clientsKey });
    },
  });
};
export const useCreateClient = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ClientInput) => api<Client>('/clients', { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: clientsKey }),
  });
};
/** B2: delete a client that has no projects. */
export const useDeleteClient = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/clients/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: clientsKey }),
  });
};

export const useCreateProjectShare = (id: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { expiresInDays?: number }) => api<ProjectShareCreated>(`/projects/${id}/shares`, { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: projectSharesKey(id) }),
  });
};
export const useRevokeProjectShare = (id: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (shareId: string) => api<void>(`/project-shares/${shareId}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: projectSharesKey(id) }),
  });
};

/** PRO-V1-5: the designer's published versions, newest first. */
export const usePresentations = (id: string) =>
  useQuery({ queryKey: presentationsKey(id), queryFn: () => api<PresentationSummary[]>(`/projects/${id}/presentations`) });
export const usePresentation = (id: string, version: number | null) =>
  useQuery({
    queryKey: [...presentationsKey(id), version],
    queryFn: () => api<PresentationDetail>(`/projects/${id}/presentations/${version}`),
    enabled: version !== null,
  });

/** One multipart request: the meta as JSON, then the render files and the plan sheets (SVG text, named by level in `planLevels`). */
export function presentationForm(input: PublishPresentationInput): FormData {
  const form = new FormData();
  form.append(
    'meta',
    JSON.stringify({ homeDesignId: input.homeDesignId, title: input.title, note: input.note, planLevels: input.plans.map((p) => p.level), renderIds: input.renderIds?.length ? input.renderIds : undefined }),
  );
  for (const file of input.renders) form.append('renders', file, file.name);
  input.plans.forEach((p, i) => form.append('plans', new Blob([p.svg], { type: 'image/svg+xml' }), `plan-${i + 1}.svg`));
  return form;
}

export const usePublishPresentation = (id: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PublishPresentationInput) =>
      api<PublishedPresentation>(`/projects/${id}/presentations`, { method: 'POST', body: presentationForm(input) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: presentationsKey(id) });
      void qc.invalidateQueries({ queryKey: [...projectsKey, 'list'] });
    },
  });
};

/** Opening a version marks the client's answers on it as seen: the list badge and the projects page badge go away. */
export const useMarkPresentationSeen = (id: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) => api<void>(`/projects/${id}/presentations/${version}/seen`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: presentationsKey(id) });
      void qc.invalidateQueries({ queryKey: [...projectsKey, 'list'] });
      void qc.invalidateQueries({ queryKey: projectKey(id) });
    },
  });
};

/** The client's answer on one item, without a session; the page refreshes the presentation to show it. */
export const useRespondToPresentation = (token: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PresentationRespondBody) =>
      api<PresentationItemFeedback>(`/public/project-shares/${token}/responses`, { method: 'POST', body, auth: false }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['public-project', token] }),
  });
};

// ───────────────────────── PRO-V1-6: bulk quote requests ─────────────────────────

export type QuoteSkipReason =
  | 'INQUIRY_DISABLED'
  | 'VENDOR_UNAVAILABLE'
  | 'DISPLAY_ONLY'
  | 'NO_QUOTABLE_ITEMS'
  | 'RECENTLY_REQUESTED'
  | 'TOO_MANY_VENDORS';
export interface QuoteItem {
  productId: string;
  kind: 'product' | 'surface';
  name: string;
  variantName: string | null;
  quantity: number;
  unit: 'PIECE' | 'M2' | 'LITRE';
  unitPrice: number;
  total: number;
}
export interface QuoteRoom {
  name: string;
  items: QuoteItem[];
}
export interface QuoteSkipped {
  vendorName: string;
  itemCount: number;
  reason: QuoteSkipReason;
}
export interface QuotePreview {
  professional: boolean;
  currency: string;
  vendors: { vendorName: string; itemCount: number; total: number; rooms: QuoteRoom[] }[];
  skipped: QuoteSkipped[];
}
export interface QuoteThread {
  threadId: string;
  number: number;
  vendorName: string;
  vendorSlug: string;
  itemCount: number;
  total: number;
  currency: string;
  professional: boolean;
  status: 'SENT' | 'ANSWERED';
  answeredAt: string | null;
}
export interface QuoteRequest {
  id: string;
  createdAt: string;
  note: string | null;
  threads: QuoteThread[];
  skipped: QuoteSkipped[];
}

const quoteRequestsKey = (id: string) => [...projectKey(id), 'quote-requests'] as const;

export const useQuoteRequests = (id: string) =>
  useQuery({
    queryKey: quoteRequestsKey(id),
    queryFn: () => api<QuoteRequest[]>(`/projects/${id}/quote-requests`),
  });

/** What a click would send now (nothing is sent). */
export const useQuotePreview = (id: string, homeDesignId: string | null) =>
  useQuery({
    queryKey: [...quoteRequestsKey(id), 'preview', homeDesignId],
    queryFn: () =>
      api<QuotePreview>(
        `/projects/${id}/quote-requests/preview?homeDesignId=${encodeURIComponent(homeDesignId!)}`,
      ),
    enabled: !!homeDesignId,
  });

export const useSendQuoteRequest = (id: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { homeDesignId: string; note?: string }) =>
      api<QuoteRequest>(`/projects/${id}/quote-requests`, { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: quoteRequestsKey(id) }),
  });
};
