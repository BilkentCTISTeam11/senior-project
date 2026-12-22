import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query';
import type { DollhouseInput, HomeContents, HomePlanInput } from '@keyif/scene-engine';
import type { HomeExterior, RaisedArea, RoomOpening, RoomStructure, RoomZone, StructureOpening } from '@keyif/scene-schema';
import { api, isApiError } from '../api/client';
import type { MergeResponse } from './mergeNesting';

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
  /** P3-4: the named sub-areas of an open-plan room (room frame, metres); absent = none. The plan and the area table read them. */
  zones?: RoomZone[];
  /** P3-6k: RoomPlan saw a stair in this room (derived by the server); with kind STAIR_HALL it makes the room a stair room. */
  hasCapturedStairs?: boolean;
  /** P3-6l: the room's scanned stairs boxes (room frame, geometry and category only); the editor suggests a stair from them. */
  stairObjects?: { category: string; width: number; depth: number; height: number; position: { x: number; y: number; z: number }; rotationY: number }[];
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
  /** P3-3d: where the capture put the space before a manual placement; null when it was never moved by hand. */
  scanPose?: { x: number; z: number; rotationY: number } | null;
  /** P3-3d: true while scans place the space; false once it was placed by hand (the alignment proposal leaves such a room alone). Absent counts as true. */
  captureManaged?: boolean;
  /**
   * P3-5 5b: for an UNPLACED room of a resumed scan session, where the room is in that session's own frame and the session's key; null
   * once it is placed (or for a room that never belonged to a block). Spaces with the same `key` are one block (`sessionBlocks`).
   */
  sessionPose?: { key: string; x: number; z: number; rotationY: number } | null;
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
  /** P3-8c: the user's estimate of the outer wall thickness, metres; null = not entered. */
  outerWallThickness?: number | null;
  /** P3-8a/8c: the plan's north direction, radians; null = not set. */
  northAngle?: number | null;
  /**
   * P3-9 S5 (capability `home-exterior@1`): the exterior settings (roof, height above the ground, per-door answers ...). `null` = nothing
   * chosen (derived defaults). ABSENT = an API that does not know the field: the "Dış görünüm" card is hidden (`exteriorSupported`).
   */
  exterior?: HomeExterior | null;
  /**
   * P3-7 S11a (detail read, owner only): the building this home is a unit of and its live unit count. `null` = not a unit of any of the caller's
   * buildings; ABSENT = an older API (unknown: the walk gate treats it as no building, `isVillaHome`).
   */
  buildingUnit?: { buildingId: string; unitCount: number } | null;
  /** B7: the client project this home is linked to, if any. ABSENT = an older API without the field. */
  project?: { id: string; name: string } | null;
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

/**
 * P3-6i retry rule for a read that only decorates the editor: one retry for a network error or a 5xx, none for an answer
 * that will not change (401, 403, 404 and the other 4xx).
 */
export const homeRetry = (failureCount: number, error: unknown): boolean => {
  if (failureCount >= 1) return false;
  if (isApiError(error)) return error.statusCode >= 500;
  return true;
};

/** `options.retry` (P3-6i, the room editor): a failed read means "no home data", never a retry storm (see `homeRetry`). */
export const useHome = (id: string | undefined, enabled = true, options: { retry?: false | typeof homeRetry } = {}) =>
  useQuery({
    queryKey: homeKey(id ?? ''),
    queryFn: () => api<HomeDetail>(`/homes/${id}`),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
    ...options,
  });

export const homeContentsKey = (homeId: string, levelId: string) => ['homes', homeId, 'contents', levelId] as const;

/**
 * P3-3e-3 S3: the furniture boxes of ONE level of a home (`GET /homes/:id/contents?levelId=`, capability `home-contents@1`). Ask only for
 * the level a view shows (`enabled` is the caller's stage rule: the level and room stages of the overview, the chosen level of the
 * classic 3D, never the outside). The conditional GET is the browser's job: the API answers `ETag` with `Cache-Control: private,
 * no-cache`, `api()` sets no `cache` option, so `fetch` revalidates with If-None-Match by itself and a 304 reaches us as the cached 200
 * body (nothing to store here). `staleTime: 0`: a design save in the editor (where a hide is recorded) does not invalidate `['homes']`, so
 * every entry into the stage revalidates. React Query keeps the data identity across an unchanged answer, which keeps the boxes' memo.
 * A 404 (an API without the route, or a level that is not the caller's) is "no boxes": `null`, never an error; any other failure is an
 * error state the views do not show. The previous level's answer stays until the next level's answer is in (so the boxes do not drop at the
 * first frame of a level change), but never another home's; it does NOT keep the departing level's boxes for the whole slide (see S3 notes).
 */
export const useHomeContents = (homeId: string | undefined, levelId: string | null | undefined, enabled = true) =>
  useQuery({
    queryKey: homeContentsKey(homeId ?? '', levelId ?? ''),
    queryFn: async (): Promise<HomeContents | null> => {
      try {
        return await api<HomeContents>(`/homes/${homeId}/contents?levelId=${encodeURIComponent(levelId ?? '')}`);
      } catch (error) {
        if (isApiError(error) && error.statusCode === 404) return null;
        throw error;
      }
    },
    enabled: Boolean(homeId) && Boolean(levelId) && enabled,
    staleTime: 0,
    retry: homeRetry,
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === homeId ? keepPreviousData(previous) : undefined),
  });

/** Renames the home; a stale `baseUpdatedAt` answers 409 HOME_CHANGED (see `handleHomeChanged`). */
export const renameHome = (id: string, name: string, baseUpdatedAt: string) =>
  api<unknown>(`/homes/${id}`, { method: 'PATCH', body: { name, baseUpdatedAt } });

/** P3-8c: sets the plan-export fields of the home (`null` clears one); a stale `baseUpdatedAt` answers 409 HOME_CHANGED. */
export const updateHomePlanSettings = (id: string, fields: { outerWallThickness?: number | null; northAngle?: number | null }, baseUpdatedAt: string) =>
  api<unknown>(`/homes/${id}`, { method: 'PATCH', body: { ...fields, baseUpdatedAt } });

/** P3-9: whether the API sent the `exterior` key (`null` counts): an API without `home-exterior@1` leaves it out. */
export const exteriorSupported = (home: Pick<HomeDetail, 'exterior'>): boolean => home.exterior !== undefined;

/**
 * P3-9: replaces (an object) or clears (`null`) the exterior settings in ONE PATCH, guarded by `baseUpdatedAt` (409 HOME_CHANGED when stale).
 * The object is the whole `HomeExterior`: the API replaces, it never merges. Answers the home detail (the caller puts it in the cache).
 */
export const updateHomeExterior = (id: string, exterior: HomeExterior | null, baseUpdatedAt: string) =>
  api<HomeDetail>(`/homes/${id}`, { method: 'PATCH', body: { exterior, baseUpdatedAt } });

export type ExteriorErrorKind =
  | { kind: 'invalid'; path: string; reason: string } // 400 EXTERIOR_INVALID: `details.path` names the first bad field ('' = the whole object)
  | { kind: 'changed' } // 409 HOME_CHANGED: reload, keep the draft
  | { kind: 'oldApi' } // 400 VALIDATION_FAILED naming `exterior`: an API that does not know the field
  | { kind: 'other' };

/** What a failed exterior save means for the card. */
export function exteriorErrorKind(error: unknown): ExteriorErrorKind {
  if (!isApiError(error)) return { kind: 'other' };
  if (error.code === 'HOME_CHANGED') return { kind: 'changed' };
  if (error.code === 'EXTERIOR_INVALID') {
    const d = (error.details ?? {}) as { path?: unknown; reason?: unknown };
    return { kind: 'invalid', path: typeof d.path === 'string' ? d.path : '', reason: typeof d.reason === 'string' ? d.reason : '' };
  }
  // An API without the field rejects the unknown property with class-validator's list ("property exterior should not exist").
  if (error.code === 'VALIDATION_FAILED' && Array.isArray(error.details) && error.details.some((x) => typeof x === 'string' && /\bexterior\b/.test(x))) return { kind: 'oldApi' };
  return { kind: 'other' };
}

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

// ---- P3-6c stairs --------------------------------------------------------------------------------------------------

export interface StairWriteBody {
  params: unknown;
  spaceAId: string;
  spaceBId: string;
  /** P3-6n "yine de kaydet": the API skips the solid conflict 409 STAIR_GEOMETRY_CONFLICT for this write (unresolved geometry still 422). */
  acknowledgeConflicts?: boolean;
}

/** After a stair write the home (plan, dollhouse, card) and the lists that count its parts are refetched. */
const invalidateHomes = (queryClient: QueryClient) => queryClient.invalidateQueries({ queryKey: ['homes'] });

/** `POST /homes/:id/connections` for a STAIR; the API orders the pair lower -> A / upper -> B. */
export async function addStair(queryClient: QueryClient, homeId: string, body: StairWriteBody, baseUpdatedAt?: string): Promise<unknown> {
  const result = await api<unknown>(`/homes/${homeId}/connections`, {
    method: 'POST',
    body: { kind: 'STAIR', ...body, ...(baseUpdatedAt ? { baseUpdatedAt } : {}) },
  });
  await invalidateHomes(queryClient);
  return result;
}

export async function updateStair(queryClient: QueryClient, homeId: string, connectionId: string, body: StairWriteBody, baseUpdatedAt?: string): Promise<unknown> {
  const result = await api<unknown>(`/homes/${homeId}/connections/${connectionId}`, {
    method: 'PATCH',
    body: { ...body, ...(baseUpdatedAt ? { baseUpdatedAt } : {}) },
  });
  await invalidateHomes(queryClient);
  return result;
}

/** Takes the home lock but no `baseUpdatedAt`: the last write wins. */
export async function deleteStair(queryClient: QueryClient, homeId: string, connectionId: string): Promise<void> {
  await api<unknown>(`/homes/${homeId}/connections/${connectionId}`, { method: 'DELETE' });
  await invalidateHomes(queryClient);
}

/**
 * `PATCH /homes/:id/spaces/:spaceId` (the API's `UpdateSpaceDto`): any of the transform fields (`x`, `z`, `rotationY`,
 * `elevation` in metres relative to the level) plus `baseUpdatedAt`; a stale one answers 409 HOME_CHANGED.
 */
export interface SpaceUpdateBody {
  x?: number;
  z?: number;
  rotationY?: number;
  elevation?: number;
  levelId?: string;
  /** P3-6k: `STAIR_HALL` marks the room as a stair room ("Merdiven odası yap"). */
  kind?: string;
  baseUpdatedAt?: string;
}

/** P3-6h h2.8: aligns a space's floor ("Zemine hizala"); the home (plan, dollhouse, stairs) is refetched afterwards. */
export async function updateSpace(queryClient: QueryClient, homeId: string, spaceId: string, body: SpaceUpdateBody): Promise<unknown> {
  const result = await api<unknown>(`/homes/${homeId}/spaces/${spaceId}`, { method: 'PATCH', body });
  await invalidateHomes(queryClient);
  return result;
}

export type StairErrorKind =
  | { kind: 'changed' } // 409 HOME_CHANGED: reload, keep the draft
  | { kind: 'downgrade' } // 409 STAIR_VERSION_DOWNGRADE: saved with a newer version elsewhere
  | { kind: 'gone' } // 404: deleted elsewhere, close the editor and reload
  | { kind: 'params'; path: (string | number)[] } // 422 STAIR_PARAMS with the zod field path
  | { kind: 'floorHeight' } // 422 STAIR_FLOOR_HEIGHT
  | { kind: 'overlap' } // 409 STAIR_OVERLAP (P3-6k): move the stair; not a reload
  | { kind: 'roomNotEligible' } // 422 STAIR_ROOM_NOT_ELIGIBLE (P3-6k)
  | { kind: 'solid' } // 409 STAIR_GEOMETRY_CONFLICT (E22d): the stair runs into a wall, column or other solid; not a reload
  | { kind: 'solidUnresolved' } // 422 STAIR_GEOMETRY_UNRESOLVED (E22d)
  | { kind: 'footprintOutside' } // 422 STAIR_FOOTPRINT_OUTSIDE_ROOM (P3-6n): the footprint is not inside the lower room
  | { kind: 'invalid' } // 400 CONNECTION_INVALID
  | { kind: 'other' };

/** The API sends the zod path dotted ("steps.2.rise"); an array is accepted too. Numeric parts become numbers. */
function parseIssuePath(path: unknown): (string | number)[] {
  const parts = Array.isArray(path) ? (path as unknown[]) : typeof path === 'string' && path !== '' ? path.split('.') : [];
  return parts.map((p) => (typeof p === 'string' && /^\d+$/.test(p) ? Number(p) : (p as string | number)));
}

/** R5: maps a failed stair write to what the editor does about it. A reload is queued for `changed` and `gone`. */
export function mapStairError(queryClient: QueryClient, homeId: string, error: unknown): StairErrorKind {
  if (!isApiError(error)) return { kind: 'other' };
  if (error.code === 'HOME_CHANGED') {
    handleHomeChanged(queryClient, homeId, error);
    return { kind: 'changed' };
  }
  if (error.code === 'STAIR_VERSION_DOWNGRADE') return { kind: 'downgrade' };
  if (error.statusCode === 404) {
    void queryClient.invalidateQueries({ queryKey: ['homes'] });
    return { kind: 'gone' };
  }
  if (error.code === 'STAIR_PARAMS') {
    return { kind: 'params', path: parseIssuePath((error.details as { path?: unknown } | undefined)?.path) };
  }
  if (error.code === 'STAIR_FLOOR_HEIGHT') return { kind: 'floorHeight' };
  if (error.code === 'STAIR_OVERLAP') return { kind: 'overlap' };
  if (error.code === 'STAIR_ROOM_NOT_ELIGIBLE') return { kind: 'roomNotEligible' };
  if (error.code === 'STAIR_GEOMETRY_CONFLICT') return { kind: 'solid' };
  if (error.code === 'STAIR_GEOMETRY_UNRESOLVED') return { kind: 'solidUnresolved' };
  if (error.code === 'STAIR_FOOTPRINT_OUTSIDE_ROOM') return { kind: 'footprintOutside' };
  if (error.code === 'CONNECTION_INVALID') return { kind: 'invalid' };
  return { kind: 'other' };
}

// ---- P3-4d merge ("Tek oda yap") -----------------------------------------------------------------------------------

/**
 * `POST /homes/:id/spaces/:spaceId/merge` (`:spaceId` = the smaller room B, which becomes a zone of `intoSpaceId`). A dry run writes and
 * takes no lock and answers the summary only; it is the data of the confirmation, so nothing is refetched.
 */
export const previewMerge = (homeId: string, spaceId: string, intoSpaceId: string) =>
  api<MergeResponse>(`/homes/${homeId}/spaces/${spaceId}/merge`, { method: 'POST', body: { intoSpaceId, dryRun: true } });

/**
 * True for the 404 of a server that has no merge route at all (Nest's own "Cannot POST /..."; the error filter gives it the same code as a real
 * not-found and no details). The merge service's own 404s ("Home not found.", "Space not found." with `details.spaceId`) are real: the home
 * changed, reload it; they never mean "old API".
 */
export const isMergeRouteMissing = (error: unknown): boolean =>
  isApiError(error) && error.statusCode === 404 && error.details === undefined && /^Cannot (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \//i.test(error.message);

/** The real merge (not undoable), guarded by the home's `updatedAt`; `replay: true` is the retry of a merge that already happened. */
export async function mergeSpace(queryClient: QueryClient, homeId: string, spaceId: string, intoSpaceId: string, baseUpdatedAt: string): Promise<MergeResponse> {
  const result = await api<MergeResponse>(`/homes/${homeId}/spaces/${spaceId}/merge`, { method: 'POST', body: { intoSpaceId, baseUpdatedAt } });
  await invalidateHomes(queryClient);
  return result;
}

// ---- P3-3d manual placement ----------------------------------------------------------------------------------------

export interface PlacementSpaceBody {
  id: string;
  x: number;
  z: number;
  rotationY: number;
}

/**
 * `PUT /homes/:id/placements`: one atomic write of the moved spaces' poses. `baseUpdatedAt` is required (409 HOME_CHANGED when
 * stale). The server re-bases a moved hall's stairs (409 STAIR_OVERLAP / 422 STAIR_PARAMS roll the whole write back) and answers
 * the home detail, which the caller puts in the cache (`setQueryData`); sending a space's `scanPose` back restores it.
 */
export const savePlacements = (homeId: string, body: { baseUpdatedAt: string; spaces: PlacementSpaceBody[] }) =>
  api<HomeDetail>(`/homes/${homeId}/placements`, { method: 'PUT', body });

/** Reloads the home now (ignoring the cache), puts it in the cache and returns it; used after a 409 on a placement save. */
export const refetchHome = (queryClient: QueryClient, homeId: string): Promise<HomeDetail> =>
  queryClient.fetchQuery({ queryKey: homeKey(homeId), queryFn: () => api<HomeDetail>(`/homes/${homeId}`), staleTime: 0 });

// ---- P3-5 5b S6 block placement ------------------------------------------------------------------------------------------------

/**
 * `PUT /homes/:id/capture-blocks/:sessionKey/placement`: the poses of EVERY member of one pending scan (block) in the home frame, in one
 * transaction. `baseUpdatedAt` is required (409 HOME_CHANGED when stale); a listed room that is not a member, or a member left out, is
 * 409 BLOCK_CHANGED. Answers the home detail like `savePlacements`, which the caller puts in the cache.
 */
export const placeCaptureBlock = (homeId: string, sessionKey: string, body: { baseUpdatedAt: string; spaces: PlacementSpaceBody[] }) =>
  api<HomeDetail>(`/homes/${homeId}/capture-blocks/${sessionKey}/placement`, { method: 'PUT', body });

/**
 * `POST /homes/:id/connections` for a DOOR between two rooms through their openings (the connection is USER-made, so later capture
 * layouts never touch it). `baseUpdatedAt` is optional. Answers the home detail.
 */
export const addDoorConnection = (homeId: string, body: { spaceAId: string; openingAId: string; spaceBId: string; openingBId: string; baseUpdatedAt?: string }) =>
  api<HomeDetail>(`/homes/${homeId}/connections`, { method: 'POST', body: { kind: 'DOOR', ...body } });

export type PlacementErrorKind = 'changed' | 'stairOverlap' | 'stairParams' | 'stairSolid' | 'stairSolidUnresolved' | 'gone' | 'other';

/** What a failed placement save means for the panel (the caller refetches on `changed`). */
export function placementErrorKind(error: unknown): PlacementErrorKind {
  if (!isApiError(error)) return 'other';
  if (error.code === 'HOME_CHANGED') return 'changed';
  if (error.code === 'STAIR_OVERLAP') return 'stairOverlap';
  if (error.code === 'STAIR_PARAMS') return 'stairParams';
  // E22d: 409 STAIR_GEOMETRY_CONFLICT is not "home changed" (no reload); 422 STAIR_GEOMETRY_UNRESOLVED.
  if (error.code === 'STAIR_GEOMETRY_CONFLICT') return 'stairSolid';
  if (error.code === 'STAIR_GEOMETRY_UNRESOLVED') return 'stairSolidUnresolved';
  if (error.statusCode === 404) return 'gone';
  return 'other';
}

/** What a failed BLOCK placement save means: BLOCK_CHANGED is "reload and try again" like HOME_CHANGED; the rest as `placementErrorKind`. */
export function blockPlacementErrorKind(error: unknown): PlacementErrorKind {
  if (isApiError(error) && error.code === 'BLOCK_CHANGED') return 'changed';
  return placementErrorKind(error);
}
