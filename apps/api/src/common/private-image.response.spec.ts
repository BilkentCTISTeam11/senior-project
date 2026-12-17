import { createServer } from 'node:http';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { PRIVATE_IMAGE_HEADERS, sendPrivateImage } from './private-image.response';

/** OC-09 A2 / OC-10a D8: the one response helper for private image bytes, on a bare node server (the admin evidence spec checks it behind express, whose `res.send` would add an ETag). */
describe('sendPrivateImage', () => {
  const data = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 3)]);
  const server = createServer((req, res) => {
    if (req.url === '/image') {
      // What an earlier layer may have set must not survive.
      res.setHeader('ETag', '"stale"');
      res.setHeader('Last-Modified', new Date(0).toUTCString());
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      sendPrivateImage(res, { data, contentType: 'image/jpeg' });
    } else if (req.url === '/png') {
      sendPrivateImage(res, { data, contentType: 'image/png' });
    } else {
      try { sendPrivateImage(res, { data, contentType: 'text/html' as never }); } catch { res.statusCode = 500; res.end(); }
    }
  });
  const app = server;
  afterAll(() => { server.close(); });

  it('sends the bytes with their length and type, private no-store, same-origin, nosniff, and no validator', async () => {
    const res = await request(app).get('/image').expect(200);
    expect((res.body as Buffer).equals(data)).toBe(true);
    expect(res.headers).toMatchObject({
      'content-type': 'image/jpeg', 'content-length': String(data.length), 'cache-control': 'private, no-store',
      'cross-origin-resource-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline',
    });
    expect(res.headers).not.toHaveProperty('etag');
    expect(res.headers).not.toHaveProperty('last-modified');
    expect(PRIVATE_IMAGE_HEADERS['Cache-Control']).toBe('private, no-store');
  });

  it('a conditional request gets the whole image again (200, never 304)', async () => {
    await request(app).get('/image').set('If-None-Match', '"stale"').set('If-Modified-Since', new Date().toUTCString()).expect(200);
  });

  it('serves the listed image types only', async () => {
    expect((await request(app).get('/png').expect(200)).headers['content-type']).toBe('image/png');
    await request(app).get('/html').expect(500);
  });
});
