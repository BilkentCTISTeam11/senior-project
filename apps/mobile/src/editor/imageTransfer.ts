/**
 * GENEL-09: puts a picture back together that the editor page sends in parts (`image/begin`, `image/chunk`, `image/end`; see protocol.ts). Pure: no
 * React Native import, so the web tests run it against the real page code.
 */
import { IMAGE_CHUNK_BYTES, type HostToWeb, type WebToHost } from './protocol';

export interface ReceivedImage { filename: string; base64: string }
export type ImageMessage = Extract<WebToHost, { type: 'image/begin' | 'image/chunk' | 'image/end' }>;

/** No next part for this long: the page is gone or stuck. */
export const IMAGE_SILENCE_MS = 15_000;
/** The 8 signature bytes of a PNG, as base64 of the start of the file. */
const PNG_START = 'iVBORw0KGgo';

/** The base64 length and padding of `bytes` bytes. */
const base64Shape = (bytes: number) => ({ length: Math.ceil(bytes / 3) * 4, padding: (3 - (bytes % 3)) % 3 });

export function createImageTransfer(options: {
  send: (message: HostToWeb) => void;
  /** Hands the picture to the phone, once the page has said `share`. It reports its own errors: the page has no part in it any more. */
  deliver: (image: ReceivedImage) => Promise<void>;
  /** The page said `share` and believes the picture is here, but it was dropped meanwhile: the user must hear it from the app. */
  lost: () => void;
  /** The last picture is still being shared. */
  busy: () => boolean;
}) {
  let active: { id: string; filename: string; totalBytes: number; parts: string[] } | null = null;
  let delivered: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const answer = (transferId: string, state: 'ready' | 'received' | 'failed' | 'busy') => options.send({ type: 'image/state', transferId, state });
  const drop = () => { active = null; clearTimeout(timer); };
  const fail = (id: string) => { drop(); answer(id, 'failed'); };
  const wait = (id: string) => { clearTimeout(timer); timer = setTimeout(() => fail(id), IMAGE_SILENCE_MS); };

  return {
    /** The page went away or was reloaded: a half-finished picture is forgotten. */
    reset: drop,
    receive(message: ImageMessage) {
      if (message.type === 'image/begin') {
        if (active) fail(active.id); // one at a time: a page that starts again has given up on the last one
        if (options.busy()) return answer(message.transferId, 'busy');
        active = { id: message.transferId, filename: message.filename, totalBytes: message.totalBytes, parts: [] };
        wait(message.transferId);
        return answer(message.transferId, 'ready');
      }
      if (!active || active.id !== message.transferId) {
        if (message.type === 'image/end' && message.action === 'share' && message.transferId !== delivered) options.lost();
        return;
      }
      const { id, filename, totalBytes, parts } = active;
      const complete = parts.length * IMAGE_CHUNK_BYTES >= totalBytes;
      if (message.type === 'image/end') {
        if (message.action === 'cancel') return drop();
        if (!complete) return fail(id);
        drop();
        delivered = id;
        return void options.deliver({ filename, base64: parts.join('') });
      }
      if (complete) return; // the last part once more: the picture is whole
      const expected = base64Shape(Math.min(IMAGE_CHUNK_BYTES, totalBytes - parts.length * IMAGE_CHUNK_BYTES));
      const padding = message.data.length - message.data.replace(/=+$/, '').length;
      if (message.index !== parts.length || message.data.length !== expected.length || padding !== expected.padding) return fail(id);
      if (message.index === 0 && !message.data.startsWith(PNG_START)) return fail(id);
      parts.push(message.data);
      wait(id);
      if (parts.length * IMAGE_CHUNK_BYTES >= totalBytes) answer(id, 'received');
    },
  };
}
