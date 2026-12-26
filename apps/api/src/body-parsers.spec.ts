import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { CHAT_IMAGE_BODY_LIMIT, configureBodyParsers, DEFAULT_BODY_LIMIT, isChatImageBodyRequest, isChatImageBodyRoute, isCropBodyRoute, isDesignBodyRoute, isProposeBodyRoute, jsonDepthExceeds, MAX_BODY_DEPTH, PROPOSE_BODY_LIMIT } from './body-parsers';

const id = '0198f1a2-3b4c-7d5e-8f60-123456789abc';

describe('design body route (CV3-01a Part F; PRO-V2-12, 256 kB)', () => {
  it('matches exactly PUT /designs/:id and POST /designs/:id/check', () => {
    expect(isDesignBodyRoute('PUT', `/api/v1/designs/${id}`)).toBe(true);
    expect(isDesignBodyRoute('POST', `/api/v1/designs/${id}/check`)).toBe(true);
  });

  it.each([
    ['POST', `/api/v1/designs/${id}`],
    ['PATCH', `/api/v1/designs/${id}`],
    ['PUT', `/api/v1/designs/${id}/check`],
    ['POST', `/api/v1/designs/${id}/duplicate`],
    ['POST', `/api/v1/designs/${id}/shares`],
    ['POST', `/api/v1/designs/${id}/check/x`],
    ['PUT', `/api/v1/designs/${id}/`],
    ['PUT', '/api/v1/designs/not-a-uuid'],
    ['POST', '/api/v1/designs'],
    ['PUT', `/api/v2/designs/${id}`],
  ])('keeps %s %s at the default limit', (method, path) => {
    expect(isDesignBodyRoute(method, path)).toBe(false);
  });
});

describe('JSON nesting depth (CV3-01b-1 review)', () => {
  const nest = (levels: number) => {
    let value: unknown = 1;
    for (let i = 0; i < levels; i++) value = i % 2 ? [value] : { x: value };
    return value;
  };
  it('allows up to 64 levels and refuses one more, iteratively (no stack overflow on 100 000 levels)', () => {
    expect(MAX_BODY_DEPTH).toBe(64);
    expect(jsonDepthExceeds(nest(64))).toBe(false);
    expect(jsonDepthExceeds(nest(65))).toBe(true);
    expect(jsonDepthExceeds(nest(100_000))).toBe(true);
    expect(jsonDepthExceeds(undefined)).toBe(false);
    expect(jsonDepthExceeds({ a: [1, 2, { b: 'c' }], d: null })).toBe(false);
  });
});


describe('chat photo JSON scope', () => {
  it('widens only POST conversation messages, leaving anonymous and other routes unchanged', () => {
    expect(CHAT_IMAGE_BODY_LIMIT).toBe(6 * 1024 * 1024);
    expect(isChatImageBodyRoute('POST', `/api/v1/chat/conversations/${id}/messages`)).toBe(true);
    for (const [method, path] of [
      ['GET', `/api/v1/chat/conversations/${id}/messages`],
      ['POST', '/api/v1/chat/anonymous/messages'],
      ['POST', `/api/v1/chat/conversations/${id}/messages/extra`],
      ['POST', `/api/v1/chat/conversations/not-uuid/messages`],
      ['POST', `/api/v1/chat/conversations/${id}`],
      ['POST', `/api/v2/chat/conversations/${id}/messages`],
    ]) expect(isChatImageBodyRoute(method!, path!)).toBe(false);
  });
});

describe('chat photo JSON needs a bearer token', () => {
  const path = `/api/v1/chat/conversations/${id}/messages`;
  it('widens the limit only when an Authorization: Bearer header is present', () => {
    expect(isChatImageBodyRequest('POST', path, 'Bearer abc.def')).toBe(true);
    expect(isChatImageBodyRequest('POST', path, 'bearer abc.def')).toBe(true);
    for (const header of [undefined, '', 'Bearer', 'Bearer ', 'Basic abc', 'abc.def']) {
      expect(isChatImageBodyRequest('POST', path, header)).toBe(false);
    }
  });
  it('still requires the exact route', () => {
    expect(isChatImageBodyRequest('POST', '/api/v1/chat/anonymous/messages', 'Bearer abc')).toBe(false);
    expect(isChatImageBodyRequest('GET', path, 'Bearer abc')).toBe(false);
  });
});

describe('brief photo body limit (AI-24)', () => {
  const path = `/api/v1/designs/${id}/ai/propose`;
  it('matches only POST /api/v1/designs/:uuid/ai/propose', () => {
    expect(PROPOSE_BODY_LIMIT).toBe(16 * 1024 * 1024);
    expect(DEFAULT_BODY_LIMIT).toBe(100 * 1024);
    expect(isProposeBodyRoute('POST', path)).toBe(true);
    for (const [method, route] of [
      ['PUT', path], ['GET', path], ['POST', path + '/x'], ['POST', path + '/'],
      ['POST', `/api/v1/designs/${id}/ai/alternatives`], ['POST', `/api/v1/designs/${id}/ai/accept`],
      ['POST', '/api/v1/designs/not-a-uuid/ai/propose'], ['POST', `/api/v2/designs/${id}/ai/propose`],
    ]) expect(isProposeBodyRoute(method!, route!)).toBe(false);
  });

  // Exercise the real middleware with an in-memory request stream; no listening server or disk writes.
  const parse = async (route: string, body: string, method = 'POST'): Promise<{ status: number; body: unknown }> => {
    const handlers: ((...args: never[]) => void)[] = [];
    configureBodyParsers({ use: (fn: (...args: never[]) => void) => { handlers.push(fn); } } as never);
    const req = Object.assign(Readable.from([Buffer.from(body)]), {
      method, path: route, complete: false, socket: new PassThrough(), headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
    }) as unknown as Request;
    req.on('end', () => { req.complete = true; });
    return new Promise((resolve, reject) => {
      let status = 200;
      const res = { status: (value: number) => { status = value; return res; }, json: (value: unknown) => resolve({ status, body: value }) } as unknown as Response;
      let index = 0;
      const next: NextFunction = (error?: unknown) => {
        const handler = handlers[index++];
        if (!handler) { if (error) reject(error); else resolve({ status, body: req.body }); return; }
        if (error && handler.length !== 4) return next(error);
        if (!error && handler.length === 4) return next();
        try {
          if (error) (handler as unknown as (error: unknown, req: Request, res: Response, next: NextFunction) => void)(error, req, res, next);
          else (handler as unknown as (req: Request, res: Response, next: NextFunction) => void)(req, res, next);
        } catch (caught) { reject(caught); }
      };
      next();
    });
  };

  it('admits photo-sized JSON only on propose and keeps other routes at their limits', async () => {
    const body = JSON.stringify({ data: 'x'.repeat(DEFAULT_BODY_LIMIT + 1) });
    expect((await parse(path, body)).status).toBe(200);
    expect((await parse(`/api/v1/designs/${id}/ai/alternatives`, body)).status).toBe(413);
    expect((await parse(`/api/v1/designs/${id}`, body, 'PUT')).status).toBe(200);
    const excess = JSON.stringify({ data: 'x'.repeat(PROPOSE_BODY_LIMIT) });
    expect(await parse(path, excess)).toEqual({ status: 413, body: { statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' } });
  });

  it('returns a fixed malformed-JSON error without leaking photo content or a raw body', async () => {
    const result = await parse(path, '{"images":[{"data":"PRIVATE_PHOTO_MARKER"');
    expect(result).toEqual({ status: 400, body: { statusCode: 400, code: 'INVALID_JSON', message: 'The request body is not valid JSON.' } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_PHOTO_MARKER');
  });
});

describe('object crop body (M9-1b3, raw JPEG, 200 KB)', () => {
  const room = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
  const path = `/api/v1/capture/rooms/${room}/object-crops/${room}/3`;
  it('matches exactly PUT .../object-crops/:objectRef/:index', () => {
    expect(isCropBodyRoute('PUT', path)).toBe(true);
    expect(isCropBodyRoute('PUT', `/api/v1/capture/rooms/${room}/object-crops/${room}/gen/3`)).toBe(true);
    for (const [method, p] of [
      ['POST', path],
      ['PUT', `/api/v1/capture/rooms/${room}/object-crops/${room}/gen`],
      ['PUT', `/api/v1/capture/rooms/${room}/object-crops/${room}/gen/3/x`],
      ['PUT', `/api/v1/capture/rooms/${room}/object-crops/manifest`],
      ['PUT', `/api/v1/capture/rooms/${room}/object-crops/${room}`],
      ['PUT', `${path}/x`],
      ['PUT', `/api/v1/rooms/${room}/object-crops/${room}/3`],
    ] as const) expect(isCropBodyRoute(method, p)).toBe(false);
  });

  async function withServer(run: (base: string) => Promise<void>) {
    const express = createRequire(createRequire(__filename).resolve('@nestjs/platform-express'))('express') as () => {
      use: (...a: unknown[]) => void; put: (p: string, h: (req: { body: unknown }, res: { json: (v: unknown) => void }) => void) => void; listen: (port: number, cb: () => void) => import('node:http').Server;
    };
    const app = express();
    configureBodyParsers(app as never);
    const echo = (req: { body: unknown }, res: { json: (v: unknown) => void }) => res.json({ buffer: Buffer.isBuffer(req.body), length: Buffer.isBuffer(req.body) ? req.body.length : -1 });
    app.put('/api/v1/capture/rooms/:r/object-crops/:o/:i', echo);
    app.put('/api/v1/capture/rooms/:r/object-crops/:o/gen/:i', echo);
    const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
    try {
      await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      server.close();
    }
  }
  const send = (base: string, body: Buffer, type = 'image/jpeg', auth = true) => fetch(base + path, { method: 'PUT', headers: { 'content-type': type, ...(auth ? { authorization: 'Bearer t' } : {}) }, body: new Uint8Array(body) });

  it('parses image/jpeg to a Buffer, refuses a declared or chunked body over 204 800 bytes with a JSON 413, ignores other types', async () => {
    await withServer(async (base) => {
      const ok = await send(base, Buffer.alloc(204_800, 1));
      expect(await ok.json()).toEqual({ buffer: true, length: 204_800 });
      const big = await send(base, Buffer.alloc(204_801, 1));
      expect(big.status).toBe(413);
      expect(await big.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
      const other = await send(base, Buffer.from('{}'), 'application/octet-stream');
      expect(await other.json()).toMatchObject({ buffer: false });
      // No Content-Length (chunked): the raw parser's own limit answers 413 as well.
      const chunked = await fetch(base + path, {
        method: 'PUT', headers: { 'content-type': 'image/jpeg', authorization: 'Bearer t' }, duplex: 'half',
        body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(204_801)); c.close(); } }),
      } as RequestInit);
      expect(chunked.status).toBe(413);
      expect(await chunked.json()).toMatchObject({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
      // No bearer token: refused before any body is buffered.
      const anon = await send(base, Buffer.alloc(10, 1), 'image/jpeg', false);
      expect(anon.status).toBe(401);
      expect(await anon.json()).toMatchObject({ code: 'UNAUTHORIZED' });
    });
  });

  it('GEN route: a 1 MB limit with the same bearer-first and early 413 behaviour', async () => {
    await withServer(async (base) => {
      const gen = base + `/api/v1/capture/rooms/${room}/object-crops/${room}/gen/2`;
      const sendGen = (body: Buffer, auth = true) => fetch(gen, { method: 'PUT', headers: { 'content-type': 'image/jpeg', ...(auth ? { authorization: 'Bearer t' } : {}) }, body: new Uint8Array(body) });
      expect(await (await sendGen(Buffer.alloc(1_048_576, 1))).json()).toEqual({ buffer: true, length: 1_048_576 });
      const big = await sendGen(Buffer.alloc(1_048_577, 1));
      expect(big.status).toBe(413);
      expect(await big.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
      expect((await sendGen(Buffer.alloc(10, 1), false)).status).toBe(401);
      const chunked = await fetch(gen, {
        method: 'PUT', headers: { 'content-type': 'image/jpeg', authorization: 'Bearer t' }, duplex: 'half',
        body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1_048_577)); c.close(); } }),
      } as RequestInit);
      expect(chunked.status).toBe(413);
      // MATCH is still 200 KB.
      expect((await send(base, Buffer.alloc(204_801, 1))).status).toBe(413);
    });
  });
});
