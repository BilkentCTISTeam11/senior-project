import { captureScanBlockersOf, type CaptureScanBlocker } from '@keyif/scene-schema';
import { client } from '../api/client';

/** How long the scan waits for the stored pre-check before it goes on without asking. */
export const PRECHECK_TIMEOUT_MS = 2_000;

export type ScanWarning = { blockers: CaptureScanBlocker[] };

/**
 * OC-09 M1b: the product's stored pre-check, read only to know whether to ask "scan anyway" once (OC-00 plan rule: a
 * scan blocker is a warning and never disables scanning). A warning only when the server says `scanWarning: true`;
 * no pre-check, an error, a timeout or any other shape gives null, and the scan goes on as without a pre-check.
 * Blockers this build does not know are left out (`captureScanBlockersOf`). Never throws.
 */
export async function loadScanWarning(productId: string, timeoutMs = PRECHECK_TIMEOUT_MS): Promise<ScanWarning | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs);
  });
  const read = (async (): Promise<ScanWarning | null> => {
    const { data, error } = await client.GET('/api/v1/vendor/products/{productId}/capture-precheck', {
      params: { path: { productId } }, signal: controller.signal,
    });
    if (error || !data) return null;
    const precheck = (data as { precheck?: unknown }).precheck;
    if (!precheck || typeof precheck !== 'object' || Array.isArray(precheck)) return null;
    const { scanWarning, blockers } = precheck as { scanWarning?: unknown; blockers?: unknown };
    return scanWarning === true ? { blockers: captureScanBlockersOf(blockers) } : null;
  })().catch(() => null);
  try { return await Promise.race([read, timeout]); }
  finally { clearTimeout(timer); }
}
