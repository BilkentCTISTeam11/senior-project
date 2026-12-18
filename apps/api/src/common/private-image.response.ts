import { Catch } from '@nestjs/common';
import { type Response } from 'express';
import { type ServerResponse } from 'node:http';
import { type ErrorBody, HttpExceptionFilter } from './http-exception.filter';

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

/**
 * OC-10a D8: a private model file (binary glTF) through the API, with the headers of a private image and as a download-safe
 * inline body. Same rules: the caller has authorised the request and read the bytes; no key, bucket or link is taken.
 */
export function sendPrivateModel(res: ServerResponse, file: { data: Buffer; contentType: 'model/gltf-binary' }): void {
  if (file.contentType !== 'model/gltf-binary') throw new Error('private model: unsupported content type');
  res.removeHeader('ETag');
  res.removeHeader('Last-Modified');
  for (const [name, value] of Object.entries(PRIVATE_IMAGE_HEADERS)) res.setHeader(name, value);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Length', file.data.length);
  res.statusCode = 200;
  res.end(file.data);
}

/**
 * The errors of a private image route, for `@UseFilters` on that route (it then also catches what the global guards throw for
 * it: role, throttle). Same body as everywhere (`HttpExceptionFilter`), but `Cache-Control: private, no-store` and no
 * validator: `res.json` would add a weak ETag, and a cached or revalidated 403 or 404 would outlive the state it described
 * (a set that was opened since, or a set that died). Written with `res.end`, like the image itself.
 */
@Catch()
export class PrivateImageErrorFilter extends HttpExceptionFilter {
  protected override write(res: Response, body: ErrorBody): void {
    const json = Buffer.from(JSON.stringify(body), 'utf8');
    res.removeHeader('ETag');
    res.removeHeader('Last-Modified');
    res.setHeader('Cache-Control', PRIVATE_IMAGE_HEADERS['Cache-Control']);
    res.setHeader('X-Content-Type-Options', PRIVATE_IMAGE_HEADERS['X-Content-Type-Options']);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', json.length);
    res.statusCode = body.statusCode;
    res.end(json);
  }
}

