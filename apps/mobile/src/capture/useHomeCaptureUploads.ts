import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useSession } from '../auth/session';
import { isCustomer } from '../auth/roles';
import { toast } from '../ui/Toast';
import { addHomeCaptureListener, hasHomeCaptureStore } from './homeCapture';
import { stopHomeUploads } from './homeCaptureControl';

/**
 * P3-2 §6: resumes the signed-in customer's home-scan uploads on app start and on foreground, and follows the native
 * room/layout nudges during a scan. A sign-out or account switch stops the queues; the files stay on the phone.
 */
export function useHomeCaptureUploads() {
  const ownerKey = useSession((state) => state.status === 'authenticated' && state.principal && isCustomer(state.principal.role) ? state.principal.id : undefined);
  useEffect(() => {
    if (!ownerKey || !hasHomeCaptureStore()) return;
    const notify = (message: string) => toast.show(message);
    // Loaded lazily: the uploader pulls in the api client, which the root layout does not need otherwise.
    const uploader = import('./homeUploader');
    void uploader.then(({ resumeHomeUploads }) => resumeHomeUploads(ownerKey, notify));
    const removeListener = addHomeCaptureListener(({ sessionId }) => {
      if (useSession.getState().principal?.id === ownerKey && typeof sessionId === 'string') {
        void uploader.then(({ scheduleHomeUpload }) => scheduleHomeUpload(ownerKey, sessionId));
      }
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void uploader.then(({ resumeHomeUploads }) => resumeHomeUploads(ownerKey, notify));
    });
    return () => {
      removeListener();
      subscription.remove();
      stopHomeUploads();
    };
  }, [ownerKey]);
}
