import { createServer, type RequestListener } from 'node:http';
import { type AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { pinoHttp } from 'pino-http';
import { expect, it } from 'vitest';
import { requestLogRules } from './request-log';

/** One request through the real logger; returns what was written for it. */
async function logged(path: string, headers: Record<string, string>, answer: RequestListener = (_req, res) => res.end()): Promise<string> {
  let out = '';
  const stream = new Writable({ write: (chunk, _enc, done) => { out += String(chunk); done(); } });
  const log = pinoHttp({ ...requestLogRules }, stream);
  const server = createServer((req, res) => { log(req, res); answer(req, res); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers })).text();
    await new Promise((done) => setTimeout(done, 20));
  } finally {
    await new Promise((done) => server.close(done));
  }
  expect(out).toContain('request completed');
  return out;
}

it('writes no cookie, neither the one that came nor the ones that are set, no authorization and no gateway token', async () => {
  const out = await logged('/api/v1/auth/refresh', { cookie: 'keyif_rt=S3CRET1', authorization: 'Bearer S3CRET2', 'Cf-Access-Jwt-Assertion': 'S3CRET5', 'cf-access-authenticated-user-email': 'S3CRET6', 'svix-signature': 'S3CRET7' }, (_req, res) => {
    res.setHeader('set-cookie', ['keyif_rt=S3CRET3; HttpOnly', 'other=S3CRET4']);
    res.setHeader('x-kept', 'yes');
    res.end();
  });
  expect(out).not.toContain('S3CRET');
  expect(out).toContain('x-kept');
});

it.each([
  'https://renoda.app/reset-password?token=S3CRET',
  'https://renoda.app/share/S3CRET',
  'https://renoda.app/invite/S3CRET?x=1',
  'https://partner.renoda.app/vendor-invite?token=S3CRET#S3CRET',
  'not a url S3CRET',
])('writes no secret of the page a request came from: %s', async (referer) => {
  expect(await logged('/api/v1/plans', { referer })).not.toContain('S3CRET');
});

it('keeps the page itself, without its query', async () => {
  expect(await logged('/api/v1/plans?page=2', { referer: 'https://renoda.app/editor/42?panel=ai' })).toContain('"referer":"https://renoda.app/editor/42"');
});

it.each(['/api/v1/public/shares/S3CRET', '/api/v1/auth/vendor-invites/S3CRET', '/api/v1/geo?token=S3CRET&page=2'])('writes no secret of the address: %s', async (path) => {
  expect(await logged(path, {})).not.toContain('S3CRET');
});
