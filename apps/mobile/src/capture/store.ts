import { create } from 'zustand';
import { useSession } from '../auth/session';
import { normalizeCapture } from './normalizeCapture';
import type { CaptureResult, CaptureRoomInput, CaptureWarning } from './types';

interface CaptureState {
  input: CaptureRoomInput | null;
  warnings: CaptureWarning[];
  consent: boolean;
  name: string;
  roomId: string | null;
  saving: boolean;
}
const empty: CaptureState = {
  input: null,
  warnings: [],
  consent: false,
  name: '',
  roomId: null,
  saving: false,
};
/** Deliberately memory-only: raw scan is discarded immediately after normalization. */
export const useCaptureStore = create<CaptureState>(() => ({ ...empty }));
export function discardCapture() {
  useCaptureStore.setState({ ...empty });
}
export function reviewCapture(raw: CaptureResult, consent: boolean, name: string) {
  useCaptureStore.setState({ ...empty, ...normalizeCapture(raw), consent, name });
}
export function setObjectVisible(index: number, visible: boolean) {
  const { input, roomId } = useCaptureStore.getState();
  if (!input || roomId) return;
  useCaptureStore.setState({
    input: {
      ...input,
      capturedObjects: input.capturedObjects.map((o, i) =>
        i === index ? { ...o, visible, userCorrected: true } : o,
      ),
    },
  });
}
// An account switch must not hand another account an unsaved room / granted consent.
useSession.subscribe((state, previous) => {
  if (state.principal?.id !== previous.principal?.id) discardCapture();
});
