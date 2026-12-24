import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type CeilingArea,
  type CeilingFrame,
  type FrameStep,
  type RoomDocument,
  type RaisedArea,
  type RoomStructure,
  type RoomOpening,
  type RoomSource,
  type SceneDocument,
  type StructureOpening,
  type RoomZone,
  type Vec2,
} from '@keyif/scene-schema';
import { api, ApiError } from '../api/client';
import { meQueryKey } from '../auth/auth.api';

export interface RoomView {
  id: string;
  name: string;
  source: RoomSource;
  originClass: 'A' | 'B' | 'C';
  homeId: string | null;
  spaceId: string | null;
  isTemplate: boolean;
  templateKey: string | null;
  area: number;
  ceilingHeight: number;
  document: RoomDocument;
  designCount: number;
  /** CV2-16d0b: PATCH only; the designs of this room the edit rewrote (rails and curtains followed a moved window). */
  designVersions?: { id: string; version: number }[];
  /** LV-8a: the API's list-marker capability (>= 2 means `shapes` is accepted). The API does not send it yet; see `areaListGate`. */
  shapesSupported?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DesignView {
  id: string;
  roomId: string;
  name: string;
  version: number;
  itemCount: number;
  thumbnailUrl: string | null;
  /** Omitted by `GET /designs` list endpoint (Prod-A9); present on create/rename/duplicate and `GET /designs/:id`. */
  scene?: SceneDocument;
  createdAt: string;
  updatedAt: string;
}

/** `id` is optional: send an existing opening's id back unchanged to keep its style/colour
 *  override; omit it for a brand-new opening (the server assigns one). */
export type OpeningInput = Omit<RoomOpening, 'id'> & { id?: string };
/** Task 50-E: the same for a door/window in an interior wall. */
export type StructureOpeningInput = Omit<StructureOpening, 'id'> & { id?: string };

export interface RectRoomInput {
  name: string;
  ceilingHeight: number;
  width: number;
  depth: number;
  openings?: OpeningInput[];
  /** Columns and interior walls (e.g. from an AI draft); the configurator has no editor for them. */
  structures?: RoomStructure[];
}

export interface PolygonRoomInput {
  name: string;
  ceilingHeight: number;
  floorPolygon: Vec2[];
  openings?: OpeningInput[];
  structures?: RoomStructure[];
}

/** `POST /rooms/ai/draft` request (AI-05). Nothing is saved by the call. */
export interface AiRoomDraftInput {
  /** 3-2000 characters, Turkish or English. */
  text: string;
  locale?: 'tr' | 'en';
  /** Unit of bare numbers in `text`; omitted = the model infers it. */
  units?: 'm' | 'cm';
}

/** A server-made assumption or warning: a code the web localises, plus its numbers/words. */
export interface AiDraftNotice {
  code: string;
  params?: Record<string, number | string>;
}

/** `POST /rooms/ai/draft` response: `draft.body` is the body of the matching create endpoint. */
export interface AiRoomDraftResponse {
  operationId: string;
  draft:
    | {
        kind: 'RECT';
        body: { name: string; ceilingHeight: number; width: number; depth: number; openings: OpeningInput[]; structures?: RoomStructure[] };
      }
    | {
        kind: 'POLYGON';
        body: { name: string; ceilingHeight: number; floorPolygon: Vec2[]; openings: OpeningInput[]; structures?: RoomStructure[] };
      };
  document: RoomDocument;
  summary: string;
  assumptions: AiDraftNotice[];
  warnings: AiDraftNotice[];
  notes: string[];
}

const roomsKey = ['rooms'] as const;
const designsKey = ['designs'] as const;

export const useRooms = () =>
  useQuery({ queryKey: roomsKey, queryFn: () => api<RoomView[]>('/rooms') });

export const useRoom = (id: string | undefined) =>
  useQuery({
    queryKey: ['room', id],
    queryFn: () => api<RoomView>(`/rooms/${id}`),
    enabled: Boolean(id),
  });

export const useTemplates = () =>
  useQuery({
    queryKey: [...roomsKey, 'templates'],
    queryFn: () => api<RoomView[]>('/rooms/templates', { anonymous: true }),
    staleTime: 5 * 60_000,
  });

function useRoomMutation<TData, TVariables>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  options: { networkMode?: 'always'; mutationKey?: readonly string[] } = {},
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    ...options,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: roomsKey });
      // A room write bumps its home (list and details share the ['homes'] prefix).
      void queryClient.invalidateQueries({ queryKey: ['homes'] });
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
  });
}

function useDesignMutation<TData, TVariables>(
  mutationFn: (variables: TVariables) => Promise<TData>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: designsKey });
      void queryClient.invalidateQueries({ queryKey: roomsKey });
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
  });
}

export const useCreateRectRoom = () =>
  useRoomMutation((input: RectRoomInput) =>
    api<RoomView>('/rooms/rect', { method: 'POST', body: input }),
  );

export const useCreatePolygonRoom = () =>
  useRoomMutation((input: PolygonRoomInput) =>
    api<RoomView>('/rooms/polygon', { method: 'POST', body: input }),
  );

/** Text to room draft. No cache invalidation: it neither creates a room nor debits the plan allowance. */
export const useAiRoomDraft = () =>
  useMutation({
    mutationFn: (input: AiRoomDraftInput) =>
      api<AiRoomDraftResponse>('/rooms/ai/draft', { method: 'POST', body: input }),
  });

export const useCreateFromTemplate = () =>
  useRoomMutation((input: { templateKey: string; name?: string }) =>
    api<RoomView>('/rooms/from-template', { method: 'POST', body: input }),
  );

type WireTransition<T extends { transition?: unknown }> = Omit<T, 'transition'> & {
  transition?: T['transition'] | null;
};

/** LV-8d: the frame on the wire; `profile: null` clears the stored profile (a client that sends `shapes >= 4`). */
type WireFrame = Omit<WireTransition<CeilingFrame>, 'profile'> & { profile?: WireFrameStep[] | null };

/** LV-8d-3: a profile entry on the wire; `thickness: null` makes the entry solid again (a client that sends `shapes >= 5`). */
type WireFrameStep = Omit<FrameStep, 'thickness'> & { thickness?: number | null };

/** LV-8d-3: a ceiling area on the wire; `thickness: null` clears a stored slab thickness (any client), a missing key keeps it below `shapes: 5`. */
type WireCeilingArea = Omit<WireTransition<CeilingArea>, 'thickness'> & { thickness?: number | null };

/** GENEL-15: names every `PATCH /rooms/:id`, so that the editor can tell whether one is on its way (`editor/roomSaves.ts`). */
export const ROOM_SAVE_KEY = ['room-save'] as const;

export const useUpdateRoom = () =>
  useRoomMutation(
    ({
      id,
      input,
    }: {
      id: string;
      input: {
        baseUpdatedAt?: string;
        /** LV-8a stale-client marker (typed locally until the api-client is regenerated): the lists are the full lists. */
        shapes?: number;
        name?: string;
        ceilingHeight?: number;
        floorPolygon?: Vec2[];
        /** CV3-01a: one id per `floorPolygon` edge; only for a room loaded with `walls`. */
        wallIds?: string[];
        /** LV-8k: sets (metres) or clears (`null`) the thickness of the listed walls by id; never together with `floorPolygon`. */
        wallThickness?: { wallId: string; thickness: number | null }[];
        openings?: OpeningInput[];
        // LV-4m: `split: null` turns a raised side back into a plain rectangle; a missing key keeps a stored split.
        raisedAreas?: (Omit<RaisedArea, 'split'> & { split?: RaisedArea['split'] | null })[];
        // LV-5e: `transition: null` clears a stored slope; the key is omitted only by clients that predate slopes.
        ceilingAreas?: WireCeilingArea[];
        ceilingFrame?: WireFrame | null;
        structures?: RoomStructure[];
        structureOpenings?: StructureOpeningInput[];
        /** P3-4 S6: the FULL list of zones (replaces the stored one; `[]` clears); the API re-derives `split` zones. */
        zones?: RoomZone[];
      };
    }) => api<RoomView>(`/rooms/${id}`, { method: 'PATCH', body: input }),
    // GENEL-11: without a connection React Query would hold the request back, with no answer and no message, and send it whenever the
    // network returns, over whatever the room is by then. It fails at once instead, and the caller puts things back and says so.
    { networkMode: 'always', mutationKey: ROOM_SAVE_KEY },
  );

export const useDeleteRoom = () =>
  useRoomMutation((id: string) => api<void>(`/rooms/${id}`, { method: 'DELETE' }));

export const useDesigns = (roomId?: string) =>
  useQuery({
    queryKey: [...designsKey, roomId ?? 'all'],
    queryFn: () =>
      api<DesignView[]>(`/designs${roomId ? `?roomId=${encodeURIComponent(roomId)}` : ''}`),
  });

export const useCreateDesign = () =>
  useDesignMutation((input: { roomId: string; name: string }) =>
    api<DesignView>('/designs', { method: 'POST', body: input }),
  );

export const useDeleteDesign = () =>
  useDesignMutation((id: string) => api<void>(`/designs/${id}`, { method: 'DELETE' }));

export const useRenameDesign = () =>
  useDesignMutation(({ id, name }: { id: string; name: string }) =>
    api<DesignView>(`/designs/${id}`, { method: 'PATCH', body: { name } }),
  );

export const useDuplicateDesign = () =>
  useDesignMutation((id: string) =>
    api<DesignView>(`/designs/${id}/duplicate`, { method: 'POST', body: {} }),
  );

/**
 * LV-8f: gives a room saved before wall ids its ids (idempotent, geometry unchanged). A lost race answers 409 ROOM_CHANGED: the room is then
 * re-read, which already carries the ids the winner minted.
 */
export async function ensureRoomWallIds(id: string): Promise<RoomView> {
  try {
    return await api<RoomView>(`/rooms/${id}/wall-ids`, { method: 'POST', body: {} });
  } catch (e) {
    if (e instanceof ApiError && e.code === 'ROOM_CHANGED') return api<RoomView>(`/rooms/${id}`);
    throw e;
  }
}
