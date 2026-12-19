import AsyncStorage from '@react-native-async-storage/async-storage';
import { captureAdviceListOf, type CaptureAdvice } from '@keyif/scene-schema';

/**
 * OC-06 06c-3, "advice the vendor can still see later": the last leave-check answer of an asset, kept on this phone so that
 * the same card shows when the vendor comes back to that asset's status screen or starts the next shoot of the product.
 * The value holds nothing but the advice codes, their parts and the moment of the answer; the key names the user, the
 * product and the asset, so that only that user ever reads it. Nothing is sent anywhere from here.
 *
 * Cleared on sign-out, for every other user at each housekeeping run, on withdrawal, after `LEAVE_ADVICE_MAX_AGE_MS`, when a
 * newer answer for the same product is kept, and when the asset is approved (its frames are gone then, and so is the point).
 */
export const LEAVE_ADVICE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const PREFIX = 'keyif.object-capture.leave-advice.';
const key = (userId: string, productId: string, assetId: string) => `${PREFIX}${userId}.${productId}.${assetId}`;

export type StoredLeaveAdvice = { assetId: string; advice: CaptureAdvice[]; checkedAt: number };
type Parsed = { userId: string; productId: string; assetId: string };

function parseKey(name: string): Parsed | null {
  if (!name.startsWith(PREFIX)) return null;
  const [userId, productId, assetId, ...rest] = name.slice(PREFIX.length).split('.');
  return userId && productId && assetId && !rest.length ? { userId, productId, assetId } : null;
}

function parseValue(value: string | null): { advice: CaptureAdvice[]; checkedAt: number } | null {
  if (value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const { advice, checkedAt } = parsed as { advice?: unknown; checkedAt?: unknown };
    if (typeof checkedAt !== 'number' || !Number.isFinite(checkedAt)) return null;
    // Stored as `{ code, part }`; read back through the shared parser, so a code this build no longer knows is left out.
    const list = captureAdviceListOf(Array.isArray(advice)
      ? advice.map((entry: unknown) => {
        const { code, part } = (entry && typeof entry === 'object' ? entry : {}) as { code?: unknown; part?: unknown };
        return { code, params: part === undefined ? {} : { part } };
      })
      : []);
    return { advice: list, checkedAt };
  } catch { return null; }
}

const fresh = (checkedAt: number, now: number) => now - checkedAt <= LEAVE_ADVICE_MAX_AGE_MS && checkedAt <= now + 60_000;

async function keys(): Promise<{ name: string; parsed: Parsed }[]> {
  return (await AsyncStorage.getAllKeys()).flatMap((name) => {
    const parsed = parseKey(name);
    return parsed ? [{ name, parsed }] : [];
  });
}

/**
 * Keeps the answer for the asset and drops every older answer of the product (a newer shoot replaces its advice). An empty
 * list keeps nothing: there is nothing to show (OC-00 rule 25). Never throws.
 */
export async function rememberLeaveAdvice(userId: string, productId: string, assetId: string, advice: readonly CaptureAdvice[], now = Date.now()): Promise<void> {
  try {
    const older = (await keys()).filter(({ parsed }) => parsed.userId === userId && parsed.productId === productId && parsed.assetId !== assetId);
    if (older.length) await AsyncStorage.multiRemove(older.map(({ name }) => name));
    if (!advice.length) { await AsyncStorage.removeItem(key(userId, productId, assetId)); return; }
    const value = advice.map((entry) => ({ code: entry.code, ...(entry.params.part ? { part: entry.params.part } : {}) }));
    await AsyncStorage.setItem(key(userId, productId, assetId), JSON.stringify({ advice: value, checkedAt: now }));
  } catch { /* advice is a convenience: a storage failure only means it is not shown later */ }
}

/** The kept answer of one asset for this user, or null. Never throws. */
export async function readLeaveAdvice(userId: string, productId: string, assetId: string, now = Date.now()): Promise<StoredLeaveAdvice | null> {
  try {
    const stored = parseValue(await AsyncStorage.getItem(key(userId, productId, assetId)));
    return stored && fresh(stored.checkedAt, now) && stored.advice.length ? { assetId, ...stored } : null;
  } catch { return null; }
}

/** The newest kept answer of any asset of the product for this user, or null. Never throws. */
export async function readProductLeaveAdvice(userId: string, productId: string, now = Date.now()): Promise<StoredLeaveAdvice | null> {
  try {
    let newest: StoredLeaveAdvice | null = null;
    for (const { parsed } of await keys()) {
      if (parsed.userId !== userId || parsed.productId !== productId) continue;
      const stored = await readLeaveAdvice(userId, productId, parsed.assetId, now);
      if (stored && (!newest || stored.checkedAt > newest.checkedAt)) newest = stored;
    }
    return newest;
  } catch { return null; }
}

/** Removes the kept answer of one asset (any user). Never throws. */
export async function forgetAssetLeaveAdvice(assetId: string): Promise<void> {
  try {
    const found = (await keys()).filter(({ parsed }) => parsed.assetId === assetId);
    if (found.length) await AsyncStorage.multiRemove(found.map(({ name }) => name));
  } catch { /* see rememberLeaveAdvice */ }
}

/**
 * Housekeeping: with `keepUserId`, removes every other user's answers and the ones older than the limit; without it (signed
 * out), removes all. With `onlyUserId` (withdrawal), removes that user's answers only. Rejects only for `onlyUserId`, so that
 * a withdrawal does not report success over answers it could not delete.
 */
export async function pruneLeaveAdvice(options: { keepUserId?: string; onlyUserId?: string }, now = Date.now()): Promise<void> {
  const run = async () => {
    const stale: string[] = [];
    for (const { name, parsed } of await keys()) {
      if (options.onlyUserId !== undefined) { if (parsed.userId === options.onlyUserId) stale.push(name); continue; }
      if (parsed.userId !== options.keepUserId) { stale.push(name); continue; }
      const stored = parseValue(await AsyncStorage.getItem(name));
      if (!stored || !fresh(stored.checkedAt, now)) stale.push(name);
    }
    if (stale.length) await AsyncStorage.multiRemove(stale);
  };
  if (options.onlyUserId !== undefined) return run();
  await run().catch(() => {});
}
