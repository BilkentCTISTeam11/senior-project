import type { QueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { RoomView } from '../rooms/rooms.api';
import { useEditorStore } from './editor.store';
import { replaceRoom, type DraftOutcome, type ReplaceRoomOptions } from './replaceRoom';

/** False when the user opened another room while a request about `roomId` ran: its answer, and its messages, are not for that room. */
export const roomIsOpen = (roomId: string): boolean => useEditorStore.getState().roomId === roomId;

/**
 * GENEL-11: the one way a server answer about a room is taken. The query cache always gets it; the editor only while that room is still
 * the open one. `elsewhere`: it is not, and nothing in the editor changed; the caller stops there (no undo step, selection or message).
 */
export function takeRoom(qc: QueryClient, roomId: string, view: RoomView, options?: ReplaceRoomOptions): DraftOutcome | 'elsewhere' {
  qc.setQueryData(['room', roomId], view);
  return roomIsOpen(roomId) ? replaceRoom(view.document, options) : 'elsewhere';
}

/** Loads the saved room again (after a 409). An unconfirmed door/window is kept or cancelled by `replaceRoom`, which says which. */
export async function refreshRoom(qc: QueryClient, roomId: string): Promise<DraftOutcome | 'elsewhere'> {
  return takeRoom(qc, roomId, await api<RoomView>(`/rooms/${roomId}`));
}
