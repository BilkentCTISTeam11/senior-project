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
}
export const useHomeCaptureStore = create<HomeCaptureState>(() => ({ sessions: {}, consent: {}, resume: {} }));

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
