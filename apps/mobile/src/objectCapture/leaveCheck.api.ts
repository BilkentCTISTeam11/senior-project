import { captureAdviceListOf, type CaptureAdvice } from '@keyif/scene-schema';
import { useEffect, useState } from 'react';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { readLeaveAdvice, rememberLeaveAdvice } from './leaveAdvice';

/**
 * How long the phone waits for a leave check. The server's own worst case is a few seconds of lease retries plus a model
 * call of at most 30 s (OC-08 §3a); past this the phone gives up and shows nothing.
 */
export const LEAVE_CHECK_TIMEOUT_MS = 60_000;

/**
 * One leave check per evidence set in an app session: each call is billed and a scan has 3 (OC-08d). The first set of an
 * asset is round 1; a close-up re-send (06c-3, 06f) replaces the set and is round 2. Nothing asks again after a restart.
 */
const asked = new Map<string, Promise<CaptureAdvice[] | null>>();
/** The newest answer per user and asset in this app session (null: asked, no answer). */
const answers = new Map<string, CaptureAdvice[] | null>();
const listeners = new Map<string, Set<() => void>>();
// Every cache is keyed by the signed-in user AND the asset: a second user in the same app session never sees, and never
// reuses, the first user's check. `forgetLeaveChecks` empties them all on sign-out.
const slot = (userId: string | undefined, assetId: string) => `${userId ?? ''}:${assetId}`;
const currentUser = () => useSession.getState().principal?.id;
const notify = (name: string) => listeners.get(name)?.forEach((listener) => listener());

/** Forgets every check of this app session (sign-out, `useEvidenceHousekeeping`; tests). */
export function forgetLeaveChecks(): void { asked.clear(); answers.clear(); }

/**
 * What this app session knows of the asset's leave check for `userId` (the signed-in user by default): `pending` while one
 * runs, the advice once answered, else null.
 */
export function leaveCheckOutcome(assetId: string, userId = currentUser()): 'pending' | CaptureAdvice[] | null {
  const name = slot(userId, assetId);
  if (answers.has(name)) return answers.get(name) ?? [];
  return [...asked.keys()].some((key) => key.startsWith(`${name}#`)) ? 'pending' : null;
}

/** Null: no answer to show or keep (an error, a timeout, `readable: false`, another shape). */
async function ask(productId: string, assetId: string, timeoutMs: number): Promise<CaptureAdvice[] | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs);
  });
  const read = (async (): Promise<CaptureAdvice[] | null> => {
    const { data, error } = await client.POST('/api/v1/vendor/products/{productId}/capture-leave-check', {
      params: { path: { productId } }, body: { assetId }, signal: controller.signal,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const answer = data as { readable?: unknown; advice?: unknown };
    return answer.readable === true ? captureAdviceListOf(answer.advice) : null;
  })().catch(() => null);
  try { return await Promise.race([read, timeout]); }
  finally { clearTimeout(timer); }
}

/**
 * OC-06 06c-3 / OC-08d: the leave check of a scan whose reference photos the server has just stored (the evidence upload
 * answered 201). It never blocks and never throws: any error (4xx, 5xx, a network error, a timeout), an unreadable answer
 * or any other shape gives [], and so does an empty advice list. Codes this build does not know are left out
 * (`captureAdviceListOf`). Asked once per asset and round in an app session, whatever it answered. A readable answer is
 * kept on the phone for the user who asked (`leaveAdvice.ts`), so that it can be shown again later.
 */
export function requestLeaveCheck(productId: string, assetId: string, timeoutMs = LEAVE_CHECK_TIMEOUT_MS, round: 1 | 2 = 1): Promise<CaptureAdvice[]> {
  const userId = currentUser();
  const owner = slot(userId, assetId);
  const name = `${owner}#${round}`;
  const known = asked.get(name);
  if (known) return known.then((list) => list ?? []);
  // The request is not aborted when the screen goes (OC-06 06c-3): a billed check is never thrown away; its answer is kept.
  const pending = ask(productId, assetId, timeoutMs).then(async (list) => {
    // Signed out meanwhile: `forgetLeaveChecks` emptied the caches, and nothing is kept for anyone.
    if (asked.get(name) !== pending) return list;
    // A failed re-check leaves the earlier answer standing.
    if (list !== null || !answers.has(owner)) answers.set(owner, list);
    if (list !== null && userId && currentUser() === userId) await rememberLeaveAdvice(userId, productId, assetId, list);
    notify(owner);
    return list;
  });
  asked.set(name, pending);
  return pending.then((list) => list ?? []);
}

/**
 * The leave check's advice for the status screen: the answer of this app session, else the one kept on the phone for this
 * user and asset (shown again, never asked again), and asked once `sent` is true (the 201 of the evidence upload).
 */
export function useLeaveCheck(productId: string, assetId: string, sent: boolean): CaptureAdvice[] {
  const userId = useSession((state) => state.principal?.id);
  // The stored answer, or a bump after this session's answer arrived (the value itself is read at render, below).
  const [shown, setShown] = useState<{ owner: string; advice: CaptureAdvice[] }>({ owner: '', advice: [] });
  useEffect(() => {
    let active = true;
    const owner = slot(userId, assetId);
    const update = () => {
      const known = leaveCheckOutcome(assetId, userId);
      if (active && Array.isArray(known)) setShown({ owner, advice: known });
    };
    const set = listeners.get(owner) ?? new Set();
    set.add(update); listeners.set(owner, set);
    if (leaveCheckOutcome(assetId, userId) === null && userId) {
      void readLeaveAdvice(userId, productId, assetId).then((stored) => {
        if (active && stored && leaveCheckOutcome(assetId, userId) === null) setShown({ owner, advice: stored.advice });
      });
    }
    return () => { active = false; set.delete(update); };
  }, [assetId, productId, userId]);
  useEffect(() => {
    if (!sent) return;
    void requestLeaveCheck(productId, assetId);
  }, [assetId, productId, sent, userId]);
  // This session's answer for this user first; what was shown for another user (or for nobody) is never shown to this one.
  const known = leaveCheckOutcome(assetId, userId);
  return Array.isArray(known) ? known : shown.owner === slot(userId, assetId) ? shown.advice : [];
}
