import { create } from 'zustand';
import { useSession } from '../auth/session';
import { normalizeCapture } from './normalizeCapture';
import { scanHints, type ScanHint } from './scanHints';
import type { CaptureMeta, CaptureResult, CaptureRoomInput, CaptureWarning } from './types';

interface CaptureState {
  rawScanId: string | null;
  input: CaptureRoomInput | null;
  // meta.objects[].sourceId keeps raw RoomPlan ids in memory only, until discard or save.
  meta: CaptureMeta | null;
  warnings: CaptureWarning[];
  hints: ScanHint[];
  consent: boolean;
  name: string;
  roomId: string | null;
  saving: boolean;
}
const empty: CaptureState = {
  rawScanId: null,
  input: null,
  meta: null,
  warnings: [],
  hints: [],
  consent: false,
  name: '',
  roomId: null,
  saving: false,
};
/** Memory-only review geometry and a reference to the account's native scan file. */
export const useCaptureStore = create<CaptureState>(() => ({ ...empty }));
export function discardCapture() {
  useCaptureStore.setState({ ...empty });
}
export function reviewCapture(
  raw: CaptureResult,
  consent: boolean,
  name: string,
  rawScanId: string | null = null,
) {
  const normalized = normalizeCapture(raw);
  useCaptureStore.setState({
    ...empty,
    ...normalized,
    hints: scanHints(raw, normalized),
    rawScanId,
    consent,
    name,
  });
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
