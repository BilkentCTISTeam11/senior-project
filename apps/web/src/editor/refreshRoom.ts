import type { QueryClient } from '@tanstack/react-query';
import type { RoomDocument } from '@keyif/scene-schema';
import { api } from '../api/client';
import type { RoomView } from '../rooms/rooms.api';
import { useEditorStore } from './editor.store';
import { replaceRoom, type DraftOutcome, type ReplaceRoomOptions } from './replaceRoom';
import { sameContent } from './savedContent';

/** False when the user opened another room while a request about `roomId` ran: its answer, and its messages, are not for that room. */
export const roomIsOpen = (roomId: string): boolean => useEditorStore.getState().roomId === roomId;

/** The version a room save of this editor gave the design, while it could not be taken: its answer came before the one of the design save it followed. */
let rewritten: { designId: string; version: number } | null = null;

/**
 * CV2-16d0b: a room save also rewrote the room's designs on the server (rails and curtains followed a window, a removed wall took its door),
 * and `setRoom` did the same here. When the open design is one of them the editor takes the new version only, so its next save does not
 * conflict; unsaved edits stay and are saved on top. `adoptDesignVersion` refuses any version but the next one: then another device
 * saved in between and the save must conflict.
 */
export function adoptRewrite(designId: string, version: number): void {
  const store = useEditorStore.getState();
  if (store.designId !== designId) return;
  rewritten = version === store.version + 1 ? null : { designId, version };
  store.adoptDesignVersion(version);
}
export function adoptReturnedVersion(view: Pick<RoomView, 'designVersions'>): void {
  const returned = view.designVersions?.find((d) => d.id === useEditorStore.getState().designId);
  if (returned) adoptRewrite(returned.id, returned.version);
}
/** GENEL-15: true when the server's `version` is such a rewrite of what the editor holds: it is taken now. */
export function takeOwnRewrite(designId: string, version: number | null): boolean {
  const store = useEditorStore.getState();
  if (!rewritten || rewritten.designId !== designId || rewritten.version !== version || store.designId !== designId || store.version !== version - 1) return false;
  rewritten = null;
  store.adoptDesignVersion(version);
  return true;
}

/** True when the editor shows this room; an unconfirmed door/window, which no server knows, does not count. */
export function showsRoom(document: RoomDocument): boolean {
  const { room, draftOpeningId } = useEditorStore.getState();
  const plain = (r: RoomDocument) => ({
    ...r,
    openings: r.openings.filter((o) => o.id !== draftOpeningId),
    structureOpenings: (r.structureOpenings ?? []).filter((o) => o.id !== draftOpeningId),
  });
  return room !== null && sameContent(plain(room), plain(document));
}

/**
 * GENEL-11: the one way a server answer about a room is taken. The query cache always gets it; the editor only while that room is still
 * the open one. `elsewhere`: it is not, and nothing in the editor changed; the caller stops there (no undo step, selection or message).
 * GENEL-15: the design version that came with the answer of a room save is taken here, so that no caller can forget it.
 */
export function takeRoom(qc: QueryClient, roomId: string, view: RoomView, options?: ReplaceRoomOptions): DraftOutcome | 'elsewhere' {
  qc.setQueryData(['room', roomId], view);
  if (!roomIsOpen(roomId)) return 'elsewhere';
  const outcome = replaceRoom(view.document, options);
  adoptReturnedVersion(view);
  return outcome;
}

/** Loads the saved room again (after a 409). An unconfirmed door/window is kept or cancelled by `replaceRoom`, which says which. */
export async function refreshRoom(qc: QueryClient, roomId: string): Promise<DraftOutcome | 'elsewhere'> {
  return takeRoom(qc, roomId, await api<RoomView>(`/rooms/${roomId}`));
}
