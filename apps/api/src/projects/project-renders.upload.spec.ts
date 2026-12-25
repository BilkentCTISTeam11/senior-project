import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { ConflictException, type ExecutionContext, HttpException, NotFoundException } from '@nestjs/common';
import { from, lastValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_RENDER_UPLOADS, MAX_RENDER_UPLOADS_PER_USER, ProjectRenderUpload } from './project-renders.controller';
import { MAX_RENDER_UPLOAD_BYTES } from './project-renders.service';

/** docs/tasks/pro/PRO-V1-7b-batch-render.md section 4: the limit for uploads in progress, over real connections. */
const ID = '0a8f3f0e-6a0b-4c1d-8e2f-0000000000aa';
const PART = '--b\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\n\r\nabc';
const WHOLE = `${PART}\r\n--b--\r\n`;
const FORM = { 'content-type': 'multipart/form-data; boundary=b' };
type Answer = { status: number; code?: string; body?: unknown };

describe('ProjectRenderUpload', () => {
  let server: http.Server;
  let port: number;
  let upload: ProjectRenderUpload;
  const mayUpload = vi.fn(async (_user: string, _project: string) => undefined);
  const handler = vi.fn(async (_bytes: number | undefined): Promise<unknown> => 'stored');
  /** The answer of each request in the order they came, also when its client has gone. */
  let answers: Promise<Answer>[];

  beforeEach(async () => {
    mayUpload.mockReset().mockResolvedValue(undefined);
    handler.mockReset().mockResolvedValue('stored');
    answers = [];
    upload = new ProjectRenderUpload({ assertMayUpload: mayUpload } as never);
    server = http.createServer((req, res) => {
      Object.assign(req, { user: { id: String(req.headers['x-user'] ?? 'a') }, params: { id: String(req.headers['x-project'] ?? ID) } });
      const context = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as unknown as ExecutionContext;
      const handle = () => from(handler((req as unknown as { file?: Express.Multer.File }).file?.buffer.length));
      const answer = (async () => lastValueFrom(await upload.intercept(context, { handle })))().then(
        (body): Answer => ({ status: 201, body }),
        (e: unknown): Answer => (e instanceof HttpException ? { status: e.getStatus(), ...(e.getResponse() as object) } : { status: 500, body: String(e) }),
      );
      answers.push(answer);
      void answer.then((a) => res.end(JSON.stringify(a)));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const until = async (ok: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 5));
    expect(await ok()).toBe(true);
  };
  /** Opens a request and leaves it open; `answer` is what the client reads. */
  const open = (user = 'a', headers: Record<string, string> = FORM) => {
    const req = http.request({ port, host: '127.0.0.1', method: 'POST', agent: false, headers: { ...headers, 'x-user': user } });
    const answer = new Promise<Answer>((resolve) => {
      req.on('error', () => undefined);
      req.on('response', (res) => {
        let text = '';
        res.on('data', (c: Buffer) => { text += c.toString(); }).on('end', () => resolve(JSON.parse(text) as Answer));
      });
    });
    return { req, answer };
  };
  const send = (user = 'a', body: string | Buffer = WHOLE, headers?: Record<string, string>) => {
    const { req, answer } = open(user, headers);
    req.end(body);
    return answer;
  };
  /** Uploads whose file has begun and does not go on. */
  const begin = async (...users: string[]) => {
    const before = mayUpload.mock.calls.length;
    const begun = users.map((user) => { const o = open(user); o.req.write(PART); return o; });
    await until(() => mayUpload.mock.calls.length === before + users.length);
    await new Promise((r) => setTimeout(r, 20));
    return begun;
  };
  const connections = () => new Promise<number>((r) => server.getConnections((_e, n) => r(n)));
  const BUSY = { status: 429, code: 'PHOTO_BUSY' };
  /** All places but those of `held` (uploads of `a`) are free, and not one more: a place given back twice would take the one of `held`. */
  const onlyThePlacesAreFree = async (held: Awaited<ReturnType<typeof begin>> = []) => {
    const mine = [...held, ...(await begin(...Array.from({ length: MAX_RENDER_UPLOADS_PER_USER - held.length }, () => 'a')))];
    expect(await send('a')).toMatchObject(BUSY);
    const others = await begin(...Array.from({ length: MAX_RENDER_UPLOADS - MAX_RENDER_UPLOADS_PER_USER }, (_, i) => `b${i}`));
    expect(await send('c')).toMatchObject(BUSY);
    for (const o of [...mine, ...others]) o.req.end('\r\n--b--\r\n');
    expect((await Promise.all([...mine, ...others].map((o) => o.answer))).map((a) => a.status)).toEqual(Array(MAX_RENDER_UPLOADS).fill(201));
  };

  it('lets 2 uploads of one user and 6 in all be in progress; a refused one is not read, and slow ones still arrive', async () => {
    expect([MAX_RENDER_UPLOADS_PER_USER, MAX_RENDER_UPLOADS]).toEqual([2, 6]);
    const slow = await begin('a', 'a');
    expect(await send('a')).toMatchObject(BUSY);
    expect(handler).not.toHaveBeenCalled();
    const others = await begin('b', 'b', 'c', 'd');
    expect(await send('e')).toMatchObject(BUSY);
    for (let i = 0; i < 10; i++) {
      for (const o of slow) o.req.write(Buffer.alloc(1000, 97));
      await new Promise((r) => setTimeout(r, 10));
    }
    for (const o of [...slow, ...others]) o.req.end('\r\n--b--\r\n');
    for (const o of [...slow, ...others]) expect(await o.answer).toEqual({ status: 201, body: 'stored' });
    expect(handler.mock.calls.map(([n]) => n).sort()).toEqual([10_003, 10_003, 3, 3, 3, 3]);
    await onlyThePlacesAreFree();
  });

  it('keeps the place until the answer, not only until the form has arrived', async () => {
    let answer!: () => void;
    const wait = new Promise<string>((r) => { answer = () => r('stored'); });
    handler.mockImplementation(() => wait);
    const both = [send('a'), send('a')];
    await until(() => handler.mock.calls.length === 2);
    expect(await send('a')).toMatchObject(BUSY);
    answer();
    expect((await Promise.all(both)).map((a) => a.status)).toEqual([201, 201]);
    await onlyThePlacesAreFree();
  });

  it.each<[string, number, () => Promise<Answer>]>([
    ['a refusal by the service', 409, () => { handler.mockRejectedValueOnce(new ConflictException({ code: 'RENDER_LIMIT' })); return send(); }],
    ['an error of the server', 500, () => { handler.mockRejectedValueOnce(new Error('bug')); return send(); }],
    ['a file that is too large', 413, () => send('a', Buffer.concat([Buffer.from(PART), Buffer.alloc(MAX_RENDER_UPLOAD_BYTES), Buffer.from('\r\n--b--\r\n')]))],
    ['a form that breaks off', 400, () => send('a', PART)],
    ['a form without a boundary', 400, () => send('a', WHOLE, { 'content-type': 'multipart/form-data' })],
    ['a body that is no form', 201, () => send('a', '{}', { 'content-type': 'application/json' })],
    ['a project that is not the user’s', 404, () => { mayUpload.mockRejectedValueOnce(new NotFoundException({ code: 'NOT_FOUND' })); return send(); }],
  ])('gives the place back once after %s', async (_name, status, go) => {
    const held = await begin('a');
    for (let i = 0; i <= MAX_RENDER_UPLOADS_PER_USER; i++) expect((await go()).status).toBe(status);
    await onlyThePlacesAreFree(held);
  });

  it('an upload whose connection drops is 400 UPLOAD_ABORTED, and its place is free', async () => {
    const held = await begin('a');
    for (let i = 1; i <= MAX_RENDER_UPLOADS_PER_USER + 1; i++) {
      const [one] = await begin('a');
      one!.req.destroy();
      expect(await answers[i]).toMatchObject({ status: 400, code: 'UPLOAD_ABORTED' });
    }
    expect(handler).not.toHaveBeenCalled();
    await onlyThePlacesAreFree(held);
  });

  it.each([['the first byte of the form', '', false], ['the end of the form', PART, false], ['the form is read', WHOLE, true]])(
    'a connection that drops during the rights check, before %s, ends the same way',
    async (_name, body, end) => {
      for (let i = 0; i <= MAX_RENDER_UPLOADS_PER_USER; i++) {
        let goOn!: () => void;
        mayUpload.mockImplementationOnce(() => new Promise<undefined>((r) => { goOn = () => r(undefined); }));
        const { req } = open();
        if (end) req.end(body);
        else if (body) req.write(body);
        else req.flushHeaders();
        await until(() => mayUpload.mock.calls.length === i + 1);
        req.destroy();
        await until(async () => (await connections()) === 0);
        goOn();
        expect(await answers[i]).toMatchObject({ status: 400, code: 'UPLOAD_ABORTED' });
      }
      expect(handler).not.toHaveBeenCalled();
      await onlyThePlacesAreFree();
    },
  );

  it('also for a second request on a connection that drops while the first is still being answered', async () => {
    let first!: () => void;
    let goOn!: () => void;
    handler.mockImplementationOnce(() => new Promise((r) => { first = () => r('stored'); }));
    const request = `POST / HTTP/1.1\r\nHost: x\r\nx-user: a\r\nContent-Type: ${FORM['content-type']}\r\nContent-Length: ${Buffer.byteLength(WHOLE)}\r\n\r\n${WHOLE}`;
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.write(request);
    await until(() => handler.mock.calls.length === 1);
    mayUpload.mockImplementationOnce(() => new Promise<undefined>((r) => { goOn = () => r(undefined); }));
    socket.write(request);
    await until(() => mayUpload.mock.calls.length === 2);
    socket.destroy();
    await until(async () => (await connections()) === 0);
    goOn();
    expect(await answers[1]).toMatchObject({ status: 400, code: 'UPLOAD_ABORTED' });
    first();
    expect(await answers[0]).toEqual({ status: 201, body: 'stored' });
    await onlyThePlacesAreFree();
  });
});
