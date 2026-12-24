import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SampleRequestsSweep } from '../src/projects/sample-requests.sweep';
import { AccountDeletionService } from '../src/users/account-deletion.service';
import { AppConfigService } from '../src/config/app-config.service';
import { MailService } from '../src/mail/mail.service';
import { bearer, createTestApp, type TestApp } from './helpers/app';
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

const DAY = 24 * 60 * 60 * 1000;

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 6): every way a sample request ends deletes that vendor's copy of the
 * delivery address and nothing else, once. With the races between them.
 */
describe('sample requests: how they end (PRO-V1-25)', () => {
  let t: TestApp;
  let w: SampleWorld;
  let a: SampleVendor;
  let b: SampleVendor;
  let cloth = '';
  let floor = '';
  let designer: Designer;
  let projectId = '';
  let mark = '';
  /** The parts under test: vendor A's, and vendor B's that must stay as it is. */
  let mine: { id: string; threadId: string };
  let theirs: { id: string; threadId: string };

  const sweep = () => t.app.get(SampleRequestsSweep);
  const messages = (threadId: string) =>
    t.prisma.message.findMany({ where: { threadId }, orderBy: [{ sentAt: 'asc' }, { id: 'asc' }] });
  const post = (token: string, path: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${API}/${path}`).set(bearer(token)).send(body);
  const inboxItem = async (v: SampleVendor, threadId: string) => {
    const [all, awaiting, priority] = await Promise.all(
      ['all', 'awaiting', 'priority'].map((f) => w.overview(v, f)),
    );
    const context = (
      await t
        .http()
        .get(`${API}/vendor/inquiries/${threadId}/context`)
        .set(bearer(v.token))
        .expect(200)
    ).body;
    const item = all!.items.find((x) => x.id === threadId)!;
    return {
      item: [item.awaitingReply, item.priority],
      filters: [awaiting!, priority!].map((r) => r.items.some((x) => x.id === threadId)),
      metrics: [all!.metrics.awaiting, all!.metrics.priority],
      context: context.thread.awaitingReply as boolean,
    };
  };
  /** The part under test ended this way, its address is gone, and the other vendor's part is untouched. */
  async function expectEnded(outcome: string, othersOpen = true) {
    const one = await w.stored(mine.threadId);
    expect(one).toMatchObject({ outcome, address: null, counter: [outcome] });
    expect(one.closedAt).toBeInstanceOf(Date);
    if (!othersOpen) return;
    const two = await w.stored(theirs.threadId);
    expect(two).toMatchObject({ outcome: null, closedAt: null, counter: [null] });
    expect(two.address).not.toBeNull();
    await w.address(b.token, theirs.threadId).expect(200);
    expect((await w.address(a.token, mine.threadId).expect(404)).body.code).toBe(
      'SAMPLE_ADDRESS_GONE',
    );
    expect((await w.thread(a.token, mine.threadId)).sample).toMatchObject({
      outcome,
      hasAddress: false,
    });
  }

  beforeAll(async () => {
    t = await createTestApp();
    w = new SampleWorld(t);
    await w.start(2);
    [a, b] = w.vendors as [SampleVendor, SampleVendor];
    cloth = await w.product(a, 'Kumaş');
    floor = await w.surface(b, 'Parke');
  });
  beforeEach(async () => {
    designer = await w.designer();
    projectId = await w.project(designer);
    mark = newMark();
    const sent = await w.send(designer, projectId, [{ productId: cloth }, { productId: floor }], {
      address: markedAddress(mark),
    });
    mine = sent.parts.find((p) => p.vendorName === a.name)!;
    theirs = sent.parts.find((p) => p.vendorName === b.name)!;
  });
  afterAll(async () => {
    if (!t) return;
    await w.stop();
    await t.close();
  });

  describe('by a person', () => {
    it.each([
      ['SENT', 'Numuneler gönderildi.'],
      ['DECLINED', 'Bu numuneleri gönderemiyoruz.'],
    ])('the vendor says %s: message, mail, the conversation stays open', async (outcome, text) => {
      const mails = t.mail.sent.length;
      const res = await w.close(a.token, mine.threadId, outcome).expect(200);
      expect(res.body).toMatchObject({ outcome, hasAddress: false });
      await expectEnded(outcome);
      const all = await messages(mine.threadId);
      expect(all).toHaveLength(2);
      expect(all[1]).toMatchObject({ senderId: a.userId, body: text });
      const thread = await t.prisma.inquiryThread.findUniqueOrThrow({
        where: { id: mine.threadId },
      });
      expect(thread.status).toBe('OPEN');
      expect(all[1]!.sentAt).toEqual((await w.stored(mine.threadId)).closedAt);
      expect(thread.lastMessageAt).toEqual(all[1]!.sentAt);
      await vi.waitFor(() =>
        expect(t.mail.sent.slice(mails).filter((m) => m.to === designer.email)).toHaveLength(1),
      );
      expect(JSON.stringify(t.mail.sent.slice(mails))).not.toContain(mark);
      // Once is once: no second outcome, and the conversation itself can still be closed.
      expect((await w.close(a.token, mine.threadId, 'DECLINED').expect(409)).body.code).toBe(
        'SAMPLE_REQUEST_CLOSED',
      );
      expect((await w.cancel(designer, projectId, mine.id).expect(409)).body.code).toBe(
        'SAMPLE_REQUEST_CLOSED',
      );
      await post(a.token, `vendor/inquiries/${mine.threadId}/close`).expect(200);
      await expectEnded(outcome);
      expect(await messages(mine.threadId)).toHaveLength(2);
    });

    it('the vendor may say only SENT or DECLINED, and only in a sample conversation', async () => {
      for (const outcome of ['CANCELLED', 'EXPIRED', '', null])
        await w.close(a.token, mine.threadId, outcome as string).expect(400);
      const plain = (
        await post(designer.token, 'inquiries', { vendorId: a.id, body: 'Merhaba' }).expect(201)
      ).body.thread;
      expect(plain.sampleRequest).toBe(false);
      expect((await w.close(a.token, plain.id, 'SENT').expect(404)).body.code).toBe('NOT_FOUND');
      expect((await w.address(a.token, plain.id).expect(404)).body.code).toBe('NOT_FOUND');
      expect((await w.thread(a.token, plain.id)).sample).toBeNull();
    });

    it('the designer cancels one vendor: message and mail to that vendor only', async () => {
      const mails = t.mail.sent.length;
      const res = await w.cancel(designer, projectId, mine.id).expect(200);
      expect(res.body.parts.find((p: { id: string }) => p.id === mine.id)).toMatchObject({
        outcome: 'CANCELLED',
      });
      await expectEnded('CANCELLED');
      const all = await messages(mine.threadId);
      expect(all.at(-1)).toMatchObject({
        senderId: designer.id,
        body: 'Numune talebini iptal ettim.',
      });
      expect(await messages(theirs.threadId)).toHaveLength(1);
      await vi.waitFor(() => expect(t.mail.sent.slice(mails).map((m) => m.to)).toEqual([a.email]));
      expect((await w.cancel(designer, projectId, mine.id).expect(409)).body.code).toBe(
        'SAMPLE_REQUEST_CLOSED',
      );
      expect((await w.close(a.token, mine.threadId, 'SENT').expect(409)).body.code).toBe(
        'SAMPLE_REQUEST_CLOSED',
      );
    });

    it('the vendor closes the conversation: VENDOR_CLOSED, and reopening brings nothing back', async () => {
      await post(a.token, `vendor/inquiries/${mine.threadId}/close`).expect(200);
      await expectEnded('VENDOR_CLOSED');
      await post(a.token, `vendor/inquiries/${mine.threadId}/reopen`).expect(200);
      await expectEnded('VENDOR_CLOSED');
      expect(await messages(mine.threadId)).toHaveLength(1);
    });

    it('the designer blocks the store: CANCELLED without a message, and unblocking brings nothing back', async () => {
      const mails = t.mail.sent.length;
      await post(designer.token, `inquiries/${mine.threadId}/block`).expect(200);
      await expectEnded('CANCELLED');
      await post(designer.token, `inquiries/${mine.threadId}/unblock`).expect(200);
      await expectEnded('CANCELLED');
      await post(designer.token, `inquiries/${mine.threadId}/block`).expect(200); // again, on a closed request
      expect(await messages(mine.threadId)).toHaveLength(1);
      expect(t.mail.sent).toHaveLength(mails);
    });

    it('the request of a suspended vendor can be cancelled; nobody may write there, so there is no message', async () => {
      await post(w.admin, `admin/vendors/${a.id}/suspend`, { reason: 'Deneme' }).expect(201);
      try {
        await w.cancel(designer, projectId, mine.id).expect(200);
        expect(await w.stored(mine.threadId)).toMatchObject({
          outcome: 'CANCELLED',
          address: null,
        });
        expect(await messages(mine.threadId)).toHaveLength(1);
      } finally {
        await post(w.admin, `admin/vendors/${a.id}/reinstate`, { reason: 'Bitti' }).expect(201);
      }
    });

    it('an error while the request closes leaves the conversation as it was', async () => {
      await t.prisma.$executeRawUnsafe(
        `CREATE FUNCTION test_sample_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced'; END $$`,
      );
      await t.prisma.$executeRawUnsafe(
        `CREATE TRIGGER test_sample_refuse BEFORE DELETE ON sample_request_addresses FOR EACH ROW EXECUTE FUNCTION test_sample_refuse()`,
      );
      try {
        await post(a.token, `vendor/inquiries/${mine.threadId}/close`).expect(500);
        await post(designer.token, `inquiries/${mine.threadId}/block`).expect(500);
        await w.close(a.token, mine.threadId, 'SENT').expect(500);
        await t
          .http()
          .delete(`${API}/projects/${projectId}`)
          .set(bearer(designer.token))
          .expect(500);
      } finally {
        await t.prisma.$executeRawUnsafe('DROP FUNCTION test_sample_refuse() CASCADE');
      }
      expect(
        await t.prisma.inquiryThread.findUniqueOrThrow({ where: { id: mine.threadId } }),
      ).toMatchObject({
        status: 'OPEN',
        blockedByUserAt: null,
      });
      expect(await w.stored(mine.threadId)).toMatchObject({ outcome: null, counter: [null] });
      expect(await messages(mine.threadId)).toHaveLength(1);
      await w.address(a.token, mine.threadId).expect(200);
      await t.http().get(`${API}/projects/${projectId}`).set(bearer(designer.token)).expect(200);
    });
  });

  describe('asking again afterwards', () => {
    const again = async () =>
      (await w.post(designer, projectId, w.body([{ productId: cloth }]))).status;
    const end: Record<string, () => Promise<unknown>> = {
      DECLINED: async () => w.close(a.token, mine.threadId, 'DECLINED').expect(200),
      VENDOR_CLOSED: async () =>
        post(a.token, `vendor/inquiries/${mine.threadId}/close`).expect(200),
      CANCELLED: async () => w.cancel(designer, projectId, mine.id).expect(200),
      RESTRICTED: async () => {
        await t.prisma.inquiryThread.update({
          where: { id: mine.threadId },
          data: { restrictedAt: new Date() },
        });
        await sweep().runOnce();
      },
      EXPIRED: async () => {
        await t.prisma.sampleRequestPart.update({
          where: { id: mine.id },
          data: { expiresAt: new Date(Date.now() - 1000) },
        });
        await sweep().runOnce();
      },
    };
    it.each(Object.keys(end))(
      'after %s the same sample can be asked for at once',
      async (outcome) => {
        expect(await again()).toBe(409); // open
        await end[outcome]!();
        expect((await w.stored(mine.threadId)).outcome).toBe(outcome);
        expect(await again()).toBe(201);
        // A new count: the first row keeps its outcome.
        expect((await w.stored(mine.threadId)).counter).toEqual([outcome]);
      },
    );

    it('after SENT not for 30 days, then yes', async () => {
      await w.close(a.token, mine.threadId, 'SENT').expect(200);
      const back = (days: number) =>
        t.prisma.sampleRequestPart.update({
          where: { id: mine.id },
          data: { closedAt: new Date(Date.now() - days * DAY) },
        });
      expect(await again()).toBe(409);
      await back(29.99);
      expect(await again()).toBe(409);
      await back(30.01);
      expect(await again()).toBe(201);
    });
  });

  describe('by the hourly job', () => {
    it('after 90 days, not after 89: EXPIRED, with the flag off as well', async () => {
      const part = await t.prisma.sampleRequestPart.findUniqueOrThrow({
        where: { id: mine.id },
        include: { request: true },
      });
      expect(part.expiresAt.getTime() - part.request.createdAt.getTime()).toBe(90 * DAY);
      // Only this request may be old: the job looks at every part in the database.
      await t.prisma.sampleRequestPart.updateMany({
        where: { id: { not: mine.id }, closedAt: null },
        data: { expiresAt: new Date(Date.now() + 365 * DAY) },
      });
      const at = (days: number) => new Date(part.request.createdAt.getTime() + days * DAY);
      await sweep().runOnce(at(89));
      expect((await w.stored(mine.threadId)).outcome).toBeNull();

      const config = t.app.get(AppConfigService);
      const real = config.get.bind(config);
      const spy = vi
        .spyOn(config, 'get')
        .mockImplementation(((k: string) =>
          k === 'SAMPLE_REQUESTS_ENABLED' ? false : real(k as never)) as never);
      await sweep().runOnce(at(90));
      spy.mockRestore();
      await expectEnded('EXPIRED');
      expect(await messages(mine.threadId)).toHaveLength(1);
    });

    it('the address is refused from the deadline on, before the job runs', async () => {
      await t.prisma.sampleRequestPart.update({
        where: { id: mine.id },
        data: { expiresAt: new Date(Date.now() - 1) },
      });
      expect((await w.address(a.token, mine.threadId).expect(404)).body.code).toBe(
        'SAMPLE_ADDRESS_GONE',
      );
      expect((await w.thread(a.token, mine.threadId)).sample.hasAddress).toBe(false);
    });

    it('the mark of a block alone hides the address, whatever closes the request', async () => {
      const blocked = (at: Date | null) =>
        t.prisma.inquiryThread.update({
          where: { id: mine.threadId },
          data: { blockedByUserAt: at },
        });
      await blocked(new Date());
      expect((await w.stored(mine.threadId)).outcome).toBeNull(); // still open, with its address
      expect((await w.address(a.token, mine.threadId).expect(404)).body.code).toBe(
        'SAMPLE_ADDRESS_GONE',
      );
      expect((await w.thread(a.token, mine.threadId)).sample.hasAddress).toBe(false);
      await blocked(null);
      await w.address(a.token, mine.threadId).expect(200);
    });

    it('a restricted conversation hides the address at once and closes with the next run: RESTRICTED', async () => {
      const report = (
        await post(a.token, `inquiries/${mine.threadId}/report`, {
          reason: 'PERSONAL_DATA',
        }).expect(201)
      ).body;
      await post(w.admin, `admin/message-reports/${report.id}/decide`, {
        decision: 'RESTRICT',
        reasonCode: 'PERSONAL_DATA',
        note: 'Deneme',
      }).expect(201);
      expect((await w.address(a.token, mine.threadId).expect(404)).body.code).toBe(
        'SAMPLE_ADDRESS_GONE',
      );
      expect((await w.stored(mine.threadId)).outcome).toBeNull();
      await sweep().runOnce();
      await expectEnded('RESTRICTED');
      expect(await messages(mine.threadId)).toHaveLength(1);
    });

    it('a restricted sample conversation waits for no answer, before and after it closes', async () => {
      expect((await inboxItem(a, mine.threadId)).item[0]).toBe(true);
      await t.prisma.inquiryThread.update({
        where: { id: mine.threadId },
        data: { restrictedAt: new Date(), lastMessageAt: new Date(Date.now() - 3 * DAY) },
      });
      const quiet = { item: [false, false], filters: [false, false], context: false };
      expect(await inboxItem(a, mine.threadId)).toMatchObject(quiet);
      await sweep().runOnce(new Date());
      expect(await inboxItem(a, mine.threadId)).toMatchObject(quiet);
    });

    it('a part without its address row still ends, and an address left on a closed part goes', async () => {
      await t.prisma.sampleRequestAddress.delete({ where: { partId: mine.id } });
      expect((await w.thread(a.token, mine.threadId)).sample).toMatchObject({
        outcome: null,
        hasAddress: false,
      });
      expect((await w.address(a.token, mine.threadId).expect(404)).body.code).toBe(
        'SAMPLE_ADDRESS_GONE',
      );
      await t.prisma.sampleRequestPart.update({
        where: { id: mine.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await sweep().runOnce();
      expect(await w.stored(mine.threadId)).toMatchObject({
        outcome: 'EXPIRED',
        counter: ['EXPIRED'],
      });
      // As after a restore: the row is back although the request is closed.
      await t.prisma
        .$executeRaw`INSERT INTO sample_request_addresses (part_id, recipient_name, address_line, district, city) VALUES (${mine.id}, 'x', 'x', 'x', 'x')`;
      expect((await w.address(a.token, mine.threadId).expect(404)).body.code).toBe(
        'SAMPLE_ADDRESS_GONE',
      );
      await sweep().runOnce();
      expect((await w.stored(mine.threadId)).address).toBeNull();
      expect((await w.stored(theirs.threadId)).address).not.toBeNull();
    });
  });

  describe('by deleting', () => {
    it('the project: every open part CANCELLED with a message; closed parts, conversations and the count stay', async () => {
      await w.close(b.token, theirs.threadId, 'SENT').expect(200);
      const mails = t.mail.sent.length;
      const events = await t.prisma.vendorSampleEvent.count({
        where: { vendorId: { in: [a.id, b.id] } },
      });
      await t.http().delete(`${API}/projects/${projectId}`).set(bearer(designer.token)).expect(204);
      expect(await w.stored(mine.threadId)).toMatchObject({
        outcome: 'CANCELLED',
        address: null,
        counter: ['CANCELLED'],
      });
      expect(await w.stored(theirs.threadId)).toMatchObject({
        outcome: 'SENT',
        address: null,
        counter: ['SENT'],
      });
      expect((await messages(mine.threadId)).at(-1)!.body).toBe('Numune talebini iptal ettim.');
      expect((await messages(theirs.threadId)).at(-1)!.body).toBe('Numuneler gönderildi.');
      await vi.waitFor(() => expect(t.mail.sent.slice(mails).map((m) => m.to)).toEqual([a.email]));
      expect(
        await t.prisma.vendorSampleEvent.count({ where: { vendorId: { in: [a.id, b.id] } } }),
      ).toBe(events);
      expect(
        await t.prisma.sampleRequest.count({
          where: { createdById: designer.id, projectId: null },
        }),
      ).toBe(1);
      expect(await tablesHolding(t, mark)).toEqual([]);
      await t.http().delete(`${API}/projects/${projectId}`).set(bearer(designer.token)).expect(404);
    });

    it('the account: CANCELLED without a message, the request rows go, the count stays', async () => {
      const rows = await t.prisma.sampleRequestItem.findMany({
        where: { partId: { in: [mine.id, theirs.id] } },
      });
      const mails = t.mail.sent.length;
      await t
        .http()
        .post(`${API}/users/me/delete`)
        .set(bearer(designer.token))
        .send({ password: designer.password })
        .expect(202);
      expect(await t.prisma.sampleRequest.count({ where: { createdById: designer.id } })).toBe(0);
      const events = await t.prisma.vendorSampleEvent.findMany({
        where: { itemId: { in: rows.map((r) => r.id) } },
      });
      expect(events.map((e) => e.outcome)).toEqual(['CANCELLED', 'CANCELLED']);
      expect(await tablesHolding(t, mark)).toEqual([]);
      for (const p of [mine, theirs]) {
        const all = await messages(p.threadId);
        expect(all.map((m) => m.body)).toEqual(['']);
      }
      expect(t.mail.sent.slice(mails).filter((m) => [a.email, b.email].includes(m.to))).toEqual([]);
      expect((await w.thread(a.token, mine.threadId)).sample).toBeNull();
    });

    it('the account: its sample conversations wait for no answer, finished or not', async () => {
      await w.close(a.token, mine.threadId, 'SENT').expect(200);
      await post(designer.token, `inquiries/${mine.threadId}/messages`, { body: 'Teşekkürler' });
      const before = await inboxItem(a, mine.threadId);
      expect(before.item[0]).toBe(true);
      await post(designer.token, 'users/me/delete', { password: designer.password }).expect(202);
      const old = new Date(Date.now() - 3 * DAY);
      await t.prisma.inquiryThread.updateMany({
        where: { id: { in: [mine.threadId, theirs.threadId] } },
        data: { lastMessageAt: old },
      });
      for (const [v, id] of [
        [a, mine.threadId],
        [b, theirs.threadId],
      ] as const)
        expect(await inboxItem(v, id)).toMatchObject({
          item: [false, false],
          filters: [false, false],
          context: false,
        });
    });

    it('the account: a request sent while it is being deleted leaves no text either', async () => {
      const mail = t.app.get(MailService);
      let late!: { status: number; body: { parts: { threadId: string }[] } };
      // The farewell mail goes out between the two steps that clear the account.
      vi.spyOn(mail, 'sendAccountDeleted').mockImplementationOnce(async () => {
        const p = await w.project(designer);
        late = await w.post(designer, p, w.body([{ productId: await w.product(a, 'Son dakika') }]));
      });
      await post(designer.token, 'users/me/delete', { password: designer.password }).expect(202);
      expect(late.status).toBe(201);
      const { threadId } = late.body.parts[0]!;
      expect((await messages(threadId)).map((m) => m.body)).toEqual(['']);
      expect(
        await t.prisma.inquiryThread.findUniqueOrThrow({ where: { id: threadId } }),
      ).toMatchObject({ restrictedAt: expect.any(Date) });
      expect(await t.prisma.sampleRequest.count({ where: { createdById: designer.id } })).toBe(0);
    });
  });

  describe('a finished request does not wait for the vendor', () => {
    const old = async (threadId: string) => {
      await t.prisma
        .$executeRaw`UPDATE messages SET sent_at = sent_at - interval '3 days' WHERE thread_id = ${threadId}`;
      await t.prisma
        .$executeRaw`UPDATE inquiry_threads SET last_message_at = last_message_at - interval '3 days' WHERE id = ${threadId}`;
      await t.prisma
        .$executeRaw`UPDATE sample_request_parts SET closed_at = closed_at - interval '3 days' WHERE thread_id = ${threadId}`;
    };
    it('while open it waits, and after a day it has priority', async () => {
      const before = await inboxItem(a, mine.threadId);
      expect(before).toMatchObject({ item: [true, false], filters: [true, false], context: true });
      await old(mine.threadId);
      const after = await inboxItem(a, mine.threadId);
      expect(after).toMatchObject({ item: [true, true], filters: [true, true], context: true });
      expect(after.metrics).toEqual([before.metrics[0], before.metrics[1]! + 1]);
    });
    it.each([
      ['a cancel', () => w.cancel(designer, projectId, mine.id).expect(200)],
      [
        'an expiry',
        async () => {
          await t.prisma.sampleRequestPart.update({
            where: { id: mine.id },
            data: { expiresAt: new Date(Date.now() - 1000) },
          });
          await sweep().runOnce();
        },
      ],
      ['the vendor’s answer', () => w.close(a.token, mine.threadId, 'SENT').expect(200)],
    ] as [string, () => Promise<unknown>][])(
      'after %s it neither waits nor gets priority, also days later; a new customer message makes it wait again',
      async (_n, finish) => {
        const before = await inboxItem(a, mine.threadId);
        await finish();
        const done = { item: [false, false], filters: [false, false], context: false };
        const after = await inboxItem(a, mine.threadId);
        expect(after).toMatchObject(done);
        expect(after.metrics).toEqual([before.metrics[0]! - 1, before.metrics[1]]);
        await old(mine.threadId);
        expect(await inboxItem(a, mine.threadId)).toMatchObject(done);
        await post(designer.token, `inquiries/${mine.threadId}/messages`, {
          body: 'Bir sorum var.',
        }).expect(201);
        expect(await inboxItem(a, mine.threadId)).toMatchObject({
          item: [true, false],
          filters: [true, false],
          context: true,
        });
      },
    );
    it('the vendor still notices a cancel: unread, last message from the customer', async () => {
      await post(a.token, 'vendor/inquiries/read-all').expect(200);
      await w.cancel(designer, projectId, mine.id).expect(200);
      const item = (await w.overview(a, 'unread')).items.find(
        (x) => x.id === mine.threadId,
      ) as unknown as {
        unreadCount: number;
        lastMessage: { fromCustomer: boolean };
      };
      expect(item).toMatchObject({ unreadCount: 1, lastMessage: { fromCustomer: true } });
    });
  });

  describe('at the same moment', () => {
    it('the vendor’s outcome and the designer’s cancel: exactly one counts', async () => {
      for (let i = 0; i < 6; i++) {
        const cloth2 = await w.product(a, `Yarış ${i}`);
        const d = await w.designer();
        const p = await w.project(d);
        const part = (await w.send(d, p, [{ productId: cloth2 }])).parts[0]!;
        const [vendor, customer] = await Promise.all([
          w.close(a.token, part.threadId, 'SENT'),
          w.cancel(d, p, part.id),
        ]);
        expect([vendor.status, customer.status].sort()).toEqual([200, 409]);
        const outcome = vendor.status === 200 ? 'SENT' : 'CANCELLED';
        expect(await w.stored(part.threadId)).toMatchObject({
          outcome,
          address: null,
          counter: [outcome],
        });
        expect(await messages(part.threadId)).toHaveLength(2);
      }
    });

    it('two explicit closes: one 409', async () => {
      const res = await Promise.all([
        w.close(a.token, mine.threadId, 'SENT'),
        w.close(a.token, mine.threadId, 'DECLINED'),
      ]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await messages(mine.threadId)).toHaveLength(2);
    });

    it('a close and reads of the address: each read is the whole address or none, and none after the close', async () => {
      const reads = Promise.all(
        Array.from({ length: 12 }, async (_, i) => {
          await new Promise((r) => setTimeout(r, i * 3));
          return w.address(a.token, mine.threadId);
        }),
      );
      await new Promise((r) => setTimeout(r, 12));
      await w.close(a.token, mine.threadId, 'SENT').expect(200);
      await w.address(a.token, mine.threadId).expect(404);
      for (const r of await reads) {
        if (r.status === 200) expect(r.body).toMatchObject(markedAddress(mark));
        else expect(r.body.code).toBe('SAMPLE_ADDRESS_GONE');
      }
    });

    /** Holds the row lock both sides need, starts both, then lets go: they really meet. */
    const collide = async <A, B>(
      lock: string,
      id: string,
      first: () => PromiseLike<A>,
      second: () => PromiseLike<B>,
    ) => {
      let one!: Promise<A>;
      let two!: Promise<B>;
      await t.prisma.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(`SELECT 1 FROM ${lock} WHERE id = $1 FOR UPDATE`, id);
        one = Promise.resolve(first());
        await new Promise((r) => setTimeout(r, 120));
        two = Promise.resolve(second());
        await new Promise((r) => setTimeout(r, 120));
      });
      return [await one, await two] as const;
    };
    it('two sends from two projects of one person: the second sees the first', async () => {
      const d = await w.designer();
      const [p, q] = [await w.project(d), await w.project(d)];
      const send = (project: string) => () =>
        w.post(d, project, w.body([{ productId: cloth }])).then((r) => r);
      // The vendor's row holds the first send back AFTER its check, at the new conversation. Only the lock on the person makes the second wait.
      const [one, two] = await collide('vendor_profiles', a.id, send(p), send(q));
      expect([one.status, two.status]).toEqual([201, 409]);
      expect(two.body.details.refused[0].reason).toBe('ALREADY_REQUESTED');
      expect(await t.prisma.sampleRequest.count({ where: { createdById: d.id } })).toBe(1);
    });

    it('a message being written while the request closes: the close comes after it', async () => {
      let closing!: Promise<{ status: number }>;
      let writtenAt!: Date;
      await t.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM inquiry_threads WHERE id = ${mine.threadId} FOR NO KEY UPDATE`;
        closing = Promise.resolve(w.close(a.token, mine.threadId, 'SENT').then((r) => r));
        await new Promise((r) => setTimeout(r, 200));
        writtenAt = new Date();
        await tx.message.create({
          data: {
            threadId: mine.threadId,
            senderId: designer.id,
            body: 'Bekliyorum',
            sentAt: writtenAt,
          },
        });
        await tx.inquiryThread.update({
          where: { id: mine.threadId },
          data: { lastMessageAt: writtenAt },
        });
      });
      expect((await closing).status).toBe(200);
      const { closedAt } = await w.stored(mine.threadId);
      expect(closedAt!.getTime()).toBeGreaterThanOrEqual(writtenAt.getTime());
      const thread = await t.prisma.inquiryThread.findUniqueOrThrow({
        where: { id: mine.threadId },
      });
      expect(thread.lastMessageAt).toEqual(closedAt);
    });

    const openWithoutProject = (userId: string) =>
      t.prisma.sampleRequestPart.count({
        where: { closedAt: null, request: { createdById: userId, projectId: null } },
      });
    const addressesOf = (userId: string) =>
      t.prisma.sampleRequestAddress.count({
        where: { part: { request: { createdById: userId } } },
      });

    it.each(['the send first', 'the deletion first'])(
      'a send and the deletion of its project (%s): no open part without a project',
      async (order) => {
        const d = await w.designer();
        const p = await w.project(d);
        const send = () => w.post(d, p, w.body([{ productId: cloth }])).then((r) => r);
        const remove = () =>
          t
            .http()
            .delete(`${API}/projects/${p}`)
            .set(bearer(d.token))
            .then((r) => r);
        const [x, y] = await (order === 'the send first'
          ? collide('projects', p, send, remove)
          : collide('projects', p, remove, send));
        const [sent, removed] = order === 'the send first' ? [x, y] : [y, x];
        expect(removed.status).toBe(204);
        expect([201, 404]).toContain(sent.status);
        expect(await openWithoutProject(d.id)).toBe(0);
        expect(await addressesOf(d.id)).toBe(0);
        if (sent.status === 201) {
          const [part] = await t.prisma.sampleRequestPart.findMany({
            where: { request: { createdById: d.id } },
          });
          expect(part!.outcome).toBe('CANCELLED');
        }
      },
    );

    it.each(['the send first', 'the deletion first'])(
      'a send and the deletion of the account (%s): nothing stays',
      async (order) => {
        const d = await w.designer();
        const p = await w.project(d);
        const send = () => w.post(d, p, w.body([{ productId: cloth }])).then((r) => r);
        const remove = () => t.app.get(AccountDeletionService).request(d.id, d.password);
        const [x, y] = await (order === 'the send first'
          ? collide('users', d.id, send, remove)
          : collide('users', d.id, remove, send));
        const sent = (order === 'the send first' ? x : y) as { status: number };
        expect([201, 401, 403, 404]).toContain(sent.status);
        expect(await addressesOf(d.id)).toBe(0);
        expect(await t.prisma.sampleRequest.count({ where: { createdById: d.id } })).toBe(0);
      },
    );
  });
});
