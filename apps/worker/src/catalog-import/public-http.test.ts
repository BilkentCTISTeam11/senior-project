import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type httpRequest, publicVerifier, type HttpResult } from './public-http.js';

/** CV2-05f3: the apply preflight HEAD retries transient failures only (3 attempts, 1 s then 3 s). */
describe('publicVerifier retry (CV2-05f3)', () => {
  let server: Server;
  let base: string;
  /** Statuses answered in order to successive HEADs; the last one repeats. */
  let script: { status: number; length: number }[] = [];
  let hits = 0;
  let waits: number[] = [];
  const sleep = async (ms: number) => {
    waits.push(ms);
  };
  beforeAll(async () => {
    server = createServer((_request, response) => {
      const step = script[Math.min(hits, script.length - 1)]!;
      hits += 1;
      response.writeHead(step.status, { 'content-length': String(step.length) });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    hits = 0;
    waits = [];
  });
  const verify = () => publicVerifier('e2e', false, { sleep });
  const head = (bytes = 10) => ({ url: `${base}/k`, key: 'k', bytes });

  it.each([503, 429, 500])('retries status %i and then succeeds', async (status) => {
    script = [
      { status, length: 0 },
      { status: 200, length: 10 },
    ];
    expect(await verify()(head())).toEqual({ status: 200, bytes: 10 });
    expect(hits).toBe(2);
    expect(waits).toEqual([1000]);
  });

  it.each([
    [404, 0],
    [403, 0],
    [200, 7],
    [302, 0],
  ])('returns status %i (length %i) at once with no retry', async (status, length) => {
    script = [{ status, length }];
    expect(await verify()(head())).toEqual({ status, bytes: length });
    expect(hits).toBe(1);
    expect(waits).toEqual([]);
  });

  it('gives up after 3 attempts with 1 s then 3 s backoff and surfaces the last status', async () => {
    script = [
      { status: 503, length: 0 },
      { status: 502, length: 0 },
      { status: 429, length: 0 },
    ];
    expect(await verify()(head())).toEqual({ status: 429, bytes: 0 });
    expect(hits).toBe(3);
    expect(waits).toEqual([1000, 3000]);
  });

  it('stops at a definitive answer after a transient one ([503, 404] -> 404)', async () => {
    script = [
      { status: 503, length: 0 },
      { status: 404, length: 0 },
    ];
    expect(await verify()(head())).toEqual({ status: 404, bytes: 0 });
    expect(hits).toBe(2);
    expect(waits).toEqual([1000]);
  });

  it('rethrows a non-transient error at once after a transient one', async () => {
    const errors = ['http_timeout', 'http_host_not_allowed'];
    let calls = 0;
    const request: typeof httpRequest = async () => {
      throw new Error(errors[calls++]);
    };
    await expect(publicVerifier('e2e', false, { sleep, request })(head())).rejects.toThrow(
      'http_host_not_allowed',
    );
    expect(calls).toBe(2);
    expect(waits).toEqual([1000]);
  });

  it('retries a timeout and then succeeds', async () => {
    let calls = 0;
    const request: typeof httpRequest = async () => {
      calls += 1;
      if (calls === 1) throw new Error('http_timeout');
      return { status: 200, bytes: 10, body: null } satisfies HttpResult;
    };
    expect(await publicVerifier('e2e', false, { sleep, request })(head())).toEqual({
      status: 200,
      bytes: 10,
    });
    expect(calls).toBe(2);
    expect(waits).toEqual([1000]);
  });

  it('gives up after 3 thrown transient errors and rethrows the last one', async () => {
    const errors = ['http_timeout', 'http_request_failed', 'http_timeout'];
    let calls = 0;
    const request: typeof httpRequest = async () => {
      throw new Error(errors[calls++]);
    };
    await expect(publicVerifier('e2e', false, { sleep, request })(head())).rejects.toThrow(
      'http_timeout',
    );
    expect(calls).toBe(3);
    expect(waits).toEqual([1000, 3000]);
  });

  it('retries a real dropped connection (http_request_failed)', async () => {
    let flakyHits = 0;
    const flaky = createServer((request, response) => {
      if (flakyHits++ === 0) return request.socket.destroy();
      response.writeHead(200, { 'content-length': '10' });
      response.end();
    });
    await new Promise<void>((resolve) => flaky.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(flaky.address() as { port: number }).port}/k`;
    try {
      expect(await verify()({ url, key: 'k', bytes: 10 })).toEqual({ status: 200, bytes: 10 });
      expect(flakyHits).toBe(2);
      expect(waits).toEqual([1000]);
    } finally {
      await new Promise<void>((resolve) => flaky.close(() => resolve()));
    }
  });

  it('never retries policy errors', async () => {
    await expect(verify()({ url: 'https://example.com/k', key: 'k', bytes: 1 })).rejects.toThrow(
      'http_host_not_allowed',
    );
    await expect(publicVerifier('live', false, { sleep })(head())).rejects.toThrow(
      'http_host_not_allowed',
    );
    await expect(verify()({ url: 'not a url', key: 'k', bytes: 1 })).rejects.toThrow(
      'http_url_invalid',
    );
    expect(hits).toBe(0);
    expect(waits).toEqual([]);
  });
});
