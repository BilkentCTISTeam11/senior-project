/**
 * M9-1f part 2: the page-side inbox of the host's `placePending` message. The host posts it right after the page's `ready`, which is sent
 * when the embed wrapper mounts, long before the editor has loaded its design. The wrapper therefore only queues the message here; the
 * editor drains the queue (`usePendingPlacements`) once the design is loaded. A message with an id already queued replaces the older one (the host re-sends until acknowledged).
 */
import type { HostToWeb } from './protocol';

export type PlacePendingMessage = Extract<HostToWeb, { type: 'placePending' }>;

let queue: PlacePendingMessage[] = [];
const listeners = new Set<() => void>();

export function receivePlacePending(message: PlacePendingMessage): void {
  queue = [...queue.filter((m) => m.handoffId !== message.handoffId), message];
  for (const listener of [...listeners]) listener();
}

/**
 * Removes and returns the queued messages for `designId`, oldest first. A message for another design stays queued (the editor can move
 * to another design inside the embed; its own hook takes it once that design is loaded) and is never handled or acknowledged here.
 */
export function takePlacePending(designId: string): PlacePendingMessage[] {
  const mine = (m: PlacePendingMessage) => m.designId.toLowerCase() === designId.toLowerCase();
  const taken = queue.filter(mine);
  queue = queue.filter((m) => !mine(m));
  return taken;
}

export function onPlacePendingQueued(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Tests only. */
export function resetPlacePendingForTests(): void {
  queue = [];
  listeners.clear();
}
