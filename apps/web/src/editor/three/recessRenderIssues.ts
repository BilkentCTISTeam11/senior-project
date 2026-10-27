import { useSyncExternalStore } from 'react';

/**
 * CV2-09b2: hosts whose model could not be cut (an unsupported material) and are shown as their placeholder box instead.
 * A tiny external store, not part of the scene or the editor store: it only feeds a persistent note, so the explanation
 * stays on screen for as long as the placeholder does (the timed notice alone would disappear first).
 */
const refused = new Set<string>();
const listeners = new Set<() => void>();

export function setRecessRenderRefused(itemId: string, on: boolean): void {
  if (on === refused.has(itemId)) return;
  if (on) refused.add(itemId);
  else refused.delete(itemId);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const snapshot = () => refused.size > 0;

/** True while at least one host is shown as a placeholder because its materials cannot be cut. */
export const useRecessRenderRefused = (): boolean => useSyncExternalStore(subscribe, snapshot, snapshot);

/** Non-hook read of the same flag (tests). */
export const recessRenderRefusedNow = (): boolean => snapshot();
