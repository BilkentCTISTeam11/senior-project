/** The browser half of the perf page (R3-9): finding the view's camera and getting a line onto the clipboard. Dev tooling, not product code. */
import { _roots } from '@react-three/fiber';
import type { OrbitHandle } from './buildingPerf';

/**
 * The camera, the orbit controls and `invalidate` of the building view's canvas, from react-three-fiber's root registry (`_roots`, keyed by
 * the canvas element; the view's `OrbitControls` has `makeDefault`, so the store holds it as `controls`). `BuildingView3D` exposes no camera
 * and is not edited for this page. Null when there is no canvas yet, no WebGL, or the store does not look as expected: the page then asks
 * the tester to orbit by hand and still measures the window.
 */
export function defaultResolveCamera(): OrbitHandle | null {
  const canvas = document.querySelector('[data-testid="building-3d"] canvas');
  if (!canvas) return null;
  const state = _roots.get(canvas as HTMLCanvasElement)?.store.getState();
  const controls = state?.controls as { target?: OrbitHandle['target']; update?: () => void } | null | undefined;
  if (!state || !controls || !controls.target || typeof controls.update !== 'function') return null;
  const update = controls.update.bind(controls);
  return { camera: state.camera, target: controls.target, update, invalidate: () => state.invalidate() };
}

export type CopyResult = 'copied' | 'selected';

/** Selects the field's text and tries the legacy copy command; false when the browser refused it (the text stays selected for a manual copy). */
function selectAndCopy(field: HTMLTextAreaElement | null): boolean {
  if (!field) return false;
  // iOS Safari ignores select() on a read-only field: lift `readOnly` around the selection and the copy.
  const wasReadOnly = field.readOnly;
  field.readOnly = false;
  try {
    field.focus();
    field.select();
    field.setSelectionRange(0, field.value.length);
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.readOnly = wasReadOnly;
  }
}

/**
 * `navigator.clipboard.writeText` called synchronously (inside the click), with the field's text selected as the fallback. Safari over
 * `http://<Mac IP>` is not a secure context and has no `navigator.clipboard` at all: that branch runs the fallback synchronously, still inside
 * the click, and 'selected' tells the tester to copy by hand.
 */
export function copyText(text: string, field: HTMLTextAreaElement | null): Promise<CopyResult> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (clipboard && typeof clipboard.writeText === 'function') {
    return clipboard.writeText(text).then(() => 'copied' as const, () => (selectAndCopy(field) ? 'copied' : 'selected'));
  }
  return Promise.resolve(selectAndCopy(field) ? 'copied' : 'selected');
}
