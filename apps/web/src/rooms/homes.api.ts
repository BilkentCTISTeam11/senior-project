import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { DollhouseInput, HomePlanInput } from '@keyif/scene-engine';
import type { RaisedArea, RoomOpening, RoomStructure, StructureOpening } from '@keyif/scene-schema';
import { api, isApiError } from '../api/client';

/**
 * P3-3b homes API (hand-written, as the rest of the web; shapes follow `HomeSummaryResponse` / `HomeDetailResponse`
 * in packages/api-client/src/schema.d.ts, with the room geometry typed by the scene schema).
 */
export interface HomeSummary {
  id: string;
  name: string;
  levelCount: number;
  spaceCount: number;
  primaryRoomId: string | null;
  updatedAt: string;
}
export interface HomeLevelView {
  id: string;
  name: string;
  elevation: number;
  sortOrder: number;
}
export interface HomeSpaceRoomView {
  id: string;
  name: string;
  ceilingHeight: number;
  floorPolygon: [number, number][];
  invalid: boolean;
  openings: RoomOpening[];
  structureOpenings: StructureOpening[];
  structures: RoomStructure[];
  /** P3-3c: raised floor areas for the dollhouse. */
  raisedAreas?: RaisedArea[];
}
export interface HomeSpaceView {
  id: string;
  kind: string;
  levelId: string;
  roomType: string | null;
  x: number;
  z: number;
  rotationY: number;
  elevation: number;
  placed: boolean;
  room: HomeSpaceRoomView;
}
export interface HomeConnectionView {
  id: string;
  kind: string;
  openingAId: string | null;
  openingBId: string | null;
  params: Record<string, unknown> | null;
  source: string;
  spaceAId: string;
  spaceBId: string | null;
  stale: boolean;
}
export interface HomeDetail {
  id: string;
  name: string;
  customName: string | null;
  levels: HomeLevelView[];
  spaces: HomeSpaceView[];
  connections: HomeConnectionView[];
  createdAt: string;
  /** Send as `baseUpdatedAt` to guard a write. */
  updatedAt: string;
}

// Compile-time check: the detail response feeds `homePlan` directly.
const _planInputCheck: HomePlanInput = null as unknown as HomeDetail;
void _planInputCheck;
const _dollhouseInputCheck: DollhouseInput = null as unknown as HomeDetail;
void _dollhouseInputCheck;

export const homesListKey = ['homes', 'list'] as const;
export const homeKey = (id: string) => ['homes', id] as const;

/** `GET /homes` runs a server sweep, so it is cached for 60 s. */
export const useHomes = (enabled = true) =>
  useQuery({ queryKey: homesListKey, queryFn: () => api<HomeSummary[]>('/homes'), staleTime: 60_000, enabled });

export const useHome = (id: string | undefined, enabled = true) =>
  useQuery({
    queryKey: homeKey(id ?? ''),
    queryFn: () => api<HomeDetail>(`/homes/${id}`),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
  });

/** Renames the home; a stale `baseUpdatedAt` answers 409 HOME_CHANGED (see `handleHomeChanged`). */
export const renameHome = (id: string, name: string, baseUpdatedAt: string) =>
  api<unknown>(`/homes/${id}`, { method: 'PATCH', body: { name, baseUpdatedAt } });

/** `baseUpdatedAt` (the home's `updatedAt`) is optional; when sent, stale answers 409 HOME_CHANGED. */
export const renameHomeLevel = (homeId: string, levelId: string, name: string, baseUpdatedAt?: string) =>
  api<unknown>(`/homes/${homeId}/levels/${levelId}`, {
    method: 'PATCH',
    body: { name, ...(baseUpdatedAt ? { baseUpdatedAt } : {}) },
  });

export const isHomeChanged = (error: unknown): boolean => isApiError(error) && error.code === 'HOME_CHANGED';

/**
 * R3: on 409 HOME_CHANGED, reloads the home (and the lists a rename touches) and returns true so the caller shows
 * `homes.changed`; any other error returns false and is the caller's to report.
 */
export function handleHomeChanged(queryClient: QueryClient, homeId: string, error: unknown): boolean {
  if (!isHomeChanged(error)) return false;
  void queryClient.invalidateQueries({ queryKey: homeKey(homeId) });
  return true;
}

/** After a successful home or level rename: the home, its list entry and the rooms list (names follow the home). */
export async function invalidateAfterHomeRename(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['homes'] }),
    queryClient.invalidateQueries({ queryKey: ['rooms'] }),
  ]);
}
