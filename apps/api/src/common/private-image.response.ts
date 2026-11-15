import { type ServerResponse } from 'node:http';

/** The image types a private proxy may serve. */
export const PRIVATE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type PrivateImageType = (typeof PRIVATE_IMAGE_TYPES)[number];

/** The headers of every privately proxied image, apart from its type and length. */
export const PRIVATE_IMAGE_HEADERS = {
  // Never stored by a browser or a proxy: the image is gone for everyone the moment its set expires.
  'Cache-Control': 'private, no-store',
  // Overrides the API-wide `cross-origin` (helmet, main.ts): another site cannot embed it with a no-cors request.
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Content-Disposition': 'inline',
} as const;

/**
 * OC-09 A2 (and OC-10a D8's vendor photo proxy): the one way the API answers with the bytes of a private image. The caller has
 * already authorised the request and read the bytes; this only writes them:
 *  - `Cache-Control: private, no-store`, `Cross-Origin-Resource-Policy: same-origin`, `nosniff`;
 *  - `Content-Length` from the buffer and the given `Content-Type` (one of `PRIVATE_IMAGE_TYPES`);
 *  - no `ETag` and no `Last-Modified`: `res.end` is used because `res.send` would add a weak ETag, and a validator would let a
 *    client keep and revalidate bytes it must not keep.
 * It never takes a key, a bucket or a link, so none can end up in a header. Use it with `@Res()` (not passthrough); it takes
 * node's own response type, which express's `Response` extends.
 */
export function sendPrivateImage(res: ServerResponse, image: { data: Buffer; contentType: PrivateImageType }): void {
  if (!(PRIVATE_IMAGE_TYPES as readonly string[]).includes(image.contentType)) throw new Error('private image: unsupported content type');
  res.removeHeader('ETag');
  res.removeHeader('Last-Modified');
  for (const [name, value] of Object.entries(PRIVATE_IMAGE_HEADERS)) res.setHeader(name, value);
  res.setHeader('Content-Type', image.contentType);
  res.setHeader('Content-Length', image.data.length);
  res.statusCode = 200;
  res.end(image.data);
}
