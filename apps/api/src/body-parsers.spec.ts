import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { configureBodyParsers, DEFAULT_BODY_LIMIT, isDesignBodyRoute, isProposeBodyRoute, jsonDepthExceeds, MAX_BODY_DEPTH, PROPOSE_BODY_LIMIT } from './body-parsers';

const id = '0198f1a2-3b4c-7d5e-8f60-123456789abc';

describe('design body route (CV3-01a Part F, 192 kB)', () => {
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
