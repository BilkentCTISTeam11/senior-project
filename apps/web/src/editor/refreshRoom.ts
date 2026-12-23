import type { QueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { RoomView } from '../rooms/rooms.api';
import { replaceRoom, type DraftOutcome } from './replaceRoom';

/** Loads the saved room again (after a 409). An unconfirmed door/window is kept or cancelled by `replaceRoom`, which says which. */
export async function refreshRoom(qc: QueryClient, roomId: string): Promise<DraftOutcome> {
  const result = await api<RoomView>(`/rooms/${roomId}`);
  qc.setQueryData(['room', roomId], result);
  return replaceRoom(result.document);
}
