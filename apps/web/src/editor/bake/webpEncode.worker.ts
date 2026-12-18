/// <reference lib="webworker" />
/**
 * S7-06f: WebP encoder worker for browsers whose canvas cannot write WebP (Safari returns PNG). libwebp compiled to WASM
 * (`@jsquash/webp`, Apache-2.0 / libwebp BSD-3), loaded only when this worker is created.
 */
import encode from '@jsquash/webp/encode';
import { jsquashWebpOptions, type WebpWorkerRequest, type WebpWorkerResponse } from './webpEncode.shared';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async (event: MessageEvent<WebpWorkerRequest>) => {
  const { id, rgba, width, height, quality } = event.data;
  try {
    // jSquash reads `.data`, `.width`, `.height`; a plain object avoids depending on ImageData in workers.
    const image = { data: new Uint8ClampedArray(rgba), width, height, colorSpace: 'srgb' } as unknown as ImageData;
    const webp = await encode(image, jsquashWebpOptions(quality));
    const response: WebpWorkerResponse = { id, ok: true, webp };
    self.postMessage(response, [webp]);
  } catch (err) {
    const response: WebpWorkerResponse = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
    self.postMessage(response);
  }
};
