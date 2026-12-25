import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileBucket, type Prisma } from '../src/generated/prisma/client';
import { addPendingFileDeletions, FILE_KINDS, type FileKind } from '../src/projects/pending-file-deletions';
import { PendingFileDeletionsService } from '../src/projects/pending-file-deletions.service';
import { PresentationViews, presentationPrefix, presentationTag } from '../src/projects/presentation.views';
import { MAX_PRESENTATIONS } from '../src/projects/presentations.service';
import { ProfessionalService } from '../src/professional/professional.service';
import { PrivateStorageService } from '../src/storage/private-storage.service';
import { StorageService } from '../src/storage/storage.service';
import { newVendorFileKey, parseVendorFileKey } from '../src/storage/vendor-files';
import { AccountDeletionService } from '../src/users/account-deletion.service';
import { adminToken, assignPlan, bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.EXTERNAL_PRODUCTS_ENABLED = 'true';
});

/** docs/tasks/pro/PRO-PENDING-FILE-DELETIONS.md: files that a deletion could not remove are recorded, and the daily job deletes them. */
describe('pending file deletions', () => {
  let t: TestApp;
  let storage: StorageService;
  let priv: PrivateStorageService;
  let files: PendingFileDeletionsService;
  let deletion: AccountDeletionService;
  let photo: Buffer;
  const api = '/api/v1';
  const HOUR = 3_600_000;
  const users: string[] = [];
  const { PUBLIC, PRIVATE } = FileBucket;
  const SVG = '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297"><path d="M10 10H400V280H10Z"/></svg>';

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(): Promise<User> {
    const u = await registerUser(t, { name: 'Tasarımcı Test' });
    await assignPlan(t, u.accessToken, 'user_pro_monthly');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  const project = async (u: User) => ((await t.http().post(`${api}/projects`).set(as(u)).send({ name: 'Çankaya daire' }).expect(201)).body as { id: string }).id;
  const base = (projectId: string) => `${api}/projects/${projectId}/external-products`;
  const product = async (u: User, projectId: string) =>
    ((await t.http().post(base(projectId)).set(as(u)).send({ name: 'Kadife koltuk', width: 2, depth: 1, height: 0.8 }).expect(201)).body as { id: string }).id;
  const upload = (u: User, projectId: string, id: string) =>
    t.http().put(`${base(projectId)}/${id}/photo`).set(as(u)).attach('photo', photo, { filename: 'p.png', contentType: 'image/png' });
  const photoKey = async (id: string) => (await t.prisma.externalProduct.findUniqueOrThrow({ where: { id } })).photoKey;
  /** A project with one product that has a photo. */
  async function withPhoto(u: User) {
    const projectId = await project(u);
    const id = await product(u, projectId);
    await upload(u, projectId, id).expect(200);
    return { projectId, id, key: (await photoKey(id))! };
  }
  /** A project with a linked home and a design set, ready to be published. */
  async function withSet(u: User) {
    const { projectId, setId } = await withRoom(u);
    return { projectId, setId };
  }
  async function withRoom(u: User) {
    const home = (await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send({
      captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0,
    }).expect(201)).body as { homeId: string; room: { id: string } };
    const projectId = await project(u);
    await t.http().put(`${api}/projects/${projectId}/homes/${home.homeId}`).set(as(u)).expect(200);
    const set = (await t.http().post(`${api}/homes/${home.homeId}/designs`).set(as(u)).send({ name: 'Konsept 1' }).expect(201)).body as { id: string };
    return { projectId, setId: set.id, roomId: home.room.id };
  }
  /** The same with one off-platform product in the design, which has a photo: a publish copies it to `product-1.webp`. */
  async function withProductInSet(u: User) {
    const { roomId, ...s } = await withRoom(u);
    const member = (await t.http().put(`${api}/home-designs/${s.setId}/members/${roomId}`).set(as(u)).expect(200)).body as { designId: string };
    const id = await product(u, s.projectId);
    await upload(u, s.projectId, id).expect(200);
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: member.designId } });
    const item = {
      id: 'a', productId: `external:${id}`, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
      external: { kind: 'GENERAL', width: 2, depth: 1, height: 0.8 },
    };
    await t.prisma.design.update({ where: { id: member.designId }, data: { scene: { ...(row.scene as object), items: [item] } as Prisma.InputJsonValue } });
    return { ...s, id, key: (await photoKey(id))! };
  }
  const publish = (u: User, s: { projectId: string; setId: string }) =>
    t.http().post(`${api}/projects/${s.projectId}/presentations`).set(as(u))
      .field('meta', JSON.stringify({ homeDesignId: s.setId, title: 'Sunum', planLevels: ['Zemin kat'] }))
      .attach('renders', photo, { filename: 'r.png', contentType: 'image/png' })
      .attach('plans', Buffer.from(SVG), { filename: 'plan.svg', contentType: 'image/svg+xml' });

  const inStorage = async (u: User) => (await storage.listKeys(presentationPrefix(u.id))).sort();
  const records = async (u: User) =>
    (await t.prisma.pendingFileDeletion.findMany({ where: { target: { startsWith: presentationPrefix(u.id) } } })).map((r) => r.target).sort(); // here, not by the database's collation
  /** The calls of a storage method about these keys or folders. The job handles the whole table, so a test looks only at what is its own. */
  const about = (spy: { mock: { calls: unknown[][] } }, ...targets: string[]) => spy.mock.calls.map(([key]) => key as string).filter((key) => targets.some((target) => key.startsWith(target)));
  /** The daily job, two hours from now: what was recorded in the test is due. */
  const job = () => files.finish(new Date(Date.now() + 2 * HOUR));
  /** Storage does not list or delete the files of this account; everything else works. */
  function storageDownFor(u: User) {
    const [list, remove] = [storage.listKeys.bind(storage), storage.deleteStrict.bind(storage)];
    const check = (key: string, says = '') => {
      if (key.startsWith(presentationPrefix(u.id))) throw new Error(`asset bucket down${says}`);
    };
    const spies = [
      vi.spyOn(storage, 'listKeys').mockImplementation(async (prefix) => (check(prefix), list(prefix))),
      vi.spyOn(storage, 'deleteStrict').mockImplementation(async (key) => (check(key, ` for ${key}`), remove(key))),
    ];
    return () => spies.forEach((s) => s.mockRestore());
  }
  async function whileDown<T>(u: User, run: () => Promise<T>): Promise<T> {
    const up = storageDownFor(u);
    try {
      return await run();
    } finally {
      up();
    }
  }
  /** The `put` of the key that ends in `ending` is answered by `then`, which gets the real one. */
  function onPut(ending: string, then: (real: () => Promise<string>, key: string) => Promise<string>) {
    const real = storage.put.bind(storage);
    const spy = vi.spyOn(storage, 'put').mockImplementation(async (...args) => (args[0].endsWith(ending) ? then(() => real(...args), args[0]) : real(...args)));
    return spy;
  }

  // ── GENEL-21: a professional's documents, in the private bucket ──
  const PDF = Buffer.from('%PDF-1.4\n% professional proof\n');
  const professional = `${api}/users/me/professional`;
  const documentKey = (userId: string, time: string = Date.now().toString(36)) => `professionals/${userId}/documents/${time}-${randomUUID().replace(/-/g, '').slice(0, 12)}.pdf`;
  const apply = (u: User) => t.http().put(professional).set(as(u)).send({ title: 'INTERIOR_ARCHITECT', registrationNo: 'IMO-1' });
  const addDocument = (u: User) => t.http().post(`${professional}/documents`).set(as(u)).attach('file', PDF, 'diploma.pdf');
  /** Somebody who applied with `n` documents. */
  async function applicant(n: number): Promise<User> {
    const u = await user();
    await t.prisma.user.update({ where: { id: u.id }, data: { emailVerified: true } });
    await apply(u).expect(200);
    for (let i = 0; i < n; i++) await addDocument(u).expect(201);
    expect(await documents(u)).toHaveLength(n);
    return u;
  }
  const documents = async (u: { id: string }) => (await priv.list(`professionals/${u.id}/`)).sort();
  const documentRows = (u: User) => t.prisma.professionalDocument.findMany({ where: { userId: u.id }, orderBy: { key: 'asc' } });
  const documentRecords = async (u: User) =>
    (await t.prisma.pendingFileDeletion.findMany({ where: { bucket: PRIVATE, target: { startsWith: `professionals/${u.id}/` } } })).map((r) => r.target).sort();
  const decide = async (u: User, action: 'approve' | 'reject') => {
    const { updatedAt } = await t.prisma.professionalProfile.findUniqueOrThrow({ where: { userId: u.id } });
    const body = action === 'approve' ? { updatedAt } : { updatedAt, reason: 'Belge okunamıyor', reasonCode: 'DOCUMENTS_INVALID' };
    return t.http().post(`${api}/admin/professionals/${u.id}/${action}`).set(bearer(await adminToken(t))).send(body);
  };
  /** The private bucket does not list or delete the files of this account, and its error text names the key. */
  async function whilePrivateDown<T>(u: User, run: () => Promise<T>): Promise<T> {
    const [list, remove] = [priv.list.bind(priv), priv.delete.bind(priv)];
    const check = (key: string) => {
      if (key.startsWith(`professionals/${u.id}/`)) throw new Error(`private bucket down for ${key}`);
    };
    const spies = [
      vi.spyOn(priv, 'list').mockImplementation(async (prefix, max) => (check(prefix), list(prefix, max))),
      vi.spyOn(priv, 'delete').mockImplementation(async (key) => (check(key), remove(key))),
    ];
    try {
      return await run();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  }

  const said: unknown[] = [];
  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(StorageService);
    priv = t.app.get(PrivateStorageService);
    files = t.app.get(PendingFileDeletionsService);
    deletion = t.app.get(AccountDeletionService);
    photo = await sharp({ create: { width: 50, height: 40, channels: 3, background: '#a08060' } }).png().toBuffer();
  });
  beforeEach(async () => {
    // The test database only: every test starts with an empty table, because the job handles, counts and logs all of it.
    await t.prisma.pendingFileDeletion.deleteMany({});
    said.length = 0;
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void said.push(args));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    const text = JSON.stringify(said, (_k, v: unknown) => (v instanceof Error ? `${v.message} ${v.stack}` : v));
    for (const id of users) expect(text).not.toContain(presentationTag(id));
    for (const word of ['professionals/', 'diploma']) expect(text).not.toContain(word); // GENEL-21: neither key nor name of a document
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.pendingFileDeletion.deleteMany({});
    for (const id of users) for (const key of await storage.listKeys(presentationPrefix(id))) await storage.deleteStrict(key);
    for (const id of users) for (const key of await documents({ id })) await priv.delete(key);
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  describe('storage fails, then works', () => {
    it('a deleted project: the answer is the same, and the job removes its files and nobody else’s', async () => {
      const [u, neighbour] = [await user(), await user()];
      const [gone, kept, theirs] = [await withPhoto(u), await withPhoto(u), await withPhoto(neighbour)];
      await whileDown(u, async () => {
        await t.http().delete(`${api}/projects/${gone.projectId}`).set(as(u)).expect(204);
        expect(await records(u)).toEqual([presentationPrefix(u.id, gone.projectId)]);
        await job(); // still down: the record waits
        expect(await records(u)).toHaveLength(1);
      });
      expect(await inStorage(u)).toEqual([gone.key, kept.key].sort());
      await files.finish(); // not an hour old yet
      expect(await inStorage(u)).toHaveLength(2);
      await job();
      expect([await records(u), await inStorage(u), await inStorage(neighbour)]).toEqual([[], [kept.key], [theirs.key]]);
      await job(); // running it again changes nothing
      expect(await inStorage(u)).toEqual([kept.key]);
    });

    it('a photo that is replaced, removed, or deleted with its product', async () => {
      const u = await user();
      const [replaced, removed, deleted] = [await withPhoto(u), await withPhoto(u), await withPhoto(u)];
      await whileDown(u, async () => {
        await upload(u, replaced.projectId, replaced.id).expect(200);
        await t.http().delete(`${base(removed.projectId)}/${removed.id}/photo`).set(as(u)).expect(204);
        await t.http().delete(`${base(deleted.projectId)}/${deleted.id}`).set(as(u)).expect(204);
      });
      expect(await records(u)).toEqual([replaced.key, removed.key, deleted.key].sort());
      expect(await inStorage(u)).toHaveLength(4);
      await job();
      expect([await records(u), await inStorage(u)]).toEqual([[], [await photoKey(replaced.id)]]);
    });

    it('a publish that fails', async () => {
      const u = await user();
      const s = await withSet(u);
      onPut('plan-1.svg', async () => {
        throw new Error('asset bucket down');
      });
      await whileDown(u, () => publish(u, s).expect(500));
      expect(await records(u)).toEqual([expect.stringMatching(/plan-1\.svg$/), expect.stringMatching(/render-1\.webp$/)]);
      expect(await inStorage(u)).toEqual([expect.stringMatching(/render-1\.webp$/)]);
      await job();
      expect([await records(u), await inStorage(u)]).toEqual([[], []]);
    });
  });

  it('when storage works, a photo leaves no record, and a project leaves its folder for the job', async () => {
    const u = await user();
    const a = await withPhoto(u);
    await upload(u, a.projectId, a.id).expect(200);
    await t.http().delete(`${base(a.projectId)}/${a.id}/photo`).set(as(u)).expect(204);
    await upload(u, a.projectId, a.id).expect(200);
    await t.http().delete(`${base(a.projectId)}/${a.id}`).set(as(u)).expect(204);
    expect([await records(u), await inStorage(u)]).toEqual([[], []]);
    const b = await withPhoto(u);
    await t.http().delete(`${api}/projects/${b.projectId}`).set(as(u)).expect(204);
    expect([await records(u), await inStorage(u)]).toEqual([[presentationPrefix(u.id, b.projectId)], []]);
    await job();
    expect(await records(u)).toEqual([]);
  });

  it('the process stops between the commit and the delete: the job finishes it', async () => {
    const u = await user();
    const [replaced, removed, deleted, whole] = [await withPhoto(u), await withPhoto(u), await withPhoto(u), await withPhoto(u)];
    vi.spyOn(files, 'deleteNow').mockResolvedValue(undefined);
    vi.spyOn(t.app.get(PresentationViews), 'deleteFiles').mockResolvedValue('pending');
    await upload(u, replaced.projectId, replaced.id).expect(200);
    await t.http().delete(`${base(removed.projectId)}/${removed.id}/photo`).set(as(u)).expect(204);
    await t.http().delete(`${base(deleted.projectId)}/${deleted.id}`).set(as(u)).expect(204);
    await t.http().delete(`${api}/projects/${whole.projectId}`).set(as(u)).expect(204);
    vi.restoreAllMocks();
    expect(await inStorage(u)).toHaveLength(5);
    await job();
    expect([await records(u), await inStorage(u)]).toEqual([[], [await photoKey(replaced.id)]]);
  });

  describe('a write that arrives after its request has failed', () => {
    it('the photo', async () => {
      const u = await user();
      const s = await withPhoto(u);
      let arrives: () => Promise<string> = async () => '';
      onPut('.webp', async (real) => {
        arrives = real;
        throw new Error('timed out');
      });
      const deleted = vi.spyOn(storage, 'deleteStrict');
      await upload(u, s.projectId, s.id).expect(500);
      expect(deleted).toHaveBeenCalledTimes(1);
      await arrives();
      expect(await inStorage(u)).toHaveLength(2);
      expect(await records(u)).toHaveLength(1);
      await job();
      expect([await records(u), await inStorage(u), await photoKey(s.id)]).toEqual([[], [s.key], s.key]);
    });

    it('a file of a publish', async () => {
      const u = await user();
      const s = await withSet(u);
      let arrives: () => Promise<string> = async () => '';
      onPut('plan-1.svg', async (real) => {
        arrives = real;
        throw new Error('timed out');
      });
      await publish(u, s).expect(500);
      expect(await inStorage(u)).toEqual([]);
      await arrives();
      expect(await inStorage(u)).toEqual([expect.stringMatching(/plan-1\.svg$/)]);
      await job();
      expect([await records(u), await inStorage(u)]).toEqual([[], []]);
    });

    /** The copy of the photo fails, and `meanwhile` runs; the returned call lets the copy arrive after all. */
    function copyFails(meanwhile: () => Promise<unknown> = async () => undefined) {
      const real = storage.copyPresentationObject.bind(storage);
      let arrives: () => Promise<string> = async () => '';
      vi.spyOn(storage, 'copyPresentationObject').mockImplementationOnce(async (...args) => {
        arrives = () => real(...args);
        await meanwhile();
        throw new Error('timed out');
      });
      return () => arrives();
    }
    const copies = async (u: User) => (await inStorage(u)).filter((k) => k.endsWith('/product-1.webp'));

    it('the copy of a product photo that a publish left out', async () => {
      const u = await user();
      const s = await withProductInSet(u);
      const arrive = copyFails();
      expect((await publish(u, s).expect(201)).body).toMatchObject({ version: 1, photosLeftOut: 1 });
      expect(await records(u)).toEqual([expect.stringMatching(/\/product-1\.webp$/)]);
      const published = await inStorage(u);
      expect(published).toHaveLength(3); // the product's own photo, a render and a plan sheet
      await arrive();
      expect(await copies(u)).toHaveLength(1);
      await job();
      expect([await records(u), await inStorage(u)]).toEqual([[], published]);
    });

    it('the copy of a product photo in a publish that failed', async () => {
      const u = await user();
      const s = await withProductInSet(u);
      const other = await user();
      // The project is not the designer's any more when the transaction asks for it.
      const arrive = copyFails(() => t.prisma.project.update({ where: { id: s.projectId }, data: { userId: other.id } }));
      await publish(u, s).expect(404);
      expect(await inStorage(u)).toEqual([s.key]);
      await arrive();
      expect(await copies(u)).toEqual(await records(u));
      expect(await copies(u)).toHaveLength(1);
      await job();
      expect([await records(u), await inStorage(u)]).toEqual([[], [s.key]]);
    });

    it('a file that lands while its project is being deleted goes with the project’s folder', async () => {
      const u = await user();
      const s = await withPhoto(u);
      await t.http().delete(`${api}/projects/${s.projectId}`).set(as(u)).expect(204);
      await storage.put(`${presentationPrefix(u.id, s.projectId)}${randomUUID()}/render-1.webp`, photo, 'image/webp');
      await job();
      expect([await records(u), await inStorage(u)]).toEqual([[], []]);
    });
  });

  describe('a refusal of our own code after the files are stored', () => {
    /** Each: the last `put`, what happens while it runs, the request, its answer. */
    const cases: [string, (u: User) => Promise<{ last: string; meanwhile: () => Promise<unknown>; send: () => Promise<{ status: number }>; status: number }>][] = [
      ['the product is gone', async (u) => {
        const projectId = await project(u);
        const id = await product(u, projectId);
        return { last: '.webp', meanwhile: () => t.prisma.externalProduct.delete({ where: { id } }), send: () => upload(u, projectId, id), status: 404 };
      }],
      ['the project of the publish is gone', async (u) => {
        const s = await withSet(u);
        return { last: 'plan-1.svg', meanwhile: () => t.prisma.project.delete({ where: { id: s.projectId } }), send: () => publish(u, s), status: 404 };
      }],
      ['the last version was published meanwhile', async (u) => {
        const s = await withSet(u);
        const rows = Array.from({ length: MAX_PRESENTATIONS }, (_, i) => ({ projectId: s.projectId, version: i + 1, homeDesignId: s.setId, title: 'x', snapshot: {}, createdById: u.id }));
        return { last: 'plan-1.svg', meanwhile: () => t.prisma.projectPresentation.createMany({ data: rows }), send: () => publish(u, s), status: 409 };
      }],
    ];
    it.each(cases)('%s: they are deleted at once; one that cannot be deleted is recorded', async (_what, make) => {
      for (const down of [false, true]) {
        const u = await user();
        const c = await make(u);
        const spy = onPut(c.last, async (real) => {
          const url = await real();
          await c.meanwhile();
          return url;
        });
        const res = down ? await whileDown(u, c.send) : await c.send();
        spy.mockRestore();
        expect(res.status).toBe(c.status);
        const left = await inStorage(u);
        expect(left.length > 0).toBe(down);
        expect(await records(u)).toEqual(left);
        await job();
        expect([await records(u), await inStorage(u)]).toEqual([[], []]);
      }
    });
  });

  describe('an error that does not say whether the row was written', () => {
    type Run = (tx: Prisma.TransactionClient) => Promise<unknown>;
    /** The transaction that follows the last `put` ends like this. */
    function commitEnds(last: string, how: (real: (run: Run, options?: object) => Promise<unknown>, run: Run) => Promise<unknown>) {
      onPut(last, async (put) => {
        const url = await put();
        const real = t.prisma.$transaction.bind(t.prisma) as unknown as (run: Run, options?: object) => Promise<unknown>;
        vi.spyOn(t.prisma, '$transaction').mockImplementationOnce(((run: Run) => how(real, run)) as never);
        return url;
      });
    }
    const lostAnswer = async (real: (run: Run) => Promise<unknown>, run: Run) => {
      await real(run);
      throw new Error('connection lost');
    };
    const badAnswer = async (real: (run: Run) => Promise<unknown>, run: Run) => {
      await real(run);
      return { previous: null, row: {} }; // committed, but no answer can be built from this
    };
    const timedOut = (real: (run: Run, options?: object) => Promise<unknown>, run: Run) =>
      real(async (tx) => {
        const result = await run(tx);
        await new Promise((resolve) => setTimeout(resolve, 300));
        return result;
      }, { timeout: 100 });
    const notCommitted = (real: (run: Run) => Promise<unknown>, run: Run) =>
      real(async (tx) => {
        await run(tx);
        throw new Error('connection lost');
      });

    it.each([['a lost answer', lostAnswer], ['an answer that cannot be built', badAnswer]] as const)('committed, %s: the files stay, also after the job', async (_what, how) => {
      const u = await user();
      const [s, pres] = [await withPhoto(u), await withSet(u)];
      const deleted = vi.spyOn(storage, 'deleteStrict');
      commitEnds('.webp', how);
      await upload(u, s.projectId, s.id).expect(500);
      vi.mocked(storage.put).mockRestore();
      commitEnds('plan-1.svg', how);
      await publish(u, pres).expect(500);
      expect(deleted).not.toHaveBeenCalled();
      const now = (await photoKey(s.id))!;
      expect(now).not.toBe(s.key);
      expect(await t.prisma.projectPresentation.count({ where: { projectId: pres.projectId } })).toBe(1);
      expect(await records(u)).toHaveLength(4); // the old photo, the new one, a render and a plan sheet
      await job();
      expect(await records(u)).toEqual([]);
      const left = await inStorage(u);
      expect([left.length, left.filter((k) => /\/(plan-1\.svg|render-1\.webp)$/.test(k)).length]).toEqual([3, 2]);
      expect(await storage.exists(now)).toBe(true);
      expect(await storage.exists(s.key)).toBe(false);
    });

    it('committed, a lost answer: the copy of a product photo stays too', async () => {
      const u = await user();
      const s = await withProductInSet(u);
      const copied = vi.spyOn(storage, 'copyPresentationObject');
      commitEnds('plan-1.svg', lostAnswer);
      await publish(u, s).expect(500);
      const copy = copied.mock.calls[0]![1];
      expect(await records(u)).toHaveLength(3);
      expect(await records(u)).toContain(copy);
      await job();
      expect(await records(u)).toEqual([]);
      expect(await inStorage(u)).toHaveLength(4);
      expect(await storage.exists(copy)).toBe(true);
    });

    it.each([['the transaction timed out', timedOut], ['it was not committed', notCommitted]] as const)('%s: nothing is deleted at once, and the job removes the files', async (_what, how) => {
      const u = await user();
      const [s, pres] = [await withPhoto(u), await withSet(u)];
      const deleted = vi.spyOn(storage, 'deleteStrict');
      commitEnds('.webp', how);
      await upload(u, s.projectId, s.id).expect(500);
      vi.mocked(storage.put).mockRestore();
      commitEnds('plan-1.svg', how);
      await publish(u, pres).expect(500);
      expect(deleted).not.toHaveBeenCalled();
      expect(await photoKey(s.id)).toBe(s.key);
      expect(await records(u)).toHaveLength(3);
      await job();
      expect([await records(u), await inStorage(u)]).toEqual([[], [s.key]]);
    });
  });

  describe('what a row names stays', () => {
    /**
     * One fixture or more per entry of the allow-list: a row that names a file, and the way to remove it. An entry without one fails
     * below: a new kind of file cannot be added without its proof.
     */
    interface Fixture { what: string; kind: number; example: () => Example; plant(key: string, u: User): Promise<() => Promise<unknown>> }
    /** A file of the kind, its folder when the kind has one, and a key that is almost the same but names another file. */
    interface Example { key: string; folder?: string; other: string }
    /** Every tag holds `_`, which matches any character in a LIKE. */
    const tag = () => `_${randomUUID().replace(/-/g, '').slice(0, 20)}_`;
    const presentation = (): Example => {
      const folder = `presentations/${tag()}/${tag()}/`;
      const key = `${folder}a_b/render_1.webp`;
      return { key, folder, other: key.replace(/_/g, 'x') };
    };
    const document = (): Example => {
      const key = documentKey(randomUUID());
      return { key, other: key.replace(/pdf$/, 'png') };
    };
    /** What the row holds for the private copy of an old vendor file. */
    const rowKeys = new Map<string, string>();
    const vendorFile = (area: 'documents' | 'appeals', old: boolean): Example => {
      const vendorId = randomUUID();
      const make = (): string => {
        const fresh = newVendorFileKey(vendorId, area, 'pdf');
        if (!old) return fresh;
        const named = fresh.replace(/^vendor-files/, 'vendors');
        const { privateKey } = parseVendorFileKey(named)!;
        rowKeys.set(privateKey, named);
        return privateKey;
      };
      return { key: make(), other: make() };
    };
    const fixtures: Fixture[] = [
      { what: 'a product photo', kind: 0, example: presentation, plant: async (key, u) => {
        const projectId = await project(u);
        const id = await product(u, projectId);
        await t.prisma.externalProduct.update({ where: { id }, data: { photoKey: key, photoUrl: storage.publicUrlFor(key) } });
        return () => t.prisma.externalProduct.delete({ where: { id } });
      } },
      { what: 'a presentation', kind: 0, example: presentation, plant: async (key, u) => {
        const projectId = await project(u);
        const row = await t.prisma.projectPresentation.create({
          data: { projectId, version: 1, homeDesignId: randomUUID(), title: 'x', snapshot: { renders: [{ url: storage.publicUrlFor(key), width: 1, height: 1 }] }, createdById: u.id },
        });
        return () => t.prisma.projectPresentation.delete({ where: { id: row.id } });
      } },
      ...([['documents', 'a vendor’s document'], ['appeals', 'a vendor’s appeal file']] as const).flatMap(([area, what]) =>
        [false, true].map((old): Fixture => ({
          what: old ? `${what}, named by its key from before GENEL-04` : what,
          kind: 2,
          example: () => vendorFile(area, old),
          plant: async (key, u) => {
            const vendorId = key.split('/')[1]!;
            const named = rowKeys.get(key) ?? key;
            const { id: planId } = await t.prisma.planDefinition.findFirstOrThrow();
            await t.prisma.vendorProfile.create({ data: { id: vendorId, userId: u.id, companyName: 'Satıcı Test', slug: vendorId, taxId: '1', planId } });
            if (area === 'documents') await t.prisma.vendorDocument.create({ data: { vendorId, kind: 'OTHER', key: named, name: 'x.pdf', size: 1, contentType: 'application/pdf', uploadedById: u.id } });
            else await t.prisma.vendorAppeal.create({ data: { vendorId, status: 'REJECTED', documents: [{ key: 'vendor-files/x', name: 'y.pdf' }, { key: named, name: 'x.pdf', size: 1, contentType: 'application/pdf' }] } });
            return () => t.prisma.vendorProfile.delete({ where: { id: vendorId } });
          },
        }))),
      ...(['imageKey', 'thumbKey'] as const).map((column) => ({ what: `a render of a project (${column})`, kind: 0, example: presentation, plant: async (key: string, u: User) => {
        const row = await t.prisma.projectRender.create({
          data: {
            projectId: await project(u), designId: randomUUID(), designName: 'x', batchId: randomUUID(), position: 0, name: 'x', width: 1, height: 1, bytes: 1,
            imageKey: 'other', thumbKey: 'other', [column]: key,
          },
        });
        return () => t.prisma.projectRender.delete({ where: { id: row.id } });
      } })),
      { what: 'a picture of a moodboard', kind: 0, example: presentation, plant: async (key, u) => {
        const row = await t.prisma.moodboardItem.create({ data: { projectId: await project(u), kind: 'PHOTO', sortOrder: 0, clientVisible: true, photoKey: key, photoWidth: 1, photoHeight: 1 } });
        return () => t.prisma.moodboardItem.delete({ where: { id: row.id } });
      } },
      { what: 'a professional’s document', kind: 1, example: document, plant: async (key, u) => {
        await t.prisma.professionalProfile.upsert({ where: { userId: u.id }, create: { userId: u.id, title: 'OTHER' }, update: {} });
        const row = await t.prisma.professionalDocument.create({ data: { userId: u.id, key, name: 'x.pdf', size: 1, contentType: 'application/pdf' } });
        return () => t.prisma.professionalDocument.delete({ where: { id: row.id } });
      } },
    ];

    it('every entry of the allow-list has a fixture', () => {
      expect(FILE_KINDS.map((_k, i) => i).filter((i) => !fixtures.some((f) => f.kind === i))).toEqual([]);
    });

    it.each(fixtures)('$what: the file and its folder are named until the row is gone; a key that is almost the same is not', async (f) => {
      const u = await user();
      const entry: FileKind = FILE_KINDS[f.kind]!;
      const { key, folder, other } = f.example();
      expect(folder !== undefined).toBe(entry.folder !== undefined);
      const targets = [...(entry.file ? [key] : []), ...(folder ? [folder] : [])];
      for (const target of targets) expect((target.endsWith('/') ? entry.folder : entry.file)!.test(target)).toBe(true);
      const ask = (target: string) => t.prisma.$transaction((tx) => entry.isNamed(tx, target));
      const removeOther = await f.plant(other, u);
      for (const target of targets) expect(await ask(target)).toBe(false);
      await removeOther();
      const remove = await f.plant(key, u);
      for (const target of targets) expect(await ask(target)).toBe(true);
      await remove();
      for (const target of targets) expect(await ask(target)).toBe(false);
    });

    it('a published copy of a product photo outlives the product, its photo and the job', async () => {
      const u = await user();
      const s = await withProductInSet(u);
      const copied = vi.spyOn(storage, 'copyPresentationObject');
      await publish(u, s).expect(201);
      const copy = copied.mock.calls[0]![1];
      vi.spyOn(files, 'deleteNow').mockResolvedValue(undefined); // the job deletes the product's own photo
      await t.http().delete(`${base(s.projectId)}/${s.id}`).set(as(u)).expect(204);
      expect(await records(u)).toEqual([s.key]);
      await job();
      expect([await records(u), await storage.exists(s.key), await storage.exists(copy)]).toEqual([[], false, true]);
      expect(await inStorage(u)).toHaveLength(3);
    });

    it('a recorded key or folder that a row names: only the record goes', async () => {
      const u = await user();
      const [s, pres] = [await withPhoto(u), await withSet(u)];
      await publish(u, pres).expect(201);
      const before = await inStorage(u);
      expect(before).toHaveLength(3);
      const targets = [...before, presentationPrefix(u.id, s.projectId), presentationPrefix(u.id, pres.projectId)];
      await t.prisma.$transaction((tx) => addPendingFileDeletions(tx, PUBLIC, targets));
      const calls = [vi.spyOn(storage, 'deleteStrict'), vi.spyOn(storage, 'listKeys')];
      await job();
      // No delete of these files or of any other file of the account, and no listing of its folders.
      for (const call of calls) expect(about(call, presentationPrefix(u.id))).toEqual([]);
      expect([await records(u), await inStorage(u)]).toEqual([[], before]);
    });
  });

  describe('the records', () => {
    let made: string[] = [];
    beforeEach(() => void (made = []));
    const target = () => {
      const key = `${presentationPrefix(randomUUID(), randomUUID())}${randomUUID()}/render-1.webp`;
      made.push(key);
      return key;
    };
    /** The records of these targets; without any, of all that the test has made. */
    const all = (targets = made) => t.prisma.pendingFileDeletion.findMany({ where: { target: { in: targets } }, orderBy: { target: 'asc' } });

    it('are written with the caller’s transaction: a rollback leaves none', async () => {
      await expect(t.prisma.$transaction(async (tx) => {
        await addPendingFileDeletions(tx, PUBLIC, [target()]);
        expect(await tx.pendingFileDeletion.count({ where: { target: { in: made } } })).toBe(1);
        throw new Error('rolled back');
      })).rejects.toThrow('rolled back');
      expect(await all()).toEqual([]);
    });

    it('are one per target, with the first date', async () => {
      const [a, b] = [target(), target()];
      await t.prisma.$transaction((tx) => addPendingFileDeletions(tx, PUBLIC, [a, a]));
      const first = await all();
      expect(first).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await t.prisma.$transaction((tx) => addPendingFileDeletions(tx, PUBLIC, [b, a]));
      expect((await all()).find((r) => r.target === a)).toEqual(first[0]);
      expect(await all()).toHaveLength(2);
    });

    it('wait for the job when it holds the same record, and are there afterwards', async () => {
      const key = target();
      const add = () => t.prisma.$transaction((tx) => addPendingFileDeletions(tx, PUBLIC, [key]));
      await add();
      // Two hours old, and the job runs now: the record that is added again is too young for the same run.
      const first = await t.prisma.pendingFileDeletion.update({ where: { bucket_target: { bucket: PUBLIC, target: key } }, data: { createdAt: new Date(Date.now() - 2 * HOUR) } });
      let asked = () => {};
      let answer = () => {};
      const isAsked = new Promise<void>((resolve) => (asked = resolve));
      const gate = new Promise<void>((resolve) => (answer = resolve));
      const service = files as unknown as { kinds: readonly FileKind[] };
      const kinds = service.kinds;
      service.kinds = [{ ...kinds[0]!, isNamed: async () => (asked(), await gate, true) }];
      try {
        const run = files.finish();
        await isAsked;
        let added = false;
        const adding = add().then(() => (added = true));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(added).toBe(false);
        answer();
        await Promise.all([run, adding]);
      } finally {
        service.kinds = kinds;
      }
      const [again] = await all();
      expect(again?.target).toBe(key);
      expect(again!.createdAt.getTime()).toBeGreaterThan(first.createdAt.getTime() + HOUR);
    });

    it('carry the time in UTC and are read in UTC, whatever the time zone of the session is', async () => {
      const key = target();
      await t.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Tokyo'`;
        await addPendingFileDeletions(tx, PUBLIC, [key]);
        const page = (before: number) => (Object.assign(Object.create(files) as object, { prisma: tx }) as unknown as { page(due: Date): Promise<{ target: string }[]> }).page(new Date(Date.now() + before));
        expect(await page(-60_000)).toEqual([]);
        expect(await page(60_000)).toMatchObject([{ target: key }]);
      });
      expect(Math.abs((await all())[0]!.createdAt.getTime() - Date.now())).toBeLessThan(60_000);
    });

    it('the database refuses a target of the wrong shape', async () => {
      const insert = (value: string) => t.prisma.$executeRaw`INSERT INTO pending_file_deletions (bucket, target) VALUES ('PUBLIC', ${value})`;
      for (const bad of ['', '/', '/a/b', 'a', 'a/', 'a//b', 'a/b//', 'a/../b', 'a/b..c', 'a/b\n', 'a\n/b', 'a/\tb', 'a/\u007fb', 'a/\u0085b', `a/${'b'.repeat(511)}`])
        await expect(insert(bad), JSON.stringify(bad)).rejects.toThrow(/pending_file_deletions_target_check/);
      const good = ['a/b', 'a/b/', 'a/b.c/d-e_f.webp', `a/${'b'.repeat(510)}`];
      for (const value of good) await insert(value);
      expect(await all(good)).toHaveLength(4);
    });

    it('a record that the allow-list does not know is skipped and stays, also a good target of the other bucket; the others are handled', async () => {
      const u = await user();
      const s = await withPhoto(u);
      const odd = [['PUBLIC', presentationPrefix(u.id)], ['PUBLIC', `x${s.key}`], ['PUBLIC', `${s.key}.bak`], ['PRIVATE', presentationPrefix(u.id, s.projectId)], ['PRIVATE', s.key]] as const;
      await t.prisma.pendingFileDeletion.createMany({ data: odd.map(([bucket, value]) => ({ bucket, target: value })) });
      const due = `${presentationPrefix(u.id, s.projectId)}${randomUUID()}/render-1.webp`;
      await storage.put(due, photo, 'image/webp');
      await t.prisma.$transaction((tx) => addPendingFileDeletions(tx, PUBLIC, [due]));
      const calls = [vi.spyOn(storage, 'deleteStrict'), vi.spyOn(storage, 'listKeys')];
      await job();
      const own = [presentationPrefix(u.id), `x${s.key}`];
      expect(calls.map((c) => about(c, ...own))).toEqual([[due], []]);
      vi.restoreAllMocks();
      expect([(await all([...odd.map(([, value]) => value), due])).length, await inStorage(u)]).toEqual([odd.length, [s.key]]);
    });

    it('no record is left out at the end of a page when both buckets have records of the same moment', async () => {
      const createdAt = new Date(Date.now() - 1000);
      const [other, ours] = [Array.from({ length: 120 }, target), Array.from({ length: 30 }, target)];
      await t.prisma.pendingFileDeletion.createMany({
        data: [...other.map((value) => ({ bucket: FileBucket.PRIVATE, target: value, createdAt })), ...ours.map((value) => ({ bucket: PUBLIC, target: value, createdAt }))],
      });
      const deleted = vi.spyOn(storage, 'deleteStrict').mockResolvedValue(undefined);
      await job();
      expect(about(deleted, ...made).sort()).toEqual([...ours].sort());
      expect(said).toContainEqual([{ event: 'file_deletions.swept', deleted: 30, kept: 0, failed: 0, unknown: 120 }]);
    });

    it('more than one page is handled, the oldest first', async () => {
      const keys = Array.from({ length: 230 }, target);
      for (const [i, key] of keys.entries())
        await t.prisma.pendingFileDeletion.create({ data: { bucket: PUBLIC, target: key, createdAt: new Date(Date.now() - Math.floor(i / 3) * 1000) } });
      const deleted = vi.spyOn(storage, 'deleteStrict').mockResolvedValue(undefined);
      await job();
      const oldestFirst = [...keys.entries()].sort(([i, a], [j, b]) => Math.floor(j / 3) - Math.floor(i / 3) || (a < b ? -1 : 1));
      const calls = about(deleted, ...keys);
      expect(calls).toHaveLength(230);
      expect(new Set(calls)).toEqual(new Set(keys));
      const second = (key: string) => Math.floor(keys.indexOf(key) / 3);
      expect(calls.map(second)).toEqual(oldestFirst.map(([i]) => Math.floor(i / 3)));
      expect(await all()).toEqual([]);
    });
  });

  describe('the documents of a professional (GENEL-21)', () => {
    /** Each way that removes document rows while the account stays: how many files go, and the request with its usual answer. */
    const ways: [string, number, (u: User) => Promise<unknown>][] = [
      ['a document that is removed', 1, async (u) => t.http().delete(`${professional}/documents/${(await documentRows(u))[0]!.id}`).set(as(u)).expect(204)],
      ['an application that is withdrawn', 2, (u) => t.http().delete(professional).set(as(u)).expect(204)],
      ['an approval', 2, async (u) => expect((await decide(u, 'approve')).status).toBe(201)],
      ['a rejection', 2, async (u) => expect((await decide(u, 'reject')).status).toBe(201)],
    ];

    it.each(ways)('%s while storage fails: the answer is the same, and the job deletes the files and nobody else’s', async (_what, going, act) => {
      const [u, neighbour] = [await applicant(2), await applicant(1)];
      const [before, theirs] = [await documents(u), await documents(neighbour)];
      await whilePrivateDown(u, async () => {
        await act(u);
        expect(await documentRecords(u)).toHaveLength(going);
        await job(); // still down: the records wait
        expect(await documentRecords(u)).toHaveLength(going);
      });
      const [gone, named] = [await documentRecords(u), (await documentRows(u)).map((r) => r.key)];
      expect([...gone, ...named].sort()).toEqual(before);
      expect(await documents(u)).toEqual(before);
      await files.finish(); // not an hour old yet
      expect(await documents(u)).toEqual(before);
      const publicCalls = vi.spyOn(storage, 'deleteStrict');
      await job();
      expect([await documentRecords(u), await documents(u), await documents(neighbour)]).toEqual([[], named, theirs]);
      expect(about(publicCalls, 'professionals/')).toEqual([]);
    });

    it.each(ways)('%s while storage works: neither file nor record is left', async (_what, going, act) => {
      const u = await applicant(2);
      await act(u);
      expect([await documentRecords(u), (await documents(u)).length]).toEqual([[], 2 - going]);
      expect(await documents(u)).toEqual((await documentRows(u)).map((r) => r.key));
    });

    it.each(ways)('%s, and the process stops before the delete: the job finishes it', async (_what, going, act) => {
      const u = await applicant(2);
      const stopped = vi.spyOn(files, 'deleteNow').mockResolvedValue(undefined);
      await act(u);
      expect(stopped).toHaveBeenCalledTimes(going);
      expect([(await documents(u)).length, (await documentRecords(u)).length]).toEqual([2, going]);
      await job();
      expect([await documentRecords(u), (await documents(u)).length]).toEqual([[], 2 - going]);
    });

    it('a decision that is rolled back keeps the rows and the files, and leaves no record', async () => {
      const u = await applicant(1);
      const deleted = vi.spyOn(priv, 'delete');
      await expect(t.app.get(ProfessionalService).decide(u.id, 'reject', u.id, 'x', async () => {
        throw new Error('no audit row');
      })).rejects.toThrow('no audit row');
      expect(deleted).not.toHaveBeenCalled();
      expect([await documentRecords(u), await documents(u)]).toEqual([[], (await documentRows(u)).map((r) => r.key)]);
      expect(await documents(u)).toHaveLength(1);
    });

    it('a recorded document that a row names, or names again: only the record goes', async () => {
      const u = await applicant(2);
      const [first, second] = await documentRows(u);
      await t.prisma.$transaction((tx) => addPendingFileDeletions(tx, PRIVATE, [first!.key]));
      await whilePrivateDown(u, () => t.http().delete(`${professional}/documents/${second!.id}`).set(as(u)).expect(204));
      await t.prisma.professionalDocument.create({ data: second! }); // a row that came back, as after a restore by hand
      expect(await documentRecords(u)).toEqual([first!.key, second!.key]);
      const deleted = vi.spyOn(priv, 'delete');
      await job();
      expect(about(deleted, `professionals/${u.id}/`)).toEqual([]);
      expect([await documentRecords(u), await documents(u)]).toEqual([[], [first!.key, second!.key]]);
    });

    it('a record of a file that is gone already ends quietly', async () => {
      const u = await applicant(0);
      await t.prisma.$transaction((tx) => addPendingFileDeletions(tx, PRIVATE, [documentKey(u.id)]));
      said.length = 0;
      await job();
      expect(await documentRecords(u)).toEqual([]);
      expect(said).toEqual([[{ event: 'file_deletions.swept', deleted: 1, kept: 0, failed: 0, unknown: 0 }]]);
    });

    it('private storage off: removing still works, the records wait and are counted, and public ones are handled; on again, they go', async () => {
      const [u, other] = [await applicant(2), await user()];
      const s = await withPhoto(other);
      await whileDown(other, () => t.http().delete(`${base(s.projectId)}/${s.id}/photo`).set(as(other)).expect(204));
      const off = vi.spyOn(priv, 'enabled', 'get').mockReturnValue(false);
      const deleted = vi.spyOn(priv, 'delete').mockRejectedValue(new Error('called while off'));
      await t.http().delete(professional).set(as(u)).expect(204);
      expect(await documentRecords(u)).toHaveLength(2);
      deleted.mockClear();
      said.length = 0;
      await job();
      expect(deleted).not.toHaveBeenCalled();
      expect(said).toEqual([
        [{ event: 'file_deletions.private_storage_off', waiting: 2 }],
        [{ event: 'file_deletions.swept', deleted: 1, kept: 0, failed: 0, unknown: 0 }],
      ]);
      expect([(await documentRecords(u)).length, await records(other)]).toEqual([2, []]);
      off.mockRestore();
      deleted.mockRestore();
      await job();
      expect([await documentRecords(u), await documents(u)]).toEqual([[], []]);
    });

    describe('an upload', () => {
      /** The next `put` in the private bucket is answered by `then`, which gets the real one. */
      const onNextPut = (then: (real: () => Promise<string>) => Promise<string>) => {
        const real = priv.put.bind(priv);
        vi.spyOn(priv, 'put').mockImplementationOnce(async (...args) => then(() => real(...args)));
      };
      const withdrawnMeanwhile = (u: User) => onNextPut(async (real) => {
        const key = await real();
        await t.prisma.professionalProfile.delete({ where: { userId: u.id } });
        return key;
      });

      it('that is refused after its file is stored: the file goes at once; one that cannot be deleted is recorded', async () => {
        const [u, unlucky] = [await applicant(0), await applicant(0)];
        withdrawnMeanwhile(u);
        await addDocument(u).expect(404);
        expect([await documentRecords(u), await documents(u)]).toEqual([[], []]);
        withdrawnMeanwhile(unlucky);
        await whilePrivateDown(unlucky, () => addDocument(unlucky).expect(404));
        expect(await documents(unlucky)).toHaveLength(1);
        expect(await documentRecords(unlucky)).toEqual(await documents(unlucky));
        await job();
        expect([await documentRecords(unlucky), await documents(unlucky)]).toEqual([[], []]);
      });

      it('that fails in storage but arrives later goes with the job', async () => {
        const u = await applicant(1);
        const kept = await documents(u);
        let arrives: () => Promise<string> = async () => '';
        onNextPut(async (real) => {
          arrives = real;
          throw new Error('timed out');
        });
        await addDocument(u).expect(500);
        await arrives();
        expect(await documents(u)).toHaveLength(2);
        await job();
        expect([await documentRecords(u), await documents(u)]).toEqual([[], kept]);
      });

      it.each([['was committed: the row keeps its file', true], ['was not committed: the job deletes the file', false]])('whose answer was lost and that %s', async (_what, committed) => {
        const u = await applicant(0);
        onNextPut(async (put) => {
          const key = await put();
          const real = t.prisma.$transaction.bind(t.prisma) as unknown as (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => Promise<unknown>;
          vi.spyOn(t.prisma, '$transaction').mockImplementationOnce((async (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
            if (committed) await real(run);
            throw new Error('connection lost');
          }) as never);
          return key;
        });
        await addDocument(u).expect(500);
        expect(await documents(u)).toHaveLength(1);
        expect(await documentRecords(u)).toEqual(await documents(u));
        await job();
        expect(await documentRecords(u)).toEqual([]);
        expect(await documents(u)).toHaveLength(committed ? 1 : 0);
        expect(await documentRows(u)).toHaveLength(committed ? 1 : 0);
      });
    });
  });

  describe('with the account deletion', () => {
    const erase = async (u: User) => {
      await t.http().post(`${api}/users/me/delete`).set(as(u)).send({ password: u.password }).expect(202);
      await t.prisma.accountDeletion.update({ where: { userId: u.id }, data: { hardDeleteAt: new Date(Date.now() - 1000) } });
    };
    const exists = async (u: User) => (await t.prisma.user.count({ where: { id: u.id } })) === 1;

    it('an account is erased with its records left, and with an empty table; the daily run removes the records', async () => {
      const [a, b] = [await user(), await user()];
      const s = await withPhoto(a);
      await withPhoto(b);
      await whileDown(a, () => t.http().delete(`${api}/projects/${s.projectId}`).set(as(a)).expect(204));
      await erase(a);
      expect([await records(a), await inStorage(a)]).toEqual([[presentationPrefix(a.id, s.projectId)], []]);
      const result = await deletion.sweepHardDeletes(new Date());
      expect(result).toMatchObject({ failed: 0 });
      expect([await exists(a), await records(a)]).toEqual([false, [presentationPrefix(a.id, s.projectId)]]); // not an hour old yet
      await deletion.sweepHardDeletes(new Date(Date.now() + 2 * HOUR));
      expect(await records(a)).toEqual([]);
      await erase(b);
      await deletion.sweepHardDeletes(new Date());
      expect([await exists(b), await inStorage(b)]).toEqual([false, []]);
    });

    it('a professional’s documents (GENEL-21): the job finishes a deletion that could not remove them, or that stopped before it tried', async () => {
      const [down, stopped] = [await applicant(2), await applicant(1)];
      await whilePrivateDown(down, () => erase(down));
      const service = t.app.get(ProfessionalService);
      vi.spyOn(service, 'purgeDocuments').mockResolvedValue('done'); // nothing was tried, and nobody knows
      await erase(stopped);
      vi.mocked(service.purgeDocuments).mockRestore();
      for (const [u, n] of [[down, 2], [stopped, 1]] as const) {
        expect(await documents(u)).toHaveLength(n);
        expect(await documentRecords(u)).toEqual(await documents(u));
      }
      await job();
      for (const u of [down, stopped]) expect([await documentRecords(u), await documents(u)]).toEqual([[], []]);
    });

    it('a record that keeps failing does not stop an account, and its result is the same', async () => {
      const [a, other] = [await user(), await user()];
      const s = await withPhoto(other);
      await whileDown(other, async () => {
        await t.http().delete(`${api}/projects/${s.projectId}`).set(as(other)).expect(204);
        await erase(a);
        expect(await deletion.sweepHardDeletes(new Date(Date.now() + 2 * HOUR))).toMatchObject({ deferred: 0, failed: 0 });
      });
      expect([await exists(a), await records(other)]).toEqual([false, [presentationPrefix(other.id, s.projectId)]]);
    });
  });
});
