import { unwrap, type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { client } from '../api/client';

/**
 * P3-8a Rev 3 R3-8: the phone reads buildings, never writes them (no create, edit, layout, schedule or CSV). Both reads go through the shared
 * in-memory query client: nothing is persisted on the device (no persister, no AsyncStorage), and a logout or an account switch clears it.
 * The responses are cut down to the fields the screens show AT THE QUERY, so the cache holds no `bbNo`, no deed area, no schedule and no
 * placement: the phone has no use for them and Rev 3 keeps them off the phone.
 */
type JsonOk<T, S extends number> = T extends { responses: { [K in S]: { content: { 'application/json': infer R } } } } ? R : never;
type BuildingSummaryWire = JsonOk<ApiPaths['/api/v1/buildings']['get'], 200>[number];
type BuildingDetailWire = JsonOk<ApiPaths['/api/v1/buildings/{id}']['get'], 200>;

export interface BuildingListItem {
  id: string;
  name: string;
  blockName: string | null;
  levelCount: number;
  unitCount: number;
}
export interface BuildingUnitItem {
  homeId: string;
  name: string;
  unitNo: string | null;
  kind: string;
  /** The server's "3+1" hint (an estimate: the screen always shows it as "3+1 (tahmini)"); null when there is none. */
  roomSummary: string | null;
  warningCount: number;
}
export interface BuildingScreenData {
  id: string;
  name: string;
  blockName: string | null;
  levelCount: number;
  unitCount: number;
  units: BuildingUnitItem[];
}

export const buildingsKey = ['buildings', 'list'] as const;
export const buildingKey = (id: string) => ['buildings', id] as const;

export function toListItem(wire: BuildingSummaryWire): BuildingListItem {
  return { id: wire.id, name: wire.name, blockName: wire.blockName, levelCount: wire.levelCount, unitCount: wire.unitCount };
}

/** Units whose home was deleted ("removed") cannot be opened and are left out, with them out of the count. */
export function toScreenData(wire: BuildingDetailWire): BuildingScreenData {
  const units = wire.units.filter((u) => !u.removed).map((u): BuildingUnitItem => ({
    homeId: u.homeId, name: u.name, unitNo: u.unitNo, kind: u.kind, roomSummary: u.roomSummary?.label ?? null, warningCount: u.warnings.length,
  }));
  return { id: wire.building.id, name: wire.building.name, blockName: wire.building.blockName, levelCount: wire.levels.length, unitCount: units.length, units };
}

/**
 * The user's buildings. One request when it is enabled and nothing fresh is cached (`staleTime` 60 s, so a tab remount or an app foreground
 * inside a minute asks nothing); a failure is not retried (`retry: false`: no request storm, the Rooms row just stays hidden) and a manual
 * retry is the list screen's button. Reads take no quota action: a downgraded user still reads.
 */
export const useBuildings = (enabled = true) =>
  useQuery({
    queryKey: buildingsKey,
    queryFn: async () => {
      const wire = await unwrap<BuildingSummaryWire[]>(client.GET('/api/v1/buildings'));
      return Array.isArray(wire) ? wire.map(toListItem) : [];
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });

/** `enabled` is the building-massing@1 gate (the screen's capability check): an older API is not asked for the building at all. */
export const useBuilding = (id: string | null | undefined, enabled = true) =>
  useQuery({
    queryKey: buildingKey(id ?? ''),
    queryFn: async () => toScreenData(await unwrap<BuildingDetailWire>(client.GET('/api/v1/buildings/{id}', { params: { path: { id: id! } } }))),
    enabled: !!id && enabled,
  });
