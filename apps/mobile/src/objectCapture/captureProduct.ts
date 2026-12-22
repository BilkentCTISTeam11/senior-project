import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL } from '../config';
import type { PhotoModelEngine } from './photoModel.api';

/**
 * OC-15 P2 §2.4 with §14 B2 (docs/tasks/capture/OC-15-p2-capture-to-model-spec.md): which product a guided capture is for,
 * and how far its photos got. One AsyncStorage entry per API and phone owner holds `captureId → binding`:
 * - written when the native start resolves (and for a resume), with both marks null;
 * - `setUploadedAt` and `setId` at the photo-set 201, `startedAt` at the photo-model start's 201 (ISO dates of the phone);
 * - OC-16b §4: `runId` at the start's 201 (the run that start made); a new upload clears `startedAt` and `runId`;
 * - OC-17 B3: `engine`, the engine the vendor chose on the grid, with the set's mark (absent when no choice was offered).
 * A finished, bound capture without `startedAt` is the screen's "pending upload" row; the row asks the server first
 * (`pendingRowAction` in photoModel.api.ts). Reads never throw; writes reject on a storage failure.
 */
export const CAPTURE_PRODUCT_KEY = 'oc15.captureProduct.v1';

export type CaptureProductBinding = {
  productId: string;
  productName: string;
  /** When the binding was made (phone clock): a run older than this is not this capture's. */
  boundAt: string;
  /** At the photo-set 201 (phone clock), with the set's id from that answer. */
  setUploadedAt: string | null;
  setId: string | null;
  /** At the photo-model start's 201 (phone clock). */
  startedAt: string | null;
  /** OC-16b §4: the run that start made (its id from the 201); null before a start and for bindings made before OC-16b. */
  runId: string | null;
  /**
   * OC-17 B3 (spec §9): the engine chosen on the grid for this set, so a pending row's start (after the app was closed)
   * asks for the same one. Absent when the grid offered no choice; written only with the set's mark.
   */
  engine?: PhotoModelEngine;
  /** OC-36: a library set's material hint (a capture's is in its manifest), so a start after the app was closed sends it. */
  hint?: string;
  /**
   * OC-28 §8: `library` for a library-only photo set (no guided capture behind the id: no stills, manifest or capture to
   * delete). Absent for a capture; written with the binding at the photo-set 201.
   */
  source?: 'library';
};

export const captureProductKey = (ownerKey: string): string => `${CAPTURE_PRODUCT_KEY}:${API_URL.replace(/\/$/, '')}:${ownerKey}`;
/** Where an unreadable value is kept (once) before the store starts empty. */
export const captureProductCorruptKey = (ownerKey: string): string => `${captureProductKey(ownerKey)}.corrupt`;

const isDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
/** `PHOTO_MODEL_ENGINES` of photoModel.api.ts, repeated so this store imports no API code at run time. */
const ENGINES: readonly PhotoModelEngine[] = ['FAST', 'DETAILED'];

/** One stored entry, or null when it is not one. */
function bindingOf(value: unknown): CaptureProductBinding | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (!isText(entry.productId) || typeof entry.productName !== 'string' || !isDate(entry.boundAt)) return null;
  const mark = (field: unknown): string | null | undefined => (field === null || field === undefined ? null : isDate(field) ? field : undefined);
  const setUploadedAt = mark(entry.setUploadedAt);
  const startedAt = mark(entry.startedAt);
  const setId = entry.setId === null || entry.setId === undefined ? null : isText(entry.setId) ? entry.setId : undefined;
  if (setUploadedAt === undefined || startedAt === undefined || setId === undefined) return null;
  // OC-16b: added later, so an absent or malformed run id reads as null and never drops (or flags) the binding.
  const runId = isText(entry.runId) ? entry.runId : null;
  // OC-17 B3: optional as well; anything but a known engine reads as absent.
  const engine = ENGINES.find((known) => known === entry.engine);
  const hint = isText(entry.hint) ? entry.hint : undefined;
  // OC-28 §8: optional too; anything but `library` reads as absent (a capture).
  const source = entry.source === 'library' ? 'library' as const : undefined;
  return { productId: entry.productId, productName: entry.productName, boundAt: entry.boundAt, setUploadedAt, setId, startedAt, runId,
    ...(engine ? { engine } : {}), ...(hint ? { hint } : {}), ...(source ? { source } : {}) };
}

/**
 * The stored map. Throws when storage cannot be read. `corrupt` is the raw value when it (or any entry of it) could not be
 * read: the readable entries are kept, the raw value is moved aside by the next write.
 */
async function readStored(ownerKey: string): Promise<{ all: Record<string, CaptureProductBinding>; corrupt: string | null }> {
  const raw = await AsyncStorage.getItem(captureProductKey(ownerKey));
  if (!raw) return { all: {}, corrupt: null };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return { all: {}, corrupt: raw }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { all: {}, corrupt: raw };
  const all: Record<string, CaptureProductBinding> = {};
  let corrupt = false;
  for (const [captureId, value] of Object.entries(parsed as Record<string, unknown>)) {
    const binding = bindingOf(value);
    if (captureId && binding) all[captureId] = binding; else corrupt = true;
  }
  return { all, corrupt: corrupt ? raw : null };
}

// One key holds the whole map: writes go one after another, so a quick `setUploaded` then `started` loses neither.
let queue: Promise<unknown> = Promise.resolve();
/**
 * Reads, changes and writes the map. A failed read aborts (nothing is written) and the returned promise rejects, as does
 * a failed write; the queue goes on either way. An unreadable value is copied to `<key>.corrupt` (only when that is empty,
 * so the first one is kept) before the map is written without it.
 */
function update(ownerKey: string, change: (all: Record<string, CaptureProductBinding>) => boolean): Promise<void> {
  const next = queue.then(async () => {
    const { all, corrupt } = await readStored(ownerKey);
    if (!change(all)) return;
    if (corrupt !== null) {
      const aside = captureProductCorruptKey(ownerKey);
      if ((await AsyncStorage.getItem(aside)) === null) await AsyncStorage.setItem(aside, corrupt);
    }
    const key = captureProductKey(ownerKey);
    if (Object.keys(all).length === 0) await AsyncStorage.removeItem(key);
    else await AsyncStorage.setItem(key, JSON.stringify(all));
  });
  queue = next.catch(() => { /* surfaced to this write's caller */ });
  return next;
}

/** Every readable binding of this owner. Waits for writes already queued. Never throws: a failed read is empty. */
export async function listCaptureProducts(ownerKey: string): Promise<Record<string, CaptureProductBinding>> {
  await queue;
  try { return (await readStored(ownerKey)).all; } catch { return {}; }
}

export async function getCaptureProduct(ownerKey: string, captureId: string): Promise<CaptureProductBinding | null> {
  return (await listCaptureProducts(ownerKey))[captureId] ?? null;
}

/**
 * Binds a capture to a product (the native start or a resume). Binding the same product again keeps the binding as it is;
 * another product starts a new binding (`boundAt` now, no marks). Rejects when storage fails.
 */
export function setCaptureProduct(ownerKey: string, captureId: string, product: { productId: string; productName: string; source?: 'library' },
  at: Date = new Date()): Promise<void> {
  if (!captureId || !isText(product.productId)) return Promise.resolve();
  return update(ownerKey, (all) => {
    const old = all[captureId];
    all[captureId] = old?.productId === product.productId ? { ...old, productName: product.productName }
      : { productId: product.productId, productName: product.productName, boundAt: at.toISOString(), setUploadedAt: null, setId: null, startedAt: null, runId: null,
        ...(product.source === 'library' ? { source: 'library' as const } : {}) };
    return true;
  });
}

/**
 * The photo-set 201: its set id and the time. A new upload starts the binding over (OC-16b §4.6): `startedAt` and `runId`
 * are cleared, so the capture is pending until this set's start. OC-17 B3: the grid's engine choice for this set replaces
 * the old one (none given: none kept), and so does `hint` (OC-36). An unbound capture is left unbound. Rejects when storage fails.
 */
export function markCaptureSetUploaded(ownerKey: string, captureId: string, setId: string, at: Date = new Date(), engine?: PhotoModelEngine | null,
  hint?: string | null): Promise<void> {
  return update(ownerKey, (all) => {
    const old = all[captureId];
    if (!old || !isText(setId)) return false;
    const { engine: _previous, hint: _previousHint, ...rest } = old;
    all[captureId] = { ...rest, setUploadedAt: at.toISOString(), setId, startedAt: null, runId: null, ...(engine ? { engine } : {}), ...(hint ? { hint } : {}) };
    return true;
  });
}

/** The photo-model start's 201 with the run it made (null when the answer had none). An unbound capture is left unbound. Rejects when storage fails. */
export function markCaptureStarted(ownerKey: string, captureId: string, runId: string | null, at: Date = new Date()): Promise<void> {
  return update(ownerKey, (all) => {
    const old = all[captureId];
    if (!old) return false;
    all[captureId] = { ...old, startedAt: at.toISOString(), runId: isText(runId) ? runId : null };
    return true;
  });
}

export function removeCaptureProduct(ownerKey: string, captureId: string): Promise<void> {
  return update(ownerKey, (all) => {
    if (!(captureId in all)) return false;
    delete all[captureId];
    return true;
  });
}

/** A finished, bound capture whose model was not started yet: the "pending upload" row (§2.4). */
export const isPendingCaptureProduct = (binding: CaptureProductBinding | null | undefined): binding is CaptureProductBinding =>
  !!binding && binding.startedAt === null;

/** OC-36: a bound capture whose photos were uploaded (or whose model was started): the server may have its run. */
export const isUploadedCaptureProduct = (binding: CaptureProductBinding | null | undefined): binding is CaptureProductBinding =>
  !!binding && (binding.setUploadedAt !== null || binding.startedAt !== null);

/** OC-16b §4: a bound capture whose model was started (its run may since have failed: the failed row asks the server). */
export const isStartedCaptureProduct = (binding: CaptureProductBinding | null | undefined): binding is CaptureProductBinding =>
  !!binding && binding.startedAt !== null;
