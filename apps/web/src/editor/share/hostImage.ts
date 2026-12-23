import { onHostMessage, postToHost } from '../../embed/host';
import { IMAGE_CHUNK_BYTES, MAX_IMAGE_BYTES } from '../../embed/protocol';

/** Why a picture did not reach the app. The user always sees one of these (`imageErrorKey`). */
export class HostImageError extends Error {
  constructor(readonly code: 'APP_OUTDATED' | 'TOO_LARGE' | 'BUSY' | 'FAILED') {
    super(code);
  }
}

/** The text for a failed share or save: the app's own reasons, else the caller's. */
export function imageErrorKey(error: unknown, fallback: string): string {
  if (!(error instanceof HostImageError)) return fallback;
  return { APP_OUTDATED: 'share.appOutdated', TOO_LARGE: 'share.imageTooLarge', BUSY: 'share.imageBusy', FAILED: 'share.imageFailed' }[error.code];
}

/** The app answers `image/begin` and the last part at once; longer than this is no answer. */
export const HOST_ANSWER_MS = 10_000;
/** The page breathes after this many parts, so a big picture does not freeze it. */
const PARTS_PER_TURN = 8;

let transfers = 0;

/**
 * GENEL-09: hands a PNG to the mobile app in numbered parts, each under the bridge's message limit (see `image/begin` in protocol.ts).
 * Resolves when the app has the whole picture and the go-ahead; from then on the app shows its share sheet, and its own message when that
 * fails. When it rejects, the app has been told to forget the picture, so no share sheet follows an error message.
 */
export async function sendImageToHost(blob: Blob, filename: string): Promise<void> {
  // An older app ignores the message and would leave the user without an answer.
  if (!window.__KEYIF_HOST__?.shareImage) throw new HostImageError('APP_OUTDATED');
  if (blob.size > MAX_IMAGE_BYTES) throw new HostImageError('TOO_LARGE');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const transferId = `${Date.now().toString(36)}-${++transfers}`;

  let state: 'ready' | 'received' | 'failed' | 'busy' | null = null;
  let changed = () => {};
  const stop = onHostMessage((message) => {
    if (message.type !== 'image/state' || message.transferId !== transferId) return;
    state = message.state;
    changed();
  });
  const until = (wanted: 'ready' | 'received') =>
    new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new HostImageError('FAILED')), HOST_ANSWER_MS);
      changed = () => {
        if (state !== wanted && state !== 'failed' && state !== 'busy') return;
        window.clearTimeout(timer);
        if (state === wanted) resolve();
        else reject(new HostImageError(state === 'busy' ? 'BUSY' : 'FAILED'));
      };
      changed();
    });

  try {
    postToHost({ type: 'image/begin', transferId, filename, mimeType: 'image/png', totalBytes: bytes.length });
    await until('ready');
    for (let index = 0; index * IMAGE_CHUNK_BYTES < bytes.length; index++) {
      const part = bytes.subarray(index * IMAGE_CHUNK_BYTES, (index + 1) * IMAGE_CHUNK_BYTES);
      postToHost({ type: 'image/chunk', transferId, index, data: btoa(String.fromCharCode(...part)) });
      if (index % PARTS_PER_TURN === PARTS_PER_TURN - 1) await new Promise((resolve) => window.setTimeout(resolve, 0));
      if ((state as string | null) === 'failed') break;
    }
    await until('received');
    postToHost({ type: 'image/end', transferId, action: 'share' });
  } catch (error) {
    postToHost({ type: 'image/end', transferId, action: 'cancel' });
    throw error;
  } finally {
    stop();
  }
}
