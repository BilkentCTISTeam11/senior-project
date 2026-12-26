import { type QueryClient, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, isApiError } from '../../api/client';
import { usePrincipal } from '../../auth/auth.store';

/** PRO-V1-24: the tiles of a project's moodboard (shapes follow `MoodboardItemResponse` in packages/api-client). */
export interface Tile {
  id: string;
  kind: 'PRODUCT' | 'EXTERNAL' | 'PHOTO' | 'COLOR' | 'NOTE';
  clientVisible: boolean;
  /** The caption of a picture, the name of a colour, the text of a note. */
  text: string | null;
  /** Null once the product is gone from the catalogue; its name stays. */
  productId: string | null;
  productName: string | null;
  /** Null with a name: the variant is gone. Null without one: the standard version. */
  variantId: string | null;
  variantName: string | null;
  externalProduct: { id: string; name: string; photoUrl: string | null } | null;
  colorHex: string | null;
  photo: { url: string; width: number; height: number } | null;
}
export interface Board {
  items: Tile[];
}
export interface TileChange {
  text?: string | null;
  clientVisible?: boolean;
  colorHex?: string;
  variantId?: string | null;
}
export type NewTile =
  | { kind: 'PRODUCT'; productId: string; variantId: string | null }
  | { kind: 'EXTERNAL'; externalProductId: string }
  | { kind: 'COLOR'; colorHex: string; text: string | null }
  | { kind: 'NOTE'; text: string };

/** The limits of the API (apps/api/src/projects/moodboard.rules.ts, moodboard.dto.ts). */
export const MAX_TILES = 60;
export const MAX_PHOTOS = 30;
export const TEXT_MAX = { PHOTO: 120, COLOR: 60, NOTE: 500 } as const;

const base = (projectId: string) => `/projects/${projectId}/moodboard`;
const boardKey = (projectId: string) => ['projects', projectId, 'moodboard'] as const;

export const useMoodboard = (projectId: string) =>
  useQuery({
    queryKey: boardKey(projectId),
    queryFn: () => api<Board>(base(projectId)),
    staleTime: 0,
    refetchOnWindowFocus: 'always', // another tab or device may have changed it
  });

/** The server may have done it all the same: there was no answer, or not one of the API. */
export const answerLost = (error: unknown) => !isApiError(error) || error.statusCode === 0 || error.statusCode >= 500;
/** Broken off by a stop, or because the person who asked for it is no longer signed in. */
export const brokenOff = (error: unknown) => (error as Error | undefined)?.name === 'AbortError';
export const isGone = (error: unknown) => isApiError(error) && error.statusCode === 404;

/** The writes of one board run one after the other, so an answer never brings back an older board. */
const scopeOf = (projectId: string) => ({ id: `moodboard:${projectId}` });

/** Puts an answer into the cache; a read that began before it would put the older board back. */
async function setBoard(qc: QueryClient, projectId: string, change: (items: Tile[]) => Tile[]) {
  const key = boardKey(projectId);
  await qc.cancelQueries({ queryKey: key });
  qc.setQueryData<Board>(key, (board) => board && { ...board, items: change(board.items) });
}

function useWrite<V, R>(projectId: string, write: (v: V) => Promise<R>, change: (items: Tile[], answer: R, v: V) => Tile[], mutationKey?: string[]) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey,
    scope: scopeOf(projectId),
    mutationFn: write,
    onSuccess: (answer, v) => setBoard(qc, projectId, (items) => change(items, answer, v)),
    onSettled: () => void qc.invalidateQueries({ queryKey: boardKey(projectId) }),
  });
}

const append = (items: Tile[], added: Tile) => [...items.filter((i) => i.id !== added.id), added];

/** Broken off when the person who added it signs out or somebody else signs in; so is a picture. */
export function useAddTile(projectId: string) {
  const principal = usePrincipal();
  return useWrite(
    projectId,
    (tile: NewTile) => api<Tile>(`${base(projectId)}/items`, { method: 'POST', body: tile, principalScope: principal ?? undefined }),
    append,
  );
}

const photoKey = (projectId: string) => ['moodboard-photo', projectId];
/** A picture is on its way to the server, which can take a while; the other writes of the board wait for it. */
export const usePhotoOnItsWay = (projectId: string) =>
  useIsMutating({ mutationKey: photoKey(projectId), predicate: (m) => !m.state.isPaused }) > 0;

/** `signal` stops it; the server may have the picture all the same. */
export function useUploadPhoto(projectId: string) {
  const principal = usePrincipal();
  return useWrite(
    projectId,
    ({ file, signal }: { file: File; signal: AbortSignal }) => {
      const form = new FormData();
      form.append('photo', file, file.name);
      return api<Tile>(`${base(projectId)}/photos`, { method: 'POST', body: form, signal, principalScope: principal ?? undefined });
    },
    append,
    photoKey(projectId),
  );
}

/** The board as it is now, for work that runs over many renders. `read`: asks the server for it; false when that failed. */
export function useBoardNow(projectId: string) {
  const qc = useQueryClient();
  const queryKey = boardKey(projectId);
  return {
    now: () => qc.getQueryData<Board>(queryKey)?.items ?? [],
    read: () => qc.fetchQuery({ queryKey, queryFn: () => api<Board>(base(projectId)), staleTime: 0 }).then(() => true, () => false),
  };
}

export const useUpdateTile = (projectId: string) =>
  useWrite(
    projectId,
    ({ id, change }: { id: string; change: TileChange }) => api<Tile>(`${base(projectId)}/items/${id}`, { method: 'PATCH', body: change }),
    (items, edited) => items.map((i) => (i.id === edited.id ? edited : i)),
  );

/** A tile that is gone already counts as deleted. */
export const useDeleteTile = (projectId: string) =>
  useWrite(
    projectId,
    (id: string) =>
      api<void>(`${base(projectId)}/items/${id}`, { method: 'DELETE' }).catch((error: unknown) => {
        if (!isGone(error)) throw error;
      }),
    (items, _answer, id) => items.filter((i) => i.id !== id),
  );

/** The tiles in the order of `ids`; one that `ids` does not name (added meanwhile) stays behind them. */
export function inOrder(items: readonly Tile[], ids: readonly string[] | null): Tile[] {
  if (!ids) return [...items];
  const place = new Map(ids.map((id, at) => [id, at]));
  return [...items].sort((a, b) => (place.get(a.id) ?? ids.length) - (place.get(b.id) ?? ids.length));
}

/** So long after the last press the order is sent: presses that follow each other are one write, and calm ones stay below 60 a minute. */
const ORDER_PAUSE_MS = 1000;

/**
 * The order on the screen moves at once. Each move starts from it, one order is sent at a time, and moves made meanwhile go together in the
 * next one: no step is lost and no older order follows a newer one. A refused order is dropped and the board is read again.
 * `flush` sends a waiting order without the pause; it is needed before any other write of the board.
 */
export function useTileOrder(projectId: string, onFailed: (error: unknown) => void) {
  const qc = useQueryClient();
  const board = useMoodboard(projectId);
  const [wanted, setWanted] = useState<string[] | null>(null);
  const latest = useRef<string[] | null>(null);
  /** There is a newer order than the one that is being sent. */
  const waiting = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const want = (ids: string[] | null) => {
    latest.current = ids;
    setWanted(ids);
  };
  const onScreen = () => inOrder(qc.getQueryData<Board>(boardKey(projectId))?.items ?? [], latest.current).map((i) => i.id);
  const send = useMutation({
    scope: scopeOf(projectId),
    mutationFn: async () => {
      waiting.current = false;
      const ids = onScreen();
      if (!latest.current || ids.length === 0) return want(null); // sent or refused meanwhile, or there is no board to put in order
      const answer = await api<Board>(`${base(projectId)}/order`, { method: 'PUT', body: { ids }, keepalive: true });
      await setBoard(qc, projectId, () => answer.items);
      if (!waiting.current) want(null);
    },
    onError: (error) => {
      want(null);
      void qc.invalidateQueries({ queryKey: boardKey(projectId) });
      onFailed(error);
    },
  });
  const flush = () => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    send.mutate();
  };
  const newest = useRef(flush);
  useEffect(() => {
    newest.current = flush;
  });
  useEffect(() => {
    const leave = () => newest.current();
    const hide = () => {
      if (document.visibilityState === 'hidden') leave();
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hide);
      leave();
    };
  }, []);
  /** Moves a tile to the place `to` makes of its present one (counted from 0) and answers where it stands then; null when it did not move. */
  const move = (id: string, to: (from: number) => number): number | null => {
    const ids = onScreen();
    const from = ids.indexOf(id);
    const place = Math.min(Math.max(to(from), 0), ids.length - 1);
    if (from < 0 || place === from) return null;
    ids.splice(from, 1);
    ids.splice(place, 0, id);
    want(ids);
    waiting.current = true;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, ORDER_PAUSE_MS);
    return place;
  };
  return { board, tiles: board.data && inOrder(board.data.items, wanted), move, flush };
}
