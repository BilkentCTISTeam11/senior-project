import { create } from 'zustand';
import type { HomeSessionView } from './homeUploader';
import type { ResumeIntent } from './resumeIntents';

/**
 * The in-memory view of the home capture sessions (P3-2 §5.5) and the predicates the screens ask of it. Kept apart from `homeUploader.ts` so that a screen
 * that only reads them (the pending-block card of P3-5b) does not load the upload queue and everything it imports; `homeUploader.ts` re-exports them.
 */
interface HomeCaptureState {
  sessions: Record<string, HomeSessionView>;
  /** Consent accepted on the capture screen for a scan being started (sessionId → text version and time). */
  consent: Record<string, { version: number; at: string }>;
  /** P3-5a: sessions started on an existing home (sessionId → intent); moved into the ledger by the first pass, like `consent`. */
  resume: Record<string, ResumeIntent>;
  /**
   * Review 2 minor 5: the lower-case ids of the session folders on THIS phone, published by `resumeHomeUploads` right after it listed them; `null` until
   * that listing finished (a cold start). `sessions` fills one pass at a time after it, so without this a pending block looks "not being scanned" while
   * its session is merely not read yet. Entries leave when the folder goes (the pass finds it gone, or "Bitti" deleted it).
   */
  localSessions: string[] | null;
}
export const useHomeCaptureStore = create<HomeCaptureState>(() => ({ sessions: {}, consent: {}, resume: {}, localSessions: null }));

export function sessionEnded(view: Pick<HomeSessionView, 'session' | 'entry'>): boolean {
  return !!view.session?.end || !view.entry.active;
}
/** R4: the review's edit actions unlock once the session ended and its final layout is acknowledged. */
export function finalLayoutAcknowledged(view: Pick<HomeSessionView, 'session' | 'entry' | 'layout' | 'ledger'>): boolean {
  if (!sessionEnded(view) || !view.ledger.homeId) return false;
  const revision = view.layout?.revision ?? 0;
  // A PUT that failed for good at the final revision is settled too: the review shows the error and a retry.
  return !view.ledger.layout.dirty
    && (view.ledger.layout.sentRevision === revision || view.ledger.layout.errorRevision === revision);
}

/**
 * Review 2 P2 / minor 4: has the session's final layout really REACHED the server? Used where "the scan is finished and its pose is on the server" matters:
 * the "Bitti" folder delete and the home screen's "scan still running" gate. A session that is not a resumed one without a group is exactly
 * `finalLayoutAcknowledged` (a PUT that failed for good settles the revision; the rooms were placed when they were posted). For a resumed session
 * without a group the PUT carries the only copy of the session poses (the server forms the block from them and the folder is the only other copy), so an
 * error does NOT count (the review shows it with a retry), and neither does a body that went out without block fields (`layout.degraded`: the API did not
 * list `capture-blocks@1`; it is re-sent once the API does).
 */
export function finalLayoutDelivered(view: Pick<HomeSessionView, 'session' | 'entry' | 'layout' | 'ledger'>): boolean {
  const resume = view.ledger.resume;
  if (!resume || resume.group) return finalLayoutAcknowledged(view);
  if (!sessionEnded(view) || !view.ledger.homeId) return false;
  const layout = view.ledger.layout;
  return !layout.dirty && layout.sentRevision === (view.layout?.revision ?? 0) && !layout.degraded;
}

/**
 * Review 2 minor 5: is the scan behind the pending block `key` (a session id, lower case) of home `homeId` still on its way, so placing the block now would
 * freeze it before its last rooms joined? Closed (true) when
 *  - this phone has the session's state and its final layout has not been delivered (`finalLayoutDelivered`: not ended, an unsent, failed or degraded
 *    layout), or a room of it is still held (pending, i.e. waiting for quota, consent or a retry; or failed and not dismissed, i.e. a conflict or an error
 *    the user can still retry, which would join the block later);
 *  - it has no state yet but the folder is listed on this phone, or the listing has not happened yet (`listingExpected`: this build can list at all).
 * Open for a session of another home, and for a block with no folder here (another device, the files gone after "Bitti").
 */
export function blockScanPending(
  key: string,
  homeId: string | undefined,
  state: Pick<HomeCaptureState, 'sessions' | 'localSessions'>,
  listingExpected: boolean,
): boolean {
  const view = Object.values(state.sessions).find((candidate) => candidate.sessionId.toLowerCase() === key);
  if (view) {
    if (view.ledger.homeId !== homeId) return false;
    const held = Object.values(view.ledger.rooms).some((room) => room.state === 'pending' || (room.state === 'failed' && !room.dismissed));
    return held || !finalLayoutDelivered(view);
  }
  if (state.localSessions === null) return listingExpected;
  return state.localSessions.includes(key);
}
