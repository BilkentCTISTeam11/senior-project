import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useSession } from '../auth/session';
import { flushEvidence } from './evidenceUpload';
import { pruneLeaveAdvice } from './leaveAdvice';
import { forgetLeaveChecks } from './leaveCheck.api';

/**
 * OC-06 retention, from the app's root: whoever signs in, and every time the app returns to the foreground, the outbox
 * runs once. It deletes frames of another user and frames nobody is on record for, gives up frames that waited seven
 * days, lets the native listing prune captures older than 14 days, and sends what still waits. None of this depends on
 * a vendor opening the scan or the status screen.
 *
 * The kept leave-check answers (`leaveAdvice.ts`) follow the same runs: another user's and those older than seven days go
 * at each run, and all of them go when the signed-in user signs out (or the session ends).
 */
export function useEvidenceHousekeeping(): void {
  const userId = useSession((state) => state.status === 'authenticated' ? state.principal?.id : undefined);
  const signedOut = useSession((state) => state.status === 'guest');
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A guest after a signed-in user: sign-out, or a session the server ended. (A launch that starts as a guest, for
    // example offline, is not a sign-out.)
    if (!userId && signedOut && previous.current) { forgetLeaveChecks(); void pruneLeaveAdvice({}); }
    if (userId) previous.current = userId;
    else if (signedOut) previous.current = undefined;
  }, [userId, signedOut]);
  useEffect(() => {
    if (!userId) return;
    const run = () => { void flushEvidence(); void pruneLeaveAdvice({ keepUserId: userId }); };
    run();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') run(); });
    return () => subscription.remove();
  }, [userId]);
}
