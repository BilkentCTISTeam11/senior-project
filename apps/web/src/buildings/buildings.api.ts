import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, apiDownload, isApiError } from '../api/client';

/**
 * P3-8a first slice: the buildings API (hand-written, as the rest of the web; shapes follow `BuildingSummaryResponse`,
 * `BuildingDetailResponse` and `FootprintsResponse` in packages/api-client/src/schema.d.ts).
 * Angles on the wire are radians; the screens convert to degrees.
 */
export const BUILDING_KINDS = ['RESIDENTIAL', 'COMMERCIAL', 'MIXED', 'OTHER'] as const;
export type BuildingKind = (typeof BUILDING_KINDS)[number];
export const LEVEL_KINDS = ['BASEMENT', 'SEMI_BASEMENT', 'GROUND', 'NORMAL', 'MEZZANINE', 'ROOF_FLOOR', 'TERRACE', 'ATTIC'] as const;
export type BuildingLevelKind = (typeof LEVEL_KINDS)[number];
export const UNIT_KINDS = ['FLAT', 'SHOP', 'OFFICE', 'STORAGE', 'PARKING', 'COMMON', 'TECHNICAL', 'OTHER'] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

export interface Building {
  id: string;
  name: string;
  blockName: string | null;
  kind: BuildingKind;
  northAngle: number | null;
  createdAt: string;
  /** Send as `baseUpdatedAt` of PATCH. */
  updatedAt: string;
}
export interface BuildingSummary extends Building {
  levelCount: number;
  unitCount: number;
}
export interface BuildingLevel {
  id: string;
  name: string;
  kind: BuildingLevelKind;
  sortOrder: number;
  elevation: number;
}
export interface UnitPlacement {
  bx: number;
  bz: number;
  bRotationY: number;
}
export interface UnitMapping {
  homeLevelId: string;
  buildingLevelId: string;
}
export interface BuildingUnit {
  homeId: string;
  name: string;
  kind: UnitKind;
  unitNo: string | null;
  bbNo: string | null;
  deedGrossArea: number | null;
  placement: UnitPlacement | null;
  by: number;
  mappings: UnitMapping[];
  removed: boolean;
  createdAt: string;
  /** Send as `baseUpdatedAt` of PATCH. */
  updatedAt: string;
}
export interface ScheduleRow {
  homeId: string;
  blockName: string | null;
  unitNo: string | null;
  bbNo: string | null;
  name: string;
  kind: string;
  kindLabel: string;
  levelIds: string[];
  levelNames: string[];
  netArea: number;
  openArea: number;
  deedGrossArea: number | null;
  roomCount: number;
  unplacedRooms: number;
  removed: boolean;
  notes: string[];
}
export interface Schedule {
  areaBasis: 'SCAN_NET_PER_ROOM';
  areaBasisNote: string;
  areaLabel: string;
  rows: ScheduleRow[];
  totals: {
    unitCount: number;
    removedCount: number;
    netArea: number;
    openArea: number;
    perLevel: { levelId: string; name: string; netArea: number; openArea: number }[];
    unmapped: { netArea: number; openArea: number };
    note: string;
  };
  toleranceNote: string;
  notice: string;
}
export interface BuildingDetail {
  building: Building;
  levels: BuildingLevel[];
  units: BuildingUnit[];
  schedule: Schedule;
}
export interface FootprintUnit {
  homeId: string;
  placement: UnitPlacement;
  by: number;
  fallback: boolean;
  /** Multi-polygon in the unit's home frame: polygons of rings (outer first, holes after). */
  outline: number[][][][];
}
export interface Footprints {
  levelId: string;
  units: FootprintUnit[];
}

export interface CreateBuildingBody {
  name: string;
  blockName?: string;
  kind?: BuildingKind;
  northAngle?: number;
  levels?: { name: string; kind?: BuildingLevelKind; elevation: number }[];
}
export interface UpdateBuildingBody {
  baseUpdatedAt: string;
  name?: string;
  blockName?: string | null;
  kind?: BuildingKind;
  northAngle?: number | null;
}
export interface LevelBody {
  name?: string;
  kind?: BuildingLevelKind;
  elevation?: number;
}
export interface UnitBody {
  kind?: UnitKind;
  unitNo?: string | null;
  bbNo?: string | null;
  deedGrossArea?: number | null;
  by?: number;
  placement?: UnitPlacement | null;
  /** Replace-all. */
  mappings?: UnitMapping[];
}

export const buildingsListKey = ['buildings', 'list'] as const;
export const buildingKey = (id: string) => ['buildings', id] as const;
export const footprintsKey = (id: string, levelId: string) => ['buildings', id, 'footprints', levelId] as const;

const base = (id: string) => `/buildings/${id}`;

export const useBuildings = () => useQuery({ queryKey: buildingsListKey, queryFn: () => api<BuildingSummary[]>('/buildings') });

export const useBuilding = (id: string | undefined) =>
  useQuery({ queryKey: buildingKey(id ?? ''), queryFn: () => api<BuildingDetail>(base(id ?? '')), enabled: Boolean(id) });

/** The footprints of one building level; the browser revalidates with the API's `ETag` (If-None-Match) on its own. */
export const useFootprints = (id: string | undefined, levelId: string | undefined) =>
  useQuery({
    queryKey: footprintsKey(id ?? '', levelId ?? ''),
    queryFn: () => api<Footprints>(`${base(id ?? '')}/footprints?levelId=${encodeURIComponent(levelId ?? '')}`),
    enabled: Boolean(id) && Boolean(levelId),
  });

/** Every write refetches the detail (levels, units, schedule), the list counts and the footprints. */
export const invalidateBuilding = (queryClient: QueryClient, id?: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: buildingsListKey }),
    queryClient.invalidateQueries({ queryKey: id ? ['buildings', id] : ['buildings'] }),
  ]);

/** The same limits as the API's DTOs (`dto/building.dto.ts`, `buildings.rules.ts`). */
export const BB_NO_MAX_LENGTH = 30;
export const UNIT_NO_MAX_LENGTH = 20;
export const MAX_DEED_AREA = 1_000_000;

export const isBuildingChanged = (error: unknown): boolean => isApiError(error) && (error.code === 'BUILDING_CHANGED' || error.code === 'UNIT_CHANGED');

/** The units named by a 409 LEVEL_HAS_UNITS (`details.units`); empty for any other error. */
export function levelHasUnits(error: unknown): { homeId: string; name: string }[] | null {
  if (!isApiError(error) || error.code !== 'LEVEL_HAS_UNITS') return null;
  const units = (error.details as { units?: unknown } | undefined)?.units;
  return Array.isArray(units) ? (units as { homeId: string; name: string }[]) : [];
}

export const createBuilding = (body: CreateBuildingBody) => api<BuildingDetail>('/buildings', { method: 'POST', body });
export const updateBuilding = (id: string, body: UpdateBuildingBody) => api<Building>(base(id), { method: 'PATCH', body });
export const deleteBuilding = (id: string) => api<void>(base(id), { method: 'DELETE' });
export const addLevel = (id: string, body: { name: string; kind?: BuildingLevelKind; elevation: number }) =>
  api<BuildingLevel>(`${base(id)}/levels`, { method: 'POST', body });
export const updateLevel = (id: string, levelId: string, body: LevelBody) =>
  api<BuildingLevel>(`${base(id)}/levels/${levelId}`, { method: 'PATCH', body });
export const deleteLevel = (id: string, levelId: string) => api<void>(`${base(id)}/levels/${levelId}`, { method: 'DELETE' });
export const orderLevels = (id: string, levelIds: string[]) =>
  api<BuildingLevel[]>(`${base(id)}/levels/order`, { method: 'PUT', body: { levelIds } });
export const addUnit = (id: string, body: UnitBody & { homeId: string }) => api<BuildingUnit>(`${base(id)}/units`, { method: 'POST', body });
export const updateUnit = (id: string, homeId: string, body: UnitBody & { baseUpdatedAt: string }) =>
  api<BuildingUnit>(`${base(id)}/units/${homeId}`, { method: 'PATCH', body });
export const removeUnit = (id: string, homeId: string) => api<void>(`${base(id)}/units/${homeId}`, { method: 'DELETE' });
/** Saves the schedule as the API's CSV (UTF-8 with BOM, `;` separated). */
export const downloadScheduleCsv = (id: string) => apiDownload(`${base(id)}/schedule.csv`, 'renoda-bina-alan-tablosu.csv');

/** A write that refetches the building afterwards (also on a failure: a 409 means the server state moved on). */
function useBuildingMutation<V, R>(id: string | undefined, fn: (vars: V) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => invalidateBuilding(queryClient, id) });
}

export const useCreateBuilding = () => {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: createBuilding, onSuccess: () => invalidateBuilding(queryClient) });
};
export const usePatchBuilding = (id: string) => useBuildingMutation(id, (body: UpdateBuildingBody) => updateBuilding(id, body));
/**
 * Deleting a building must not refetch it: the page still observes `['buildings', id]` (and its footprints) until the caller has
 * navigated away, and a refetch of a deleted row is a 404 per query (and per retry). So only the list is invalidated (it is not
 * mounted on this page; it refetches when the list opens) and any refetch already in flight for this building is cancelled.
 * The caller navigates with `replace`, so the stale entry is not on the way back either.
 */
export const useDeleteBuilding = (id: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => deleteBuilding(id),
    onSuccess: async () => {
      await queryClient.cancelQueries({ queryKey: buildingKey(id) });
      await queryClient.invalidateQueries({ queryKey: buildingsListKey });
    },
  });
};
export const useAddLevel = (id: string) => useBuildingMutation(id, (body: Parameters<typeof addLevel>[1]) => addLevel(id, body));
export const usePatchLevel = (id: string) => useBuildingMutation(id, (v: { levelId: string; body: LevelBody }) => updateLevel(id, v.levelId, v.body));
export const useDeleteLevel = (id: string) => useBuildingMutation(id, (levelId: string) => deleteLevel(id, levelId));
/**
 * The PUT answers with the new level order: it goes into the cached detail at once, so "the latest server order" is in hand even before
 * (or without) the refetch. The mutation stays pending until that refetch has finished (`onSettled` returns its promise), which is what
 * the editor's disabled buttons wait for.
 */
export const useOrderLevels = (id: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (levelIds: string[]) => orderLevels(id, levelIds),
    onSuccess: (levels) => {
      if (Array.isArray(levels)) queryClient.setQueryData<BuildingDetail>(buildingKey(id), (detail) => (detail ? { ...detail, levels } : detail));
    },
    onSettled: () => invalidateBuilding(queryClient, id),
  });
};
export const useAddUnit = (id: string) => useBuildingMutation(id, (body: UnitBody & { homeId: string }) => addUnit(id, body));
export const usePatchUnit = (id: string) =>
  useBuildingMutation(id, (v: { homeId: string; body: UnitBody & { baseUpdatedAt: string } }) => updateUnit(id, v.homeId, v.body));
export const useRemoveUnit = (id: string) => useBuildingMutation(id, (homeId: string) => removeUnit(id, homeId));
