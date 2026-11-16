import { ApiError, unwrap, type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { designsKey } from '../rooms/rooms.api';

/** P3-7 S1-S4: the home design sets (`home-design@1`) through the generated api-client. */
type JsonOk<T, S extends number> = T extends { responses: { [K in S]: { content: { 'application/json': infer R } } } } ? R : never;

export type HomeDesignSet = JsonOk<ApiPaths['/api/v1/homes/{id}/designs']['get'], 200>[number];
export type HomeDesignMember = HomeDesignSet['members'][number];
export type HomeDesignCost = JsonOk<ApiPaths['/api/v1/home-designs/{id}/cost']['get'], 200>;
export type HomeDesignMemberResult = JsonOk<ApiPaths['/api/v1/home-designs/{id}/members/{roomId}']['put'], 200>;

export const homeDesignsKey = (homeId: string) => ['home-designs', homeId] as const;
export const homeDesignCostKey = (setId: string) => ['home-designs', 'cost', setId] as const;

export const useHomeDesigns = (homeId: string, enabled: boolean) =>
  useQuery({ queryKey: homeDesignsKey(homeId), enabled, staleTime: 30_000, queryFn: () => unwrap<HomeDesignSet[]>(client.GET('/api/v1/homes/{id}/designs', { params: { path: { id: homeId } } })) });

/** Fetched only while the cost sheet of the set is open; always fresh (it follows the member designs). */
export const useHomeDesignCost = (setId: string, enabled: boolean) =>
  useQuery({ queryKey: homeDesignCostKey(setId), enabled, staleTime: 0, gcTime: 0, queryFn: () => unwrap<HomeDesignCost>(client.GET('/api/v1/home-designs/{id}/cost', { params: { path: { id: setId } } })) });

/** Everything under `['home-designs', ...]`: the lists of every home and the open cost sheets (a member design may have changed). */
export const homeDesignsAllKey = ['home-designs'] as const;
export function refreshHomeDesigns(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: homeDesignsAllKey });
}
/** Create/delete also move the standalone designs (adopt, cascade) and the quota on `me`, like the web. */
export async function refreshHomeDesignSets(): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: homeDesignsAllKey }),
    queryClient.invalidateQueries({ queryKey: designsKey }),
    queryClient.invalidateQueries({ queryKey: ['me'] }),
  ]);
}

/** `adopt: 'LATEST'` moves the rooms' newest standalone designs into the set (works at a full quota). */
export function createHomeDesign(homeId: string, name: string, adopt: boolean) {
  return unwrap<HomeDesignSet>(client.POST('/api/v1/homes/{id}/designs', { params: { path: { id: homeId } }, body: { name, adopt: adopt ? 'LATEST' : 'NONE' } }));
}
export function renameHomeDesign(setId: string, name: string) {
  return unwrap<HomeDesignSet>(client.PATCH('/api/v1/home-designs/{id}', { params: { path: { id: setId } }, body: { name } }));
}
export async function deleteHomeDesign(setId: string): Promise<void> {
  await unwrap(client.DELETE('/api/v1/home-designs/{id}', { params: { path: { id: setId } } }));
}
/** Idempotent: the room's member design of the set (created empty when there is none). */
export function ensureHomeDesignMember(setId: string, roomId: string) {
  return unwrap<HomeDesignMemberResult>(client.PUT('/api/v1/home-designs/{id}/members/{roomId}', { params: { path: { id: setId, roomId } } }));
}

export type HomeDesignErrorKind = 'quota' | 'limit' | 'gone' | 'generic';
export function homeDesignError(error: unknown): HomeDesignErrorKind {
  if (!(error instanceof ApiError)) return 'generic';
  if (error.code === 'QUOTA_EXCEEDED') return 'quota';
  if (error.code === 'HOME_LIMIT') return 'limit';
  if (error.statusCode === 404) return 'gone';
  return 'generic';
}
