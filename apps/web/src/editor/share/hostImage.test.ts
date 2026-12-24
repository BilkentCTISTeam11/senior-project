// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onHostMessage, resetEmbedForTests } from '../../embed/host';
import { IMAGE_CHUNK_BYTES, MAX_IMAGE_BYTES, MAX_WEB_MESSAGE_CHARS, type HostToWeb, type WebToHost } from '../../embed/protocol';
import { HOST_ANSWER_MS, HostImageError, imageErrorKey, sendImageToHost } from './hostImage';
import { deliverImage } from './image';

/**
 * GENEL-09: both ends of the bridge together. The page code posts to a simulated WebView; behind it stand the app's own parser and
 * receiver (loaded from apps/mobile by relative path, as protocolParity.test.ts does), and the answers come back as JSON.
 */
interface Received { filename: string; base64: string }
interface TransferModule {
  createImageTransfer: (o: { send: (m: HostToWeb) => void; deliver: (i: Received) => Promise<void>; lost: () => void; busy: () => boolean }) => { reset: () => void; receive: (m: WebToHost) => void };
}
const mobile = <T,>(modules: Record<string, unknown>) => Object.values(modules)[0] as T;
const { createImageTransfer } = mobile<TransferModule>(import.meta.glob('../../../../mobile/src/editor/imageTransfer.ts', { eager: true }));
const { parseWebToHost } = mobile<{ parseWebToHost: (raw: unknown) => WebToHost | null }>(import.meta.glob('../../../../mobile/src/editor/protocol.ts', { eager: true }));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0];
function png(size: number) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 8)) & 255;
  bytes.set(PNG);
  return bytes;
}
const blobOf = (bytes: Uint8Array<ArrayBuffer>) => {
  const blob = new Blob([bytes], { type: 'image/png' });
  // jsdom's Blob has no arrayBuffer().
  blob.arrayBuffer = async () => bytes.slice().buffer;
  return blob;
};

let raw: string[];
let delivered: Received[];
let busy = false;
/** `tamper` stands between page and app: null loses a message, an array repeats or reorders. */
function host(tamper: (m: WebToHost, i: number) => (WebToHost | string | null)[] = (m) => [m], flag: { shareImage?: boolean } = { shareImage: true }) {
  const send = (message: HostToWeb) => queueMicrotask(() => window.__keyifHostReceive?.(JSON.parse(JSON.stringify(message))));
  const transfer = createImageTransfer({ send, deliver: async (image) => void delivered.push(image), lost: () => {}, busy: () => busy });
  let count = 0;
  window.__KEYIF_HOST__ = { locale: 'tr', ...flag };
  window.ReactNativeWebView = {
    postMessage: (text) => {
      raw.push(text);
      for (const message of tamper(JSON.parse(text) as WebToHost, count++)) {
        const parsed = message === null ? null : parseWebToHost(typeof message === 'string' ? message : JSON.stringify(message));
        if (parsed?.type === 'image/begin' || parsed?.type === 'image/chunk' || parsed?.type === 'image/end') transfer.receive(parsed);
      }
    },
  };
  return transfer;
}
const codeOf = (work: Promise<void>) => work.then(() => 'OK', (e: unknown) => (e instanceof HostImageError ? e.code : String(e)));

beforeEach(() => { raw = []; delivered = []; busy = false; });
afterEach(() => {
  resetEmbedForTests();
  delete window.ReactNativeWebView;
  delete window.__KEYIF_HOST__;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a picture from the page to the app', () => {
  it('arrives byte for byte at 5 MB, and no message is over 32 KB', async () => {
    host();
    const bytes = png(5 * 1024 * 1024 + 1);
    await deliverImage(blobOf(bytes), 'Salon render');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.filename).toMatch(/^salon-render-\d{4}-\d\d-\d\d\.png$/);
    expect(Buffer.from(delivered[0]!.base64, 'base64').equals(Buffer.from(bytes))).toBe(true);
    expect(Math.max(...raw.map((text) => text.length))).toBeLessThanOrEqual(MAX_WEB_MESSAGE_CHARS);
    expect(raw).toHaveLength(2 + Math.ceil(bytes.length / IMAGE_CHUNK_BYTES));
  });

  it.each([9, 10, 11, IMAGE_CHUNK_BYTES - 1, IMAGE_CHUNK_BYTES, IMAGE_CHUNK_BYTES + 1, 2 * IMAGE_CHUNK_BYTES])('arrives whole at %s bytes', async (size) => {
    host();
    await sendImageToHost(blobOf(png(size)), 'a.png');
    expect(Buffer.from(delivered[0]!.base64, 'base64').equals(Buffer.from(png(size)))).toBe(true);
  });

  it('a long design name still makes a filename the app accepts', async () => {
    host();
    await deliverImage(blobOf(png(100)), 'Çok uzun bir tasarım adı '.repeat(20));
    expect(delivered).toHaveLength(1);
  });

  it('the largest picture passes, one byte more is refused before anything is sent', async () => {
    host();
    expect(await codeOf(sendImageToHost(blobOf(png(MAX_IMAGE_BYTES)), 'a.png'))).toBe('OK');
    raw = [];
    expect(await codeOf(sendImageToHost(blobOf(png(MAX_IMAGE_BYTES + 1)), 'a.png'))).toBe('TOO_LARGE');
    expect(raw).toEqual([]);
  });
});

describe('a broken transfer', () => {
  const chunk = (m: WebToHost) => (m.type === 'image/chunk' ? m : null);
  const cases: [string, (m: WebToHost, i: number) => (WebToHost | null)[]][] = [
    ['a part is lost', (m) => (chunk(m)?.index === 2 ? [null] : [m])],
    ['a part comes twice', (m) => (chunk(m)?.index === 2 ? [m, m] : [m])],
    ['a part is cut short', (m) => (m.type === 'image/chunk' && m.index === 2 ? [{ ...m, data: m.data.slice(0, 400) }] : [m])],
    ['a part has the wrong number', (m) => (m.type === 'image/chunk' && m.index === 2 ? [{ ...m, index: 3 }] : [m])],
  ];
  it.each(cases)('%s: the page gets FAILED, nothing is shared, and the next try works', async (_name, tamper) => {
    host(tamper);
    expect(await codeOf(sendImageToHost(blobOf(png(200_000)), 'a.png'))).toBe('FAILED');
    expect(delivered).toEqual([]);
    host();
    expect(await codeOf(sendImageToHost(blobOf(png(200_000)), 'a.png'))).toBe('OK');
    expect(delivered).toHaveLength(1);
  });

  it('something that is not a PNG is refused', async () => {
    host();
    const jpeg = png(50_000);
    jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
    expect(await codeOf(sendImageToHost(blobOf(jpeg), 'a.png'))).toBe('FAILED');
    expect(delivered).toEqual([]);
  });

  it('the last part is lost: the page stops waiting', async () => {
    vi.useFakeTimers();
    host((m) => (m.type === 'image/chunk' && m.index === 9 ? [null] : [m]));
    const result = codeOf(sendImageToHost(blobOf(png(200_000)), 'a.png'));
    await vi.advanceTimersByTimeAsync(HOST_ANSWER_MS + 100);
    expect(await result).toBe('FAILED');
  });

  it('an app that promises pictures but never answers: the page stops waiting', async () => {
    vi.useFakeTimers();
    host(() => [null]);
    const result = codeOf(sendImageToHost(blobOf(png(200_000)), 'a.png'));
    await vi.advanceTimersByTimeAsync(HOST_ANSWER_MS + 100);
    expect(await result).toBe('FAILED');
    expect(raw.map((text) => (JSON.parse(text) as WebToHost).type)).toEqual(['image/begin', 'image/end']); // the question, and that it is over
  });

  it('an app that is slow: once the page has said "failed", the share sheet does not open', async () => {
    vi.useFakeTimers();
    const late: WebToHost[] = [];
    const transfer = host((m) => (m.type === 'image/begin' ? [m] : (late.push(m), [null])));
    const result = codeOf(sendImageToHost(blobOf(png(200_000)), 'a.png'));
    await vi.advanceTimersByTimeAsync(HOST_ANSWER_MS + 100);
    expect(await result).toBe('FAILED');
    late.forEach((m) => transfer.receive(m));
    await vi.advanceTimersByTimeAsync(100);
    expect(late.at(-1)).toMatchObject({ type: 'image/end', action: 'cancel' });
    expect(delivered).toEqual([]);
  });

  it('a second picture while the first is still being shared: the page says so', async () => {
    host();
    busy = true;
    expect(await codeOf(sendImageToHost(blobOf(png(100)), 'a.png'))).toBe('BUSY');
    expect(delivered).toEqual([]);
    busy = false;
    expect(await codeOf(sendImageToHost(blobOf(png(100)), 'a.png'))).toBe('OK');
  });

  it('a picture that replaces an unfinished one ends the first with FAILED', async () => {
    host((m) => (m.type === 'image/chunk' && m.index === 9 && delivered.length === 0 && raw.length < 12 ? [null] : [m]));
    const first = codeOf(sendImageToHost(blobOf(png(200_000)), 'a.png'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await codeOf(sendImageToHost(blobOf(png(100)), 'b.png'))).toBe('OK');
    expect(await first).toBe('FAILED');
    expect(delivered.map((image) => image.filename)).toEqual(['b.png']);
  });

  it('an answer to another transfer is not taken', async () => {
    vi.useFakeTimers();
    host(() => [null]);
    const result = codeOf(sendImageToHost(blobOf(png(100)), 'a.png'));
    await vi.advanceTimersByTimeAsync(10);
    window.__keyifHostReceive!({ type: 'image/state', transferId: 'other', state: 'ready' });
    await vi.advanceTimersByTimeAsync(10);
    expect(raw).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(HOST_ANSWER_MS);
    expect(await result).toBe('FAILED');
  });
});

describe('versions that do not match', () => {
  it('an older app: the page says so at once and sends nothing', async () => {
    host(undefined, {});
    expect(await codeOf(deliverImage(blobOf(png(100)), 'Salon'))).toBe('APP_OUTDATED');
    expect(raw).toEqual([]);
  });
  it('an older page: its one big message is ignored by the app, as before', () => {
    expect(parseWebToHost(JSON.stringify({ type: 'share/image', filename: 'a.png', mimeType: 'image/png', dataBase64: 'iVBORw==' }))).toBeNull();
  });
});

it('every reason has a text in both languages', async () => {
  const locales = import.meta.glob('../../i18n/locales/{tr,en}.json', { eager: true, import: 'default' }) as Record<string, { share: Record<string, string> }>;
  expect(Object.keys(locales)).toHaveLength(2);
  for (const code of ['APP_OUTDATED', 'TOO_LARGE', 'BUSY', 'FAILED'] as const)
    for (const texts of Object.values(locales)) expect(texts.share[imageErrorKey(new HostImageError(code), 'x').replace('share.', '')]).toBeTruthy();
  expect(imageErrorKey(new Error('other'), 'render.saveFailed')).toBe('render.saveFailed');
});

it('stops listening when it is done', async () => {
  host();
  await sendImageToHost(blobOf(png(100)), 'a.png');
  const seen = vi.fn();
  const off = onHostMessage(seen);
  window.__keyifHostReceive!({ type: 'image/state', transferId: 'x', state: 'failed' });
  expect(seen).toHaveBeenCalledTimes(1);
  off();
});
