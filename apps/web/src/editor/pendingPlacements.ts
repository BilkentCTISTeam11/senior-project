/**
 * M9-1f part 2: the pending-placements tray ("Yerleştirilecekler") and the record of handled hand-offs.
 *
 * Persistence (decision): a per-design record in `localStorage`, NOT the scene document. The tray is a short to-do list of products the
 * user picked elsewhere; it is not design content. Keeping it out of the scene means no schema change, no dirty flag or version bump when
 * a chip appears or goes, no undo entry, and no data an older web/app build would strip on its next save. `localStorage` survives a page
 * reload and a WebView remount (a `sessionStorage` copy would not: a remounted WebView starts a new session). The record also keeps the
 * ids of handled hand-offs, so a replayed `placePending` places nothing twice. It does not follow the user to a second device; moving it
 * into the scene would be an additive optional field, a separate decision for B1/P3.
 */

export type PendingSource = 'capture' | 'home' | 'b1';
/** M9-1f B1: a keyed chip is a lane item that rested on a scanned carrier: `s-` and the lowercase cluster UUID (38 characters), the one strict shape of the protocol (both copies, same text), the phone's `PENDING_KEY` and the decisions (a parity test compares them). */
export const PENDING_KEY = /^s-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The deterministic id of a keyed chip (`pend-` + key: 43 characters, under the sanitizer's 64), so a replayed hand-off or a rebuild never adds it twice. Unkeyed chips keep random ids. */
export const pendingKeyId = (key: string): string => `pend-${key}`;
export interface PendingPlacement { id: string; productId: string; source: PendingSource; key?: string }
/** `params.carrierId` (carrier notes): the captured object the chip's lane item rested on; the tray turns it into the label of `{{carrier}}`. */
export type PendingPlaceResult = { ok: true; state: 'picking' | 'placed' } | { ok: false; reason: string; params?: { carrierId: string } };

/** The tray holds at most this many chips (a hand-off carries at most 8). */
export const PENDING_TRAY_MAX = 16;
const HANDLED_MAX = 20;
/** The keys of keyed chips already placed (by the carrier or the host pick); a rebuild never re-adds them. */
const PLACED_KEYS_MAX = 40;
/** A handled hand-off id is forgotten after this long (pruned when the tray is read). */
export const HANDLED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const KEY = 'keyif.pendingPlacements.v1:';
const SOURCES: readonly string[] = ['capture', 'home', 'b1'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function newPendingId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

interface Handled { id: string; at: number }
interface PlacedKey { key: string; at: number }
interface StoredRecord { entries: PendingPlacement[]; handled: Handled[]; placedKeys: PlacedKey[] }
const emptyRecord = (): StoredRecord => ({ entries: [], handled: [], placedKeys: [] });
/** Used when `localStorage` is unavailable (private window, blocked data): the tray then lasts until the page goes. */
const memory = new Map<string, StoredRecord>();

function sanitize(raw: unknown): StoredRecord {
  const empty = emptyRecord();
  if (typeof raw !== 'object' || raw === null) return empty;
  const value = raw as { entries?: unknown; handled?: unknown; placedKeys?: unknown };
  const seen = new Set<string>();
  const entries: PendingPlacement[] = [];
  for (const entry of Array.isArray(value.entries) ? (value.entries as unknown[]) : []) {
    const e = entry as Partial<PendingPlacement> | null;
    if (!e || typeof e.id !== 'string' || !e.id || e.id.length > 64 || seen.has(e.id) || typeof e.productId !== 'string' || !UUID.test(e.productId)
      || typeof e.source !== 'string' || !SOURCES.includes(e.source)) continue;
    seen.add(e.id);
    const key = typeof e.key === 'string' && PENDING_KEY.test(e.key) ? e.key : undefined;
    entries.push({ id: e.id, productId: e.productId.toLowerCase(), source: e.source as PendingSource, ...(key ? { key } : {}) });
    if (entries.length >= PENDING_TRAY_MAX) break;
  }
  const now = Date.now();
  const handled: Handled[] = [];
  for (const item of Array.isArray(value.handled) ? (value.handled as unknown[]) : []) {
    const h = item as Partial<Handled> | null;
    if (!h || typeof h.id !== 'string' || !h.id || h.id.length > 64 || typeof h.at !== 'number' || !Number.isFinite(h.at)) continue;
    if (now - h.at > HANDLED_TTL_MS) continue; // pruned: a hand-off id older than 30 days is never re-sent
    handled.push({ id: h.id, at: h.at });
  }
  const placedKeys: PlacedKey[] = [];
  for (const item of Array.isArray(value.placedKeys) ? (value.placedKeys as unknown[]) : []) {
    const p = item as Partial<PlacedKey> | null;
    if (!p || typeof p.key !== 'string' || !PENDING_KEY.test(p.key) || typeof p.at !== 'number' || !Number.isFinite(p.at)) continue;
    if (placedKeys.some((existing) => existing.key === p.key)) continue; // no TTL: the guest stays in the design, so its key stays (cap only)
    placedKeys.push({ key: p.key, at: p.at });
  }
  return { entries, handled: handled.slice(-HANDLED_MAX), placedKeys: placedKeys.slice(-PLACED_KEYS_MAX) };
}

function read(designId: string): StoredRecord {
  try {
    const text = window.localStorage.getItem(KEY + designId);
    // Working storage is the truth, also when another tab emptied it (the in-memory copy would resurrect removed chips).
    return text === null ? emptyRecord() : sanitize(JSON.parse(text));
  } catch {
    // Unavailable or corrupt storage: fall back to the in-memory copy of this page session.
    return memory.get(designId) ?? emptyRecord();
  }
}

/** The `storage` event key of a design's record (another tab changed the tray). */
export const pendingStorageKey = (designId: string): string => KEY + designId;

function write(designId: string, record: StoredRecord): void {
  memory.set(designId, record);
  try {
    if (record.entries.length === 0 && record.handled.length === 0 && record.placedKeys.length === 0) window.localStorage.removeItem(KEY + designId);
    else {
      const text = JSON.stringify(record);
      // Unchanged content is not written again, so a tab that just applied another tab's change does not echo it back.
      if (window.localStorage.getItem(KEY + designId) !== text) window.localStorage.setItem(KEY + designId, text);
    }
  } catch {
    // Quota or blocked storage: the in-memory copy keeps this page session working.
  }
}

/** The persisted tray of a design (validated; a corrupt record reads as empty). */
export function readPendingEntries(designId: string): PendingPlacement[] {
  return read(designId).entries;
}

/** Saves the tray, keeping the handled hand-off ids and the placed keys (a keyed chip keeps its key). */
export function writePendingEntries(designId: string, entries: readonly PendingPlacement[]): void {
  const record = read(designId);
  write(designId, {
    entries: entries.slice(0, PENDING_TRAY_MAX).map((e) => ({ id: e.id, productId: e.productId, source: e.source, ...(e.key ? { key: e.key } : {}) })),
    handled: record.handled,
    placedKeys: record.placedKeys,
  });
}

export function handoffHandled(designId: string, handoffId: string): boolean {
  return read(designId).handled.some((h) => h.id === handoffId);
}

export function markHandoffHandled(designId: string, handoffId: string): void {
  const record = read(designId);
  if (record.handled.some((h) => h.id === handoffId)) return;
  write(designId, { entries: record.entries, handled: [...record.handled, { id: handoffId, at: Date.now() }].slice(-HANDLED_MAX), placedKeys: record.placedKeys });
}

/** Whether a keyed chip of this design was already placed (the tray, the hand-off and a rebuild skip such a key). */
export function keyPlaced(designId: string, key: string): boolean {
  return read(designId).placedKeys.some((p) => p.key === key);
}

/** The placed keys of a design as a set, read once (a list that checks many keys reads the record once, not per key). */
export function placedKeySet(designId: string): ReadonlySet<string> {
  return new Set(read(designId).placedKeys.map((p) => p.key));
}

/** Records that a keyed chip was placed; the list is capped at 40 (oldest first out) and has no TTL (the placed guest stays in the design). */
export function markKeyPlaced(designId: string, key: string): void {
  if (!PENDING_KEY.test(key)) return;
  const record = read(designId);
  if (record.placedKeys.some((p) => p.key === key)) return;
  write(designId, { entries: record.entries, handled: record.handled, placedKeys: [...record.placedKeys, { key, at: Date.now() }].slice(-PLACED_KEYS_MAX) });
}

/**
 * Review N5: every design's tray record (and the in-memory copy) goes when the session ends (logout, revoked session, account deletion), so a
 * shared browser keeps no product ids or hand-off ids of the previous user. Never throws.
 */
export function clearAllPendingTrays(): void {
  memory.clear();
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(KEY)) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    // Blocked storage: nothing was persisted.
  }
}

/** Tests only. */
export function resetPendingStorageForTests(): void {
  memory.clear();
}
