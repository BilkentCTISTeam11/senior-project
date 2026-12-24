import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, createTestApp, type TestApp } from './helpers/app';
import { MAIL_E2E_SMTP, sinkReachable, waitForMails } from './helpers/mailpit';
import {
  API,
  type Designer,
  markedAddress,
  newMark,
  SampleWorld,
  type SampleVendor,
  tablesHolding,
} from './helpers/samples';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.SAMPLE_REQUESTS_ENABLED = 'true';
});

const ROOT = resolve(__dirname, '..');

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, sections 6 and 11): the delivery address reaches neither the log nor a mail. The API
 * runs as its own process from the built files, at the most talkative log level and with real SMTP into the local mail sink; the test
 * reads everything the process writes to stdout and stderr, whoever wrote it (our logger, Prisma, Node).
 */
describe('sample requests: process output and mail (PRO-V1-25)', () => {
  let t: TestApp;
  let w: SampleWorld;
  let api: ChildProcess;
  let base = '';
  let output = '';
  let designer: Designer;
  let projectId = '';
  const products: string[] = [];

  const freePort = () =>
    new Promise<number>((done, fail) => {
      const s = createServer().once('error', fail);
      s.listen(0, '127.0.0.1', () => {
        const { port } = s.address() as { port: number };
        s.close(() => done(port));
      });
    });
  const http = (method: 'get' | 'post', path: string, token: string) =>
    request(base)[method](`${API}/${path}`).set(bearer(token));

  beforeAll(async () => {
    t = await createTestApp();
    w = new SampleWorld(t);
    await w.start(3);
    products.push(
      await w.product(w.vendors[0]!, 'Kumaş'),
      await w.product(w.vendors[0]!, 'Deri'),
      await w.surface(w.vendors[1]!, 'Parke'),
      await w.product(w.vendors[2]!, 'Halı'),
    );
    designer = await w.designer();
    projectId = await w.project(designer);

    execFileSync(
      resolve(ROOT, 'node_modules/.bin/swc'),
      ['src', '-d', 'dist', '--strip-leading-paths', '--quiet', '--ignore', '**/*.spec.ts'],
      { cwd: ROOT, stdio: 'pipe' },
    );
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    api = spawn(
      process.execPath,
      ['--require', resolve(__dirname, 'helpers/loopback-only.cjs'), 'dist/main.js'],
      {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          NODE_ENV: 'development',
          LOG_LEVEL: 'trace',
          API_PORT: String(port),
          MAIL_PROVIDER: 'smtp',
          SMTP_HOST: MAIL_E2E_SMTP.host,
          SMTP_PORT: String(MAIL_E2E_SMTP.port),
        },
      },
    );
    for (const stream of [api.stdout!, api.stderr!])
      stream.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
    await vi.waitFor(
      () => {
        if (api.exitCode !== null) throw new Error(`the API stopped: ${output.slice(-2000)}`);
        expect(output).toContain('API listening on');
      },
      { timeout: 60_000, interval: 200 },
    );
  }, 120_000);

  afterAll(async () => {
    if (api && api.exitCode === null) {
      const gone = new Promise((r) => api.once('exit', r));
      api.kill('SIGTERM');
      const hard = setTimeout(() => api.kill('SIGKILL'), 10_000);
      await gone;
      clearTimeout(hard);
    }
    if (!t) return;
    await t.prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_sample_refuse_insert() CASCADE');
    await w.stop();
    await t.close();
  });

  it('a whole flow with refusals and a database error leaves no trace of the address outside its table', async () => {
    const mark = newMark();
    const body = (over: Record<string, unknown> = {}) =>
      w.body(
        products.map((productId) => ({ productId })),
        { address: markedAddress(mark), ...over },
      );
    const path = `projects/${projectId}/sample-requests`;
    const answers: string[] = [];
    const call = async (
      method: 'get' | 'post',
      p: string,
      token: string,
      status: number,
      send?: object,
    ) => {
      const req = http(method, p, token);
      const res = await (send ? req.send(send) : req);
      expect(res.status, `${method} ${p}: ${JSON.stringify(res.body)}`).toBe(status);
      answers.push(JSON.stringify(res.body));
      return res.body;
    };

    // Refusals that carry the address in: too long, an unknown key, an old notice, a product that is gone.
    await call(
      'post',
      path,
      designer.token,
      400,
      body({ address: { ...markedAddress(mark), city: mark.repeat(20) } }),
    );
    await call(
      'post',
      path,
      designer.token,
      400,
      body({ address: { ...markedAddress(mark), note: mark } }),
    );
    await call('post', path, designer.token, 409, body({ noticeVersion: 0 }));

    // A database error exactly at the write of the address.
    await t.prisma.$executeRawUnsafe(
      `CREATE FUNCTION test_sample_refuse_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced-sample-error'; END $$`,
    );
    await t.prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_sample_refuse_insert BEFORE INSERT ON sample_request_addresses FOR EACH ROW EXECUTE FUNCTION test_sample_refuse_insert()`,
    );
    const failed = await call('post', path, designer.token, 500, body());
    expect(failed).toEqual({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: expect.any(String),
    });
    await t.prisma.$executeRawUnsafe('DROP FUNCTION test_sample_refuse_insert() CASCADE');
    expect(await t.prisma.inquiryThread.count({ where: { userId: designer.id } })).toBe(0);

    const sent = await call('post', path, designer.token, 201, body());
    await call('get', path, designer.token, 200);
    const partOf = (v: SampleVendor) =>
      sent.parts.find((p: { vendorName: string }) => p.vendorName === v.name);
    for (const v of w.vendors) {
      const { threadId } = partOf(v);
      await call('get', `inquiries/${threadId}`, v.token, 200);
      await call('get', `vendor/inquiries/${threadId}/context`, v.token, 200);
      await call('get', 'vendor/inquiries/overview', v.token, 200);
      // The one answer that holds it, kept out of `answers`.
      const address = await http(
        'get',
        `vendor/inquiries/${threadId}/sample/address`,
        v.token,
      ).expect(200);
      expect(address.body).toEqual(markedAddress(mark));
    }
    expect(await tablesHolding(t, mark)).toEqual(['sample_request_addresses']);
    const [a, b, c] = w.vendors as [SampleVendor, SampleVendor, SampleVendor];
    const report = await call('post', `inquiries/${partOf(c).threadId}/report`, c.token, 201, {
      reason: 'OTHER',
    });
    await call('get', `admin/message-reports/${report.id}`, w.admin, 200);
    await call('post', `vendor/inquiries/${partOf(a).threadId}/sample/close`, a.token, 200, {
      outcome: 'SENT',
    });
    await call('post', `${path}/${partOf(b).id}/cancel`, designer.token, 200);
    await call('post', `vendor/inquiries/${partOf(c).threadId}/close`, c.token, 200);
    expect(await tablesHolding(t, mark)).toEqual([]);
    expect(answers.join('\n')).not.toContain(mark);

    if (process.env.CI || (await sinkReachable())) {
      // A: the request. B: the request and the cancel. C: the request. The designer: "sent".
      for (const [to, count] of [
        [a.email, 1],
        [b.email, 2],
        [c.email, 1],
        [designer.email, 1],
      ] as const) {
        const mails = await waitForMails(to, count);
        expect(mails, to).toHaveLength(count);
        expect(JSON.stringify(mails)).not.toContain(mark);
      }
    }

    // The capture works: our request log, our own error line and the database error are in it. The address is not.
    await vi.waitFor(() => expect(output).toContain(`${partOf(c).threadId}/close`));
    expect(output).toContain(`/api/v1/${path}`);
    expect(output).toContain('sample_requests.send_failed');
    expect(output).toContain('forced-sample-error');
    expect(output).not.toContain(mark);
  }, 90_000);
});
