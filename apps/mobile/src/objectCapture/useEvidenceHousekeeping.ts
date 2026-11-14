import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useSession } from '../auth/session';
import { flushEvidence } from './evidenceUpload';

/**
 * OC-06 retention, from the app's root: whoever signs in, and every time the app returns to the foreground, the outbox
 * runs once. It deletes frames of another user and frames nobody is on record for, gives up frames that waited seven
 * days, lets the native listing prune captures older than 14 days, and sends what still waits. None of this depends on
 * a vendor opening the scan or the status screen.
 */
export function useEvidenceHousekeeping(): void {
  const userId = useSession((state) => state.status === 'authenticated' ? state.principal?.id : undefined);
  useEffect(() => {
    if (!userId) return;
    void flushEvidence();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void flushEvidence(); });
    return () => subscription.remove();
  }, [userId]);
}
