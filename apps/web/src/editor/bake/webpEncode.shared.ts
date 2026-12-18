/**
 * S7-06f: pure helpers shared by the page and the WebP worker (no DOM, no worker globals).
 */

/** libwebp options for the bake: `quality >= 1` → lossless (exact RGB kept), otherwise lossy at `quality × 100`. */
export function jsquashWebpOptions(quality: number): Record<string, number> {
  return quality >= 1 ? { lossless: 1, exact: 1, quality: 75, method: 4 } : { quality: Math.round(Math.max(0, quality) * 100), method: 4 };
}

/** True for a RIFF/WEBP container header (`VP8 `, `VP8L` or `VP8X` inside). */
export function isWebpBytes(head: Uint8Array): boolean {
  if (head.length < 12) return false;
  const ascii = (o: number) => String.fromCharCode(head[o]!, head[o + 1]!, head[o + 2]!, head[o + 3]!);
  return ascii(0) === 'RIFF' && ascii(8) === 'WEBP';
}

export interface WebpWorkerRequest {
  id: number;
  rgba: ArrayBuffer;
  width: number;
  height: number;
  quality: number;
}

export type WebpWorkerResponse = { id: number; ok: true; webp: ArrayBuffer } | { id: number; ok: false; error: string };
