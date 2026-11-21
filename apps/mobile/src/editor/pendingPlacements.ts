import { isValidDesignId } from './bridge';

/**
 * M9-1f part 2: the Save → editor hand-off of the products picked on the capture review. Kept in memory per design id (never in a URL,
 * which a WebView remount would replay): the editor screen posts it once after the page's `ready` and drops it on the page's ack. The
 * page keeps its own record of handled ids, so a re-send after a reload places nothing twice.
 */
export const PENDING_PRODUCTS_MAX = 8;
/**
 * How long the editor screen waits for the page's `placePendingAck` after posting the hand-off. Without one (an older web build rejects
 * `placePending`), the screen falls back to the old single `?place=` path with the first product, so that product is never lost.
 */
export const HANDOFF_ACK_TIMEOUT_MS = 20_000;
export type PendingSource = 'capture' | 'home' | 'b1';
/** One chip of the hand-off: a product and, for an item resting on a scanned carrier (M9-1f B1), its key `s-<cluster id>`. */
export interface PendingItem { productId: string; key?: string }
export interface PendingPlacements { handoffId: string; productIds: string[]; /** M9-1f B1: per-item chips; `productIds` stays for a web build that does not know `items`. */ items?: PendingItem[]; source: PendingSource }
/** The key of an item hand-off chip: `s-` and the lane item's cluster UUID (38 characters); the web's tray, protocol and decisions use the same shape. */
export const PENDING_KEY = /^s-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const entries = new Map<string, PendingPlacements>();

/**
 * The hand-off list: the incoming `place` product first, then the class picks in row order, deduplicated (ids compare case-insensitively),
 * invalid ids dropped, capped at 8.
 */
export function pendingProductIds(place: unknown, picks: readonly { productId: string }[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [place, ...picks.map((pick) => pick.productId)]) {
    if (!isValidDesignId(candidate)) continue;
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= PENDING_PRODUCTS_MAX) break;
  }
  return out;
}

/**
 * The hand-off with items (M9-1f B1): the incoming `place` product first (unkeyed), then the class items in order. A keyed item is unique by
 * its key, an unkeyed one by its product (ids compare case-insensitively); invalid ids and malformed keys (the item then stays unkeyed) are
 * dropped; at most 8 items. `productIds` is the same list's products without repeats, so every item's product is in it.
 */
export function pendingHandoff(place: unknown, items: readonly { productId: string; key?: string }[]): { productIds: string[]; items: PendingItem[] } {
  const seen = new Set<string>();
  const out: PendingItem[] = [];
  for (const candidate of [{ productId: place }, ...items] as { productId: unknown; key?: string }[]) {
    if (!isValidDesignId(candidate.productId)) continue;
    const productId = candidate.productId.toLowerCase();
    const key = candidate.key !== undefined && PENDING_KEY.test(candidate.key) ? candidate.key.toLowerCase() : undefined;
    const identity = key ?? `p:${productId}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    out.push({ productId, ...(key ? { key } : {}) });
    if (out.length >= PENDING_PRODUCTS_MAX) break;
  }
  return { productIds: [...new Set(out.map((item) => item.productId))], items: out };
}

function newHandoffId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Remembers the list for `designId` (replacing an older one). Returns the entry, or null for an invalid design or an empty list. */
export function setPendingPlacements(designId: string, productIds: readonly string[], source: PendingSource = 'capture', items?: readonly PendingItem[]): PendingPlacements | null {
  if (!isValidDesignId(designId) || productIds.length === 0) return null;
  const entry: PendingPlacements = { handoffId: newHandoffId(), productIds: productIds.slice(0, PENDING_PRODUCTS_MAX), ...(items?.length ? { items: items.slice(0, PENDING_PRODUCTS_MAX) } : {}), source };
  entries.set(designId.toLowerCase(), entry);
  return entry;
}

export function pendingPlacementsFor(designId: string): PendingPlacements | null {
  return entries.get(designId.toLowerCase()) ?? null;
}

/** The page's `placePendingAck`: deletes the entry only when the id is the pending one (a stale ack never drops a newer hand-off). */
export function ackPendingPlacements(designId: string, handoffId: string): boolean {
  const key = designId.toLowerCase();
  if (entries.get(key)?.handoffId !== handoffId) return false;
  entries.delete(key);
  return true;
}

/** Tests only. */
export function resetPendingPlacementsForTests(): void {
  entries.clear();
}
