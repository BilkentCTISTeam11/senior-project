import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';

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
