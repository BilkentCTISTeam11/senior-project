import { type ProposeBody } from './ai.types';

/**
 * AI-06 section 2: the body and key of a request that may have been charged are kept per user and design, so an editor
 * reload, a suspended WebView or a killed app can fetch the finished proposal again for free (server replay).
 * Everything here is a convenience: a blocked or full storage must never break the flow.
 */
export const RESUME_PREFIX = 'keyif.ai.pending.v1.';
/** Receipts never expire server-side, so the entry outlives a short cut-off. */
export const RESUME_TTL_MS = 24 * 60 * 60 * 1000;

export interface ResumeEntry {
  userId: string;
  requestKey: string;
  body: ProposeBody;
  sentAt: number;
  /** Image-backed jobs fetch a receipt; their photos never enter this entry. */
  receiptOnly?: true;
}

/** Explicit request-field allowlist: image payloads and any future transient fields cannot reach storage. */
export function resumeBody(body: ProposeBody): ProposeBody {
  return {
    requestKey: body.requestKey, baseVersion: body.baseVersion, brief: body.brief, mode: body.mode,
    ...(body.priceBand ? { priceBand: body.priceBand } : {}),
    ...(body.allowMoveManual ? { allowMoveManual: body.allowMoveManual } : {}),
    ...(body.pinnedProductIds ? { pinnedProductIds: body.pinnedProductIds } : {}),
    ...(body.locale ? { locale: body.locale } : {}), scene: body.scene,
  };
}

export const resumeStorageKey = (userId: string, designId: string) => `${RESUME_PREFIX}${userId}.${designId}`;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Drops entries older than the TTL (and unreadable ones). */
export function pruneResume(now = Date.now()): void {
  const store = storage();
  if (!store) return;
  try {
    const stale: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(RESUME_PREFIX)) continue;
      try {
        const entry = JSON.parse(store.getItem(key) ?? 'null') as Partial<ResumeEntry> | null;
        if (!entry || typeof entry.sentAt !== 'number' || now - entry.sentAt > RESUME_TTL_MS) stale.push(key);
      } catch {
        stale.push(key);
      }
    }
    for (const key of stale) store.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

export function writeResume(userId: string, designId: string, entry: ResumeEntry): void {
  const store = storage();
  if (!store) return;
  try {
    pruneResume(entry.sentAt);
    store.setItem(resumeStorageKey(userId, designId), JSON.stringify({ userId: entry.userId, requestKey: entry.requestKey, body: resumeBody(entry.body), sentAt: entry.sentAt, ...(entry.receiptOnly ? { receiptOnly: true } : {}) }));
  } catch {
    /* private window or full storage: only the convenience is lost */
  }
}

export function readResume(userId: string, designId: string, now = Date.now()): ResumeEntry | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(resumeStorageKey(userId, designId));
    if (!raw) return null;
    const entry = JSON.parse(raw) as Partial<ResumeEntry>;
    if (
      !entry ||
      entry.userId !== userId ||
      typeof entry.requestKey !== 'string' ||
      typeof entry.sentAt !== 'number' ||
      !entry.body ||
      Object.prototype.hasOwnProperty.call(entry.body, 'images') ||
      Object.prototype.hasOwnProperty.call(entry.body, 'imageConsent') ||
      now - entry.sentAt > RESUME_TTL_MS
    ) {
      store.removeItem(resumeStorageKey(userId, designId));
      return null;
    }
    // Defensive reading also drops photos from entries written by any older or external client.
    return { userId: entry.userId, requestKey: entry.requestKey, body: resumeBody(entry.body), sentAt: entry.sentAt, ...(entry.receiptOnly ? { receiptOnly: true } : {}) };
  } catch {
    return null;
  }
}

export function deleteResume(userId: string | null | undefined, designId: string | null | undefined): void {
  if (!userId || !designId) return;
  try {
    storage()?.removeItem(resumeStorageKey(userId, designId));
  } catch {
    /* ignore */
  }
}

/** Every entry of every design and user: called when the auth store is cleared (logout, revoked session). */
export function purgeAllResume(): void {
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(RESUME_PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    /* ignore */
  }
}

/**
 * App start / sign-in: entries of another user are removed (a shared device, a switched account). Never called without a
 * known principal: after an expired token the principal is null for a moment and the same user's entries must survive
 * until the session is refreshed.
 */
export function purgeForeignResume(currentUserId: string | null | undefined): void {
  if (!currentUserId) return;
  const store = storage();
  if (!store) return;
  try {
    const own = `${RESUME_PREFIX}${currentUserId}.`;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(RESUME_PREFIX) && !key.startsWith(own)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    /* ignore */
  }
}
