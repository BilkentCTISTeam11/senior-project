import { isWebpBytes, type WebpWorkerRequest, type WebpWorkerResponse } from './webpEncode.shared';

/**
 * S7-06f: WebP encoding for lightmaps. The canvas is tried first (Chrome, Edge, Firefox write WebP natively); a browser
 * whose canvas silently returns another format (Safari: PNG) gets libwebp in a module worker instead. The worker and its
 * WASM are only downloaded on that fallback.
 */

async function blobHead(blob: Blob, bytes: number): Promise<Uint8Array> {
  const part = blob.slice(0, bytes);
  if (typeof part.arrayBuffer === 'function') return new Uint8Array(await part.arrayBuffer());
  return new Uint8Array(await new Response(part).arrayBuffer());
}

/** True for a RIFF/WEBP container (lossy `VP8 `, lossless `VP8L` or extended `VP8X`). */
export async function isWebpBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 12) return false;
  return isWebpBytes(await blobHead(blob, 12));
}

/**
 * True for a lossless WebP: a simple `VP8L` file, or (S7-07b) an extended `VP8X` file whose image chunk is `VP8L` (the
 * chunks before it, e.g. ICCP or EXIF, are skipped). A `VP8 ` (lossy) image chunk, an `ALPH` chunk (lossy alpha
 * container) or a malformed file is not lossless.
 */
export async function isLosslessWebpBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 16) return false;
  const head = await blobHead(blob, 16);
  if (!isWebpBytes(head)) return false;
  const first = String.fromCharCode(head[12]!, head[13]!, head[14]!, head[15]!);
  if (first === 'VP8L') return true;
  if (first !== 'VP8X') return false;
  const bytes = await blobHead(blob, blob.size);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 12; at + 8 <= bytes.length; ) {
    const fourcc = String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
    if (fourcc === 'VP8L') return true;
    if (fourcc === 'VP8 ' || fourcc === 'ALPH' || fourcc === 'ANIM') return false;
    const size = view.getUint32(at + 4, true);
    at += 8 + size + (size & 1);
  }
  return false;
}

/** Rejects one job after this long (counted from when the worker starts it): 2048² lossless takes seconds, not minutes. */
const WORKER_TIMEOUT_MS = 120_000;

type WorkerFactory = () => Worker;
let workerFactory: WorkerFactory = () => new Worker(new URL('./webpEncode.worker.ts', import.meta.url), { type: 'module' });
let worker: Worker | null = null;
let nextId = 1;

interface Job {
  id: number;
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  quality: number;
  resolve: (b: Blob) => void;
  reject: (e: Error) => void;
}
/** Jobs run one at a time: the worker is single-threaded, and posting all four 2048² copies at once would hold ~64 MB and
 * start every timeout before its job could run. */
const queue: Job[] = [];
let active: { job: Job; timer: ReturnType<typeof setTimeout> } | null = null;

/** Rejects the running and queued jobs and terminates the worker (its WASM heap never shrinks: ~100+ MB at 2048²). */
function failAll(error: Error): void {
  if (active) {
    clearTimeout(active.timer);
    active.job.reject(error);
    active = null;
  }
  for (const job of queue.splice(0)) job.reject(error);
  worker?.terminate();
  worker = null;
}

/** Frees the WASM worker after a bake (finished, failed or cancelled). Pending jobs are rejected. */
export function releaseWebpWorker(): void {
  failAll(new Error('WebP worker released'));
}

function ensureWorker(): Worker {
  if (worker) return worker;
  const w = workerFactory();
  w.onmessage = (event: MessageEvent<WebpWorkerResponse>) => {
    const msg = event.data;
    if (!active || active.job.id !== msg.id) return;
    const { job, timer } = active;
    clearTimeout(timer);
    active = null;
    if (msg.ok) job.resolve(new Blob([msg.webp], { type: 'image/webp' }));
    else job.reject(new Error(`WASM WebP encoding failed: ${msg.error}`));
    pump();
  };
  w.onerror = (event) => {
    event.preventDefault?.();
    failAll(new Error(`WASM WebP worker failed: ${event.message || 'load error'}`));
  };
  worker = w;
  return w;
}

function pump(): void {
  if (active || queue.length === 0) return;
  const job = queue.shift()!;
  let w: Worker;
  try {
    w = ensureWorker();
  } catch (err) {
    job.reject(err instanceof Error ? err : new Error(String(err)));
    pump();
    return;
  }
  // A stuck job must not block the rest behind it: the timeout terminates the worker and fails everything queued.
  const timer = setTimeout(() => failAll(new Error('WASM WebP encoding timed out')), WORKER_TIMEOUT_MS);
  active = { job, timer };
  // A copy is transferred: the caller keeps its buffer (the bake may re-encode it lossy if the file is too large).
  const copy = new Uint8Array(job.rgba).buffer;
  const request: WebpWorkerRequest = { id: job.id, rgba: copy, width: job.width, height: job.height, quality: job.quality };
  w.postMessage(request, [copy]);
}

/** Encodes sRGB RGBA bytes with libwebp in the worker. `quality >= 1` = lossless, like the canvas path. */
export function encodeWebpInWorker(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, quality: number): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    queue.push({ id: nextId++, rgba, width, height, quality, resolve, reject });
    pump();
  });
}

async function encodeWithCanvas(rgba: Uint8ClampedArray, width: number, height: number, quality: number): Promise<Blob> {
  const image = new ImageData(new Uint8ClampedArray(rgba), width, height);
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(image, 0, 0);
      return canvas.convertToBlob({ type: 'image/webp', quality });
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable for WebP lightmap encoding');
  ctx.putImageData(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('WebP encoding returned null'))), 'image/webp', quality);
  });
}

/** Once the canvas has returned something other than WebP on this page, later images go straight to the worker. */
let canvasWritesWebp: boolean | null = null;

/**
 * RGBA (sRGB, alpha 255) → WebP blob. `quality >= 1` = lossless. Canvas first, WASM worker when the canvas cannot write
 * WebP; throws only when neither can.
 */
export async function encodeRgbaToWebp(rgba: Uint8ClampedArray, width: number, height: number, quality = 1): Promise<Blob> {
  if (canvasWritesWebp !== false) {
    try {
      const blob = await encodeWithCanvas(rgba, width, height, quality);
      // Lossless was asked for: a canvas that writes lossy WebP even at 1.0 would break pixel parity, so require VP8L.
      if (quality >= 1 ? await isLosslessWebpBlob(blob) : await isWebpBlob(blob)) {
        canvasWritesWebp = true;
        return blob;
      }
    } catch {
      // Fall through to the worker (e.g. no canvas in this context).
    }
    canvasWritesWebp = false;
  }
  return encodeWebpInWorker(rgba, width, height, quality);
}

/** Test hooks. */
export const __webpEncodeTesting = {
  reset(): void {
    releaseWebpWorker();
    canvasWritesWebp = null;
  },
  setWorkerFactory(factory: WorkerFactory): void {
    workerFactory = factory;
  },
  get canvasWritesWebp(): boolean | null {
    return canvasWritesWebp;
  },
};
