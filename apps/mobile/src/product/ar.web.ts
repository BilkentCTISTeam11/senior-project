import type { ARProduct } from './arCommon';
export { arErrorKey, sceneViewerUrl, type ARProduct } from './arCommon';

export async function canViewInAR(_product: ARProduct): Promise<boolean> { return false; }
export async function cancelARQuickLook(): Promise<void> { /* Web never has a pending native preview. */ }
export async function viewInAR(_product: ARProduct): Promise<void> {
  throw Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
}
