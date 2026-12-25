import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ExecutionContext, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { from, lastValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PLAN_SVG_BYTES } from './presentation.snapshot';
import { MAX_UPLOADS, MAX_UPLOADS_PER_USER, PresentationUploads, UPLOAD_PREFIX } from './presentation-uploads';
import { MAX_RENDER_BYTES, type PresentationFiles } from './presentations.service';

/** docs/tasks/pro/PRO-PRESENTATION-IMAGE-STEP.md section 3: the temporary files of a publish, over real requests. */
const ID = '0a8f3f0e-6a0b-4c1d-8e2f-0000000000aa';
type Handler = (files: PresentationFiles) => Promise<unknown>;

describe('PresentationUploads', () => {
  const realTmp = process.env.TMPDIR;
  let tmp: string;
  let server: http.Server;
  let url: string;
  let handler: Handler;
  let uploads: PresentationUploads;
  const mayPublish = vi.fn(async (_user: string, _project: string) => undefined);
  /** Settles with each request, so a test can wait for one whose client went away. */
  let ended: Promise<unknown>[];
  const left = () => readdirSync(tmp);

  beforeEach(async () => {
    tmp = mkdtempSync(join(realTmp ?? tmpdir(), 'uploads-spec-'));
    process.env.TMPDIR = tmp;
    mayPublish.mockReset().mockResolvedValue(undefined);
    handler = async (files) => (files.renders ?? []).length;
    ended = [];
    uploads = new PresentationUploads({ assertMayPublish: mayPublish } as never);
    server = http.createServer((req, res) => {
      Object.assign(req, { user: { id: String(req.headers['x-user'] ?? 'u') }, params: { id: String(req.headers['x-project'] ?? ID) } });
      const context = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as unknown as ExecutionContext;
      const run = async () => lastValueFrom(await uploads.intercept(context, { handle: () => from(handler((req as unknown as { files: PresentationFiles }).files)) }));
      ended.push(run().then(
        (body) => res.end(JSON.stringify({ status: 201, body })),
        (e: unknown) => res.end(JSON.stringify(e instanceof HttpException ? { status: e.getStatus(), ...(e.getResponse() as object) } : { status: 500, message: String(e) })),
      ));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    if (realTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = realTmp;
    rmSync(tmp, { recursive: true, force: true });
  });

  const send = async (files: [string, Buffer, string?][], headers: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('meta', '{}');
    for (const [field, body, name = 'müşteri salonu.png'] of files) form.append(field, new Blob([new Uint8Array(body)]), name);
    return (await (await fetch(url, { method: 'POST', body: form, headers })).json()) as { status: number; code?: string; body?: unknown; message?: string };
  };
  /** A request that stops in the middle of its first file. */
  const half = (user = 'u') => {
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b', 'x-user': user } });
    req.on('error', () => undefined);
    req.write('--b\r\nContent-Disposition: form-data; name="renders"; filename="a.png"\r\n\r\n');
    req.write(Buffer.alloc(100_000, 1));
    return req;
  };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); expect(ok()).toBe(true); };

  it('gives the handler files in a folder of their own, private, under names that say nothing of the client’s; all gone after a success', async () => {
    let folder = '';
    handler = async ({ renders, plans }) => {
      const files = [...renders!, ...plans!];
      expect(files.map((f) => readFileSync(f.path, 'utf8'))).toEqual(['one', 'two', '<svg/>']);
      expect(files.every((f) => f.buffer === undefined && !/salon|png|svg/.test(f.path))).toBe(true);
      expect(new Set(files.map((f) => f.path)).size).toBe(3);
      folder = join(files[0]!.path, '..');
      expect(folder.startsWith(join(tmp, UPLOAD_PREFIX))).toBe(true);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      for (const f of files) expect(statSync(f.path).mode & 0o777).toBe(0o600);
      return 'done';
    };
    expect(await send([['renders', Buffer.from('one')], ['renders', Buffer.from('two'), '../../x.png'], ['plans', Buffer.from('<svg/>')]])).toEqual({ status: 201, body: 'done' });
    expect(folder).not.toBe('');
    expect(left()).toEqual([]);
  });

  it('nothing is left after a refusal, an error, a file that is too large, too many files or a broken form', async () => {
    const one: [string, Buffer][] = [['renders', Buffer.from('x')]];
    handler = async () => { throw new HttpException({ code: 'PHOTO_BUSY' }, 429); };
    expect(await send(one)).toMatchObject({ status: 429, code: 'PHOTO_BUSY' });
    expect(left()).toEqual([]);
    handler = async () => { throw new Error('bug'); };
    expect(await send(one)).toMatchObject({ status: 500 });
    expect(left()).toEqual([]);
    const called = vi.fn(async () => 'never');
    handler = called;
    expect(await send([...one, ['renders', Buffer.alloc(MAX_RENDER_BYTES + 1)]])).toMatchObject({ status: 413 });
    expect(await send(Array.from({ length: 13 }, () => one[0]!))).toMatchObject({ status: 400 });
    expect(await send([['other', Buffer.from('x')]])).toMatchObject({ status: 400 });
    const broken = await fetch(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b' }, body: '--b\r\nContent-Disposition: form-data; name="renders"; filename="a"\r\n\r\nabc' });
    expect(await broken.json()).toMatchObject({ status: 400 });
    expect(called).not.toHaveBeenCalled();
    expect(left()).toEqual([]);
  });

  it('nothing is left after an aborted upload, and its place is free again', async () => {
    const called = vi.fn(async () => 'never');
    handler = called;
    for (let i = 0; i < MAX_UPLOADS_PER_USER + 1; i++) {
      const req = half();
      await until(() => left().length === 1 && readdirSync(join(tmp, left()[0]!)).length === 1);
      req.destroy();
      await until(() => ended.length === i + 1);
      await ended[i];
      expect(left()).toEqual([]);
    }
    expect(called).not.toHaveBeenCalled();
  });

  it.each([
    ['an upload that sends too little', '--b\r\nContent-Disposition: form-data; name="renders"; filename="a.png"\r\n\r\nabc'],
    ['an upload that was refused and still sends', '--b\r\nContent-Disposition: form-data; name="other"; filename="a.png"\r\n\r\nabc'],
    ['a complete form that is followed by more bytes', '--b\r\nContent-Disposition: form-data; name="renders"; filename="a.png"\r\n\r\nabc\r\n--b--\r\n'],
  ])('ends %s, and frees its place', async (_name, start) => {
    const called = vi.fn(async () => 'never');
    handler = called;
    for (const [pace, bytes] of [[{ windowMs: 150, windowBytes: 100_000, totalMs: 60_000 }, 10], [{ windowMs: 60_000, windowBytes: 1, totalMs: 300 }, 50_000]] as const) {
      ended = [];
      Object.assign(uploads.pace, pace);
      const req = http.request(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b' } });
      const closed = new Promise((r) => req.on('close', r));
      req.on('error', () => undefined);
      req.write(start);
      const more = setInterval(() => req.write(Buffer.alloc(bytes, 97)), 20);
      await closed;
      clearInterval(more);
      await until(() => ended.length === 1);
      await ended[0];
      expect(left()).toEqual([]);
    }
    expect(called).not.toHaveBeenCalled();
    Object.assign(uploads.pace, { windowMs: 30_000, windowBytes: 1_048_576, totalMs: 300_000 });
    handler = async () => 'free';
    expect(await Promise.all([1, 2].map(() => send([['renders', Buffer.from('x')]])))).toEqual([{ status: 201, body: 'free' }, { status: 201, body: 'free' }]);
  });
  it('the time for the upload does not run while the publish is prepared; a steady upload is let through', async () => {
    Object.assign(uploads.pace, { windowMs: 60, windowBytes: 100, totalMs: 1500 });
    handler = async () => { await new Promise((r) => setTimeout(r, 1700)); return 'done'; };
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b' } });
    const answer = new Promise<string>((resolve, reject) => { req.on('error', reject); req.on('response', (res) => { let text = ''; res.on('data', (c: Buffer) => { text += c.toString(); }).on('end', () => resolve(text)); }); });
    req.write('--b\r\nContent-Disposition: form-data; name="renders"; filename="a.png"\r\n\r\n');
    for (let i = 0; i < 15; i++) { req.write(Buffer.alloc(1000, 97)); await new Promise((r) => setTimeout(r, 20)); }
    req.end('\r\n--b--\r\n');
    expect(JSON.parse(await answer)).toEqual({ status: 201, body: 'done' });
  });

  describe('a client that goes before the form is read', () => {
    const FORM = '--b\r\nContent-Disposition: form-data; name="renders"; filename="a.png"\r\n\r\nabc';
    const connections = () => new Promise<number>((r) => server.getConnections((_e, n) => r(n)));
    /** Sends, goes away once `reached`, and lets the server go on only when it has seen that. */
    const leave = async (body: string, end: boolean, reached: () => boolean, goOn: () => void) => {
      const before = ended.length;
      const req = http.request(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b' }, agent: false });
      req.on('error', () => undefined);
      if (end) req.end(body);
      else req.write(body);
      await until(reached);
      req.destroy();
      while ((await connections()) > 0) await new Promise((r) => setTimeout(r, 5));
      goOn();
      await until(() => ended.length === before + 1);
      await ended[before];
      expect(left()).toEqual([]);
    };
    const bothPlacesFree = async () => {
      let inside = 0;
      let both!: () => void;
      const met = new Promise<void>((r) => { both = r; });
      handler = async () => { if (++inside === MAX_UPLOADS_PER_USER) both(); await met; return 'free'; };
      const answers = await Promise.all(Array.from({ length: MAX_UPLOADS_PER_USER }, () => send([['renders', Buffer.from('x')]])));
      expect(answers.map((x) => x.status)).toEqual([201, 201]);
    };

    it.each([['a part of its form', FORM, false], ['its whole form', `${FORM}\r\n--b--\r\n`, true]])('during the rights check, after sending %s', async (_name, body, end) => {
      const called = vi.fn(async () => 'never');
      handler = called;
      for (let i = 1; i <= MAX_UPLOADS_PER_USER + 1; i++) {
        let goOn!: () => void;
        mayPublish.mockImplementationOnce(() => new Promise<undefined>((r) => { goOn = () => r(undefined); }));
        await leave(body, end, () => mayPublish.mock.calls.length === i, () => goOn());
      }
      expect(called).not.toHaveBeenCalled();
      await bothPlacesFree();
    });
    it.each([['a part of its form', FORM, false], ['its whole form', `${FORM}\r\n--b--\r\n`, true]])('while its folder is made, after sending %s', async (_name, body, end) => {
      const real = fs.promises.mkdtemp;
      const called = vi.fn(async () => 'never');
      handler = called;
      for (let i = 1; i <= MAX_UPLOADS_PER_USER + 1; i++) {
        let goOn!: () => void;
        let reached = false;
        const spy = vi.spyOn(fs.promises, 'mkdtemp').mockImplementationOnce((async (prefix: string) => {
          const path = await real(prefix);
          reached = true;
          await new Promise<void>((r) => { goOn = r; });
          return path;
        }) as never);
        await leave(body, end, () => reached, () => goOn());
        spy.mockRestore();
      }
      expect(called).not.toHaveBeenCalled();
      await bothPlacesFree();
    });
    it('a form that never ends is ended by the watch: when the client goes, at the time limit and at too little progress', async () => {
      const form = uploads['form'];
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        for (const pace of [{}, { totalMs: 100 }, { windowMs: 100 }]) {
          Object.assign(uploads.pace, { windowMs: 30_000, windowBytes: 1_048_576, totalMs: 300_000 }, pace);
          let waiting = false;
          Object.assign(uploads, { form: { intercept: (c: ExecutionContext) => { c.switchToHttp().getRequest<http.IncomingMessage>().resume(); waiting = true; return new Promise(() => undefined); } } });
          const before = ended.length;
          const req = half();
          await until(() => waiting);
          if (Object.keys(pace).length === 0) req.destroy();
          await until(() => ended.length === before + 1);
          await ended[before];
          expect(left()).toEqual([]);
        }
        Object.assign(uploads, { form });
        Object.assign(uploads.pace, { windowMs: 30_000, windowBytes: 1_048_576, totalMs: 300_000 });
        await bothPlacesFree();
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });
  });

  it('checks the rights and the id before a byte is written', async () => {
    const mkdtemp = vi.spyOn(fs.promises, 'mkdtemp');
    mayPublish.mockRejectedValue(new NotFoundException({ code: 'NOT_FOUND' }));
    expect(await send([['renders', Buffer.alloc(3_000_000)]])).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(mayPublish).toHaveBeenCalledWith('u', ID);
    expect(await send([['renders', Buffer.from('x')]], { 'x-project': '../x' })).toMatchObject({ status: 400 });
    expect(mayPublish).toHaveBeenCalledTimes(1);
    expect(mkdtemp).not.toHaveBeenCalled();
    expect(left()).toEqual([]);
  });

  it('writes at most one byte more of a plan than a plan may have, so the check of the plan still refuses it', async () => {
    let size = 0;
    handler = async ({ plans }) => { size = statSync(plans![0]!.path).size; return size; };
    await send([['plans', Buffer.alloc(MAX_PLAN_SVG_BYTES + 500_000, 32)]]);
    expect(size).toBe(MAX_PLAN_SVG_BYTES + 1);
  });

  it('takes a set number of uploads at a time from one account and from all, and frees the place at the end', async () => {
    const open: http.ClientRequest[] = [];
    for (let i = 0; i < MAX_UPLOADS_PER_USER; i++) open.push(half('a'));
    await until(() => left().length === MAX_UPLOADS_PER_USER);
    expect(await send([['renders', Buffer.from('x')]], { 'x-user': 'a' })).toMatchObject({ status: 429, code: 'PHOTO_BUSY' });
    for (let i = MAX_UPLOADS_PER_USER; i < MAX_UPLOADS; i++) open.push(half(`b${i}`));
    await until(() => left().length === MAX_UPLOADS);
    expect(await send([['renders', Buffer.from('x')]], { 'x-user': 'c' })).toMatchObject({ status: 429, code: 'PHOTO_BUSY' });
    expect(left()).toHaveLength(MAX_UPLOADS);
    for (const req of open) req.destroy();
    await until(() => left().length === 0);
    expect(await send([['renders', Buffer.from('x')]], { 'x-user': 'a' })).toMatchObject({ status: 201 });
  });

  it.runIf(existsSync('/dev/full'))('a full disk is a 503 that names no file, and nothing is left', async () => {
    const real = fs.createWriteStream;
    vi.spyOn(fs, 'createWriteStream').mockImplementation(() => real('/dev/full'));
    const answer = await send([['renders', Buffer.alloc(200_000)], ['renders', Buffer.from('x')]]);
    expect(answer).toMatchObject({ status: 503, code: 'UPLOAD_UNAVAILABLE' });
    expect(JSON.stringify(answer)).not.toMatch(/dev|tmp|renoda/);
    expect(left()).toEqual([]);
  });
  it.runIf(process.getuid?.() !== 0)('a folder that can’t be made is the same 503', async () => {
    chmodSync(tmp, 0o500);
    expect(await send([['renders', Buffer.from('x')]])).toMatchObject({ status: 503, code: 'UPLOAD_UNAVAILABLE' });
    chmodSync(tmp, 0o700);
    expect(await send([['renders', Buffer.from('x')]])).toMatchObject({ status: 201 });
  });

  it('clears at start what an ended process left, and nothing else; the log carries only the count', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const make = (name: string) => { mkdirSync(join(tmp, name)); fs.writeFileSync(join(tmp, name, 'f'), 'x'); return name; };
    const gone = [make(`${UPLOAD_PREFIX}999999999-abc`), make(`${UPLOAD_PREFIX}${process.pid}-abc`)];
    // Another process that runs (this one's parent), another machine or container, other software, and a link.
    const kept = [make(`${UPLOAD_PREFIX}${process.ppid}-abc`), make('renoda-renders-00000000-999999999-abc'), make('other')];
    symlinkSync(join(tmp, 'other'), join(tmp, `${UPLOAD_PREFIX}999999999-link`));
    const req = half();
    await until(() => left().length === 7);
    const mine = left().find((n) => ![...gone, ...kept, `${UPLOAD_PREFIX}999999999-link`].includes(n))!;
    await new PresentationUploads({} as never).onModuleInit();
    expect(left().sort()).toEqual([...kept, `${UPLOAD_PREFIX}999999999-link`, mine].sort());
    expect(readdirSync(join(tmp, 'other'))).toEqual(['f']);
    expect(log.mock.calls).toEqual([[{ event: 'presentations.uploads_cleared', count: 2 }]]);
    req.destroy();
    await until(() => !left().includes(mine));
  });
});
