import type { QueryClient } from '@tanstack/react-query';
import { ROOM_SAVE_KEY } from '../rooms/rooms.api';
import { useOpeningMove } from './openingMove';

/**
 * GENEL-15: a room save can rewrite the open design on the server (rails follow their window, a removed wall takes its door product). A
 * design save sent before its answer is here meets that new version and looks like another device's, so design saves wait for it.
 */
export const roomSaveRuns = (qc: QueryClient): boolean =>
  useOpeningMove.getState().saving > 0 || qc.isMutating({ mutationKey: ROOM_SAVE_KEY }) > 0;

/** A connection that hangs must not hold a design save without a word. */
const WAIT_MS = 15_000;

/** Waits for them; false when one still has no answer after `WAIT_MS`. */
export async function roomSavesEnd(qc: QueryClient): Promise<boolean> {
  for (let waited = 0; roomSaveRuns(qc); waited += 100) {
    if (waited >= WAIT_MS) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}
