/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 5): the samples a designer collects for a project before asking for
 * them. It lives in this browser, one record per user and project, and holds product and variant ids and names, never an address. A full
 * or blocked storage falls back to memory for this page session, as `editor/pendingPlacements.ts` does.
 */
import { useSyncExternalStore } from 'react';

const PREFIX = 'keyif.samples.';
const LIST = `${PREFIX}list.v1.`;
const CHOSEN = `${PREFIX}project.v1`;
/** The API takes at most this many samples in one request. */
export const SAMPLE_LIST_MAX = 20;

export interface SampleListItem {
  productId: string;
  /** Null = the standard version. */
  variantId: string | null;
  productName: string;
  variantName: string | null;
}

export const sampleLineKey = (line: { productId: string | null; variantId: string | null }) =>
  `${line.productId ?? ''}:${line.variantId ?? ''}`;

const EMPTY: readonly SampleListItem[] = [];
/** What was last read or written per record, so that an unchanged record is the same array for React. */
const known = new Map<string, { text: string | null; items: readonly SampleListItem[] }>();
/** Records the storage did not take: the copy in `known` counts until a write succeeds. */
const unsaved = new Set<string>();
type Chosen = { userId: string; projectId: string } | null;
let chosen: Chosen = null;
const listeners = new Set<() => void>();

const recordKey = (userId: string, projectId: string) => `${LIST}${userId}.${projectId}`;
const notify = () => listeners.forEach((listener) => listener());
const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const textOrNull = (value: unknown): value is string | null => value === null || text(value);

function parse(raw: string): SampleListItem[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const items: SampleListItem[] = [];
  for (const entry of value as (Partial<SampleListItem> | null)[]) {
    if (!entry || !text(entry.productId) || !text(entry.productName)) continue;
    const { productId, productName, variantId = null, variantName = null } = entry;
    if (!textOrNull(variantId) || !textOrNull(variantName)) continue;
    items.push({ productId, variantId, productName, variantName });
  }
  return items.slice(0, SAMPLE_LIST_MAX);
}

function read(key: string): readonly SampleListItem[] {
  const last = known.get(key);
  if (unsaved.has(key)) return last?.items ?? EMPTY;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return last?.items ?? EMPTY;
  }
  if (last && last.text === raw) return last.items;
  const items = raw === null ? EMPTY : parse(raw);
  known.set(key, { text: raw, items });
  return items;
}

function write(key: string, items: readonly SampleListItem[]): void {
  const raw = items.length === 0 ? null : JSON.stringify(items);
  known.set(key, { text: raw, items: items.length === 0 ? EMPTY : items });
  try {
    if (raw === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, raw);
    unsaved.delete(key);
  } catch {
    unsaved.add(key);
  }
  notify();
}

export const readSampleList = (userId: string, projectId: string): readonly SampleListItem[] =>
  read(recordKey(userId, projectId));

/** Puts samples on a project's list; the moodboard will call it with several (v1-25b). `full`: some did not fit. */
export function addToSampleList(
  userId: string,
  projectId: string,
  items: readonly SampleListItem[],
): { added: number; present: number; full: boolean } {
  const key = recordKey(userId, projectId);
  const next = [...read(key)];
  const lines = new Set(next.map(sampleLineKey));
  let added = 0;
  let present = 0;
  let full = false;
  for (const { productId, variantId, productName, variantName } of items) {
    const line = sampleLineKey({ productId, variantId });
    if (lines.has(line)) present += 1;
    else if (next.length >= SAMPLE_LIST_MAX) full = true;
    else {
      lines.add(line);
      next.push({ productId, variantId, productName, variantName });
      added += 1;
    }
  }
  if (added > 0) write(key, next);
  return { added, present, full };
}

export function removeFromSampleList(
  userId: string,
  projectId: string,
  lines: readonly string[],
): void {
  const key = recordKey(userId, projectId);
  const items = read(key);
  const next = items.filter((item) => !lines.includes(sampleLineKey(item)));
  if (next.length !== items.length) write(key, next);
}

/** With several projects the choice is asked once and kept for the session. */
export function rememberSampleProject(userId: string, projectId: string): void {
  chosen = { userId, projectId };
  try {
    window.sessionStorage.setItem(CHOSEN, JSON.stringify(chosen));
  } catch {
    // The copy above keeps this page session working.
  }
  notify();
}

export function rememberedSampleProject(userId: string): string | null {
  if (!chosen) {
    try {
      const value = JSON.parse(window.sessionStorage.getItem(CHOSEN) ?? 'null') as Chosen;
      if (value && text(value.userId) && text(value.projectId)) chosen = value;
    } catch {
      // Unavailable or damaged: asked again.
    }
  }
  return chosen?.userId === userId ? chosen.projectId : null;
}

/**
 * Drops the lists of one deleted project, or of everybody when the session ends (logout, revoked session, account deletion), so that a
 * shared browser keeps nothing of the previous user. Never throws.
 */
export function clearSampleLists(projectId?: string): void {
  const goes = (key: string) =>
    key.startsWith(LIST) && (projectId === undefined || key.endsWith(`.${projectId}`));
  for (const key of [...known.keys()]) if (goes(key)) known.delete(key);
  for (const key of [...unsaved]) if (goes(key)) unsaved.delete(key);
  try {
    const keys = Array.from({ length: window.localStorage.length }, (_, i) =>
      window.localStorage.key(i),
    );
    for (const key of keys) if (key !== null && goes(key)) window.localStorage.removeItem(key);
  } catch {
    // Blocked storage: nothing was persisted.
  }
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(CHOSEN) ?? 'null') as Chosen;
    if (projectId === undefined || stored?.projectId === projectId)
      window.sessionStorage.removeItem(CHOSEN);
  } catch {
    // As above.
  }
  if (projectId === undefined || chosen?.projectId === projectId) chosen = null;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed a list.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export const useSampleList = (userId: string, projectId: string): readonly SampleListItem[] =>
  useSyncExternalStore(subscribe, () => readSampleList(userId, projectId));

export const useRememberedSampleProject = (userId: string): string | null =>
  useSyncExternalStore(subscribe, () => rememberedSampleProject(userId));

/** Tests only: what a reload does. */
export function resetSampleListForTests(): void {
  known.clear();
  unsaved.clear();
  chosen = null;
}
