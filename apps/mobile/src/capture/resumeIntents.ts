import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * P3-5a: the "add rooms to this home" intent of a home scan, kept on the phone from the moment the scan is started.
 * The session folder (and with it the ledger `upload.json`) only exists once the native scan runs, so without this an
 * app kill or JS reload before the uploader's first pass would post the rooms without `homeId` and create a second home.
 * JS-written (AsyncStorage, one key per owner, no native change); the uploader copies it into the ledger and also uses it to
 * restore `resume` when the ledger is lost. An entry stays until its session is gone (`pruneResumeIntents`) or the user
 * chooses "save as a new home" (`forgetResumeIntent`).
 */
export interface ResumeIntent {
  homeId: string;
  /** Elevation of the level the scan starts on (the home's frame); absent in intents of older builds. */
  baseElevation?: number;
}
interface StoredIntent extends ResumeIntent {
  /** Epoch ms the entry was written, so a pruning pass cannot drop the entry of a scan whose folder is not there yet. */
  at: number;
}

export const resumeIntentsKey = (ownerKey: string) => `keyif.home-capture.resume-intents.${ownerKey}`;
/** An entry of a session the native store does not list is dropped only after this long (a scan folder appears within seconds). */
const PRUNE_GRACE_MS = 24 * 60 * 60 * 1000;

// Serialize the read-modify-write per owner so two writers cannot lose each other's entry.
const jobs = new Map<string, Promise<unknown>>();
function serialized<T>(ownerKey: string, work: () => Promise<T>): Promise<T> {
  const job = (jobs.get(ownerKey) ?? Promise.resolve()).catch(() => {}).then(work);
  jobs.set(ownerKey, job);
  const finish = () => { if (jobs.get(ownerKey) === job) jobs.delete(ownerKey); };
  void job.then(finish, finish);
  return job;
}

async function readAll(ownerKey: string): Promise<Record<string, StoredIntent>> {
  const json = await AsyncStorage.getItem(resumeIntentsKey(ownerKey));
  if (!json) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, StoredIntent> = {};
  for (const [sessionId, value] of Object.entries(parsed)) {
    if (!value || typeof value !== 'object') continue;
    const { homeId, baseElevation, at } = value as Record<string, unknown>;
    if (typeof homeId !== 'string' || !homeId) continue;
    out[sessionId] = {
      homeId,
      ...(typeof baseElevation === 'number' && Number.isFinite(baseElevation) ? { baseElevation } : {}),
      at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
    };
  }
  return out;
}
async function writeAll(ownerKey: string, entries: Record<string, StoredIntent>): Promise<void> {
  if (Object.keys(entries).length === 0) await AsyncStorage.removeItem(resumeIntentsKey(ownerKey));
  else await AsyncStorage.setItem(resumeIntentsKey(ownerKey), JSON.stringify(entries));
}

/** Resolves once the entry is stored; the caller must not start the scan before that. */
export function rememberResumeIntent(ownerKey: string, sessionId: string, intent: ResumeIntent, now = Date.now()): Promise<void> {
  return serialized(ownerKey, async () => {
    const entries = await readAll(ownerKey);
    entries[sessionId.toLowerCase()] = { homeId: intent.homeId, ...(intent.baseElevation !== undefined ? { baseElevation: intent.baseElevation } : {}), at: now };
    await writeAll(ownerKey, entries);
  });
}

export function readResumeIntent(ownerKey: string, sessionId: string): Promise<ResumeIntent | null> {
  return serialized(ownerKey, async () => {
    const stored = (await readAll(ownerKey))[sessionId.toLowerCase()];
    return stored ? { homeId: stored.homeId, ...(stored.baseElevation !== undefined ? { baseElevation: stored.baseElevation } : {}) } : null;
  });
}

export function forgetResumeIntent(ownerKey: string, sessionId: string): Promise<void> {
  return serialized(ownerKey, async () => {
    const entries = await readAll(ownerKey);
    if (!(sessionId.toLowerCase() in entries)) return;
    delete entries[sessionId.toLowerCase()];
    await writeAll(ownerKey, entries);
  });
}

/** Drops the entries of sessions the native store no longer lists (older than the grace period); a fresh one may not have a folder yet. */
export function pruneResumeIntents(ownerKey: string, listedSessionIds: readonly string[], now = Date.now(), graceMs = PRUNE_GRACE_MS): Promise<void> {
  return serialized(ownerKey, async () => {
    const entries = await readAll(ownerKey);
    const listed = new Set(listedSessionIds.map((id) => id.toLowerCase()));
    let changed = false;
    for (const [sessionId, entry] of Object.entries(entries)) {
      if (listed.has(sessionId) || now - entry.at < graceMs) continue;
      delete entries[sessionId];
      changed = true;
    }
    if (changed) await writeAll(ownerKey, entries);
  });
}

/** Consent-withdrawal purge: the pending scans are deleted, so are their intents. */
export function clearResumeIntents(ownerKey: string): Promise<void> {
  return serialized(ownerKey, () => AsyncStorage.removeItem(resumeIntentsKey(ownerKey)));
}
