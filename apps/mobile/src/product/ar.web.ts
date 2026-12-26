import type { ARAvailability, ARProduct } from './arCommon';
export { arErrorKey, sceneViewerUrl, type ARAvailability, type ARProduct } from './arCommon';

/** The web client has no AR viewer: the button and its note stay out of the page. */
export async function arAvailability(_product: ARProduct): Promise<ARAvailability> { return 'NO_MODEL'; }
export async function cancelARQuickLook(): Promise<void> { /* Web never has a pending native preview. */ }
export async function viewInAR(_product: ARProduct): Promise<void> {
  throw Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
}
