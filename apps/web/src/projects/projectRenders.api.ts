import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { ProjectDetail } from './projects.api';

/** PRO-V1-7b: the stored renders of a project (shapes follow `ProjectRenderResponse` in packages/api-client). */
export interface ProjectRender {
  id: string;
  /** With `position`: the renders of one batch, in the order of the cameras. */
  batchId: string;
  position: number;
  name: string;
  designId: string;
  designName: string;
  width: number;
  height: number;
  url: string;
  thumbUrl: string;
  createdAt: string;
}

const base = (projectId: string) => `/projects/${projectId}/renders`;
export const projectRendersKey = (projectId: string) => ['projects', projectId, 'renders'] as const;

/** Stored renders are listed also while the feature is off; an API that does not know them is not asked. */
export const useProjectRenders = (project: ProjectDetail) =>
  useQuery({
    queryKey: projectRendersKey(project.id),
    queryFn: () => api<ProjectRender[]>(base(project.id)),
    enabled: project.features?.projectRenders !== undefined,
  });

/** The API's limit per project. */
export const MAX_PROJECT_RENDERS = 100;

/** The same list, asked for by the Render view, which offers it only when the server stores renders. */
export const useProjectRenderList = (projectId: string) =>
  useQuery({ queryKey: projectRendersKey(projectId), queryFn: () => api<ProjectRender[]>(base(projectId)) });

/** One picture of a batch. `batchId` and `position` are its key: sent again, it is answered with the stored one. */
export function storeProjectRender(
  projectId: string,
  { image, position, ...fields }: { designId: string; batchId: string; position: number; name: string; image: Blob },
  signal: AbortSignal,
): Promise<ProjectRender> {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...fields, position: String(position) })) form.append(key, value);
  form.append('image', image, 'render.jpg');
  return api<ProjectRender>(base(projectId), { method: 'POST', body: form, signal });
}

/** The list is loaded again after a refusal too: another tab may have deleted the picture. */
export const useDeleteProjectRender = (projectId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`${base(projectId)}/${id}`, { method: 'DELETE' }),
    onSettled: () => qc.invalidateQueries({ queryKey: projectRendersKey(projectId) }),
  });
};

export interface RenderBatch {
  key: string;
  designId: string;
  designName: string;
  /** When its first picture was stored. */
  createdAt: string;
  renders: ProjectRender[];
}

/** By batch, the newest first, each in the order of the cameras. A picture stored later by a retry does not move its batch. */
export function renderBatches(renders: readonly ProjectRender[]): RenderBatch[] {
  const batches = new Map<string, RenderBatch>();
  for (const r of renders) {
    const key = `${r.batchId} ${r.designId}`;
    const batch = batches.get(key);
    if (!batch) batches.set(key, { key, designId: r.designId, designName: r.designName, createdAt: r.createdAt, renders: [r] });
    else {
      batch.renders.push(r);
      if (r.createdAt < batch.createdAt) batch.createdAt = r.createdAt;
    }
  }
  for (const batch of batches.values()) batch.renders.sort((a, b) => a.position - b.position);
  return [...batches.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/** The same, with the batches of one design together and the designs in `first` before the others. */
export function batchesByDesign(renders: readonly ProjectRender[], first: ReadonlySet<string>): RenderBatch[] {
  const batches = renderBatches(renders);
  const designs = [...new Set(batches.map((b) => b.designId))];
  const rank = (b: RenderBatch) => designs.indexOf(b.designId) + (first.has(b.designId) ? 0 : designs.length);
  return batches.sort((a, b) => rank(a) - rank(b));
}
