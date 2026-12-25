import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { photoQueue } from '../src/projects/image-step';
import { PendingFileDeletionsService } from '../src/projects/pending-file-deletions.service';
import { presentationPrefix } from '../src/projects/presentation.views';
import { MAX_PROJECT_RENDERS, ProjectRendersService } from '../src/projects/project-renders.service';
import { StorageService } from '../src/storage/storage.service';
import { assignPlan, bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/** PRO-V1-7b part 1 (docs/tasks/pro/PRO-V1-7b-batch-render.md sections 4 and 6): the stored renders of a project, on the real database and storage. */
describe('renders of a project (PRO-V1-7b)', () => {
  let t: TestApp;
  let storage: StorageService;
  let files: PendingFileDeletionsService;
  let jpeg: Buffer;
  let flag = true;
  const api = '/api/v1';
  const HOUR = 3_600_000;
  const users: string[] = [];

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  interface Render {
    id: string; batchId: string; position: number; name: string; designId: string; designName: string; width: number; height: number; url: string; thumbUrl: string; createdAt: string;
  }
  async function user(): Promise<User> {
    const u = await registerUser(t, { name: 'Tasarımcı Test' });
    await assignPlan(t, u.accessToken, 'user_pro_monthly');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);
  async function home(u: User) {
    const res = await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send({
      captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0,
    }).expect(201);
    const { homeId, room } = res.body as { homeId: string; room: { id: string } };
    const design = (await t.http().post(`${api}/designs`).set(as(u)).send({ roomId: room.id, name: 'Açık tonlar' }).expect(201)).body as { id: string };
    return { homeId, roomId: room.id, designId: design.id };
  }
  const project = async (u: User) => ((await t.http().post(`${api}/projects`).set(as(u)).send({ name: 'Çankaya daire' }).expect(201)).body as { id: string }).id;
  /** A Pro designer's project with a linked home and one design. */
  async function setup(u?: User) {
    const owner = u ?? (await user());
    const h = await home(owner);
    const projectId = await project(owner);
    await t.http().put(`${api}/projects/${projectId}/homes/${h.homeId}`).set(as(owner)).expect(200);
    return { u: owner, projectId, ...h };
  }
  type Place = Awaited<ReturnType<typeof setup>>;
  const base = (projectId: string) => `${api}/projects/${projectId}/renders`;
  const upload = (s: Place, over: Record<string, string> = {}, file: Buffer | null = jpeg, who = s.u, projectId = s.projectId) => {
    let req = t.http().post(base(projectId)).set(as(who));
    for (const [k, v] of Object.entries({ designId: s.designId, batchId: randomUUID(), position: '0', name: 'Pencereden', ...over })) req = req.field(k, v);
    return file ? req.attach('image', file, { filename: 'r.jpg', contentType: 'image/jpeg' }) : req;
  };
  const stored = async (s: Place, over: Record<string, string> = {}) => (await upload(s, over).expect(201)).body as Render;
  const list = async (s: Place) => (await t.http().get(base(s.projectId)).set(as(s.u)).expect(200)).body as Render[];
  const remove = (s: Place, id: string, who = s.u) => t.http().delete(`${base(s.projectId)}/${id}`).set(as(who));
  const inStorage = async (u: User) => (await storage.listKeys(presentationPrefix(u.id))).sort();
  const records = async (u: User) =>
    (await t.prisma.pendingFileDeletion.findMany({ where: { target: { startsWith: presentationPrefix(u.id) } } })).map((r) => r.target).sort();
  const job = () => files.finish(new Date(Date.now() + 2 * HOUR));
  const keyOf = (url: string) => url.slice(storage.publicUrlFor('').length);
  const canvas = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });
  /** Storage does not delete the files of this account. */
  const storageDownFor = (u: User) => {
    const real = storage.deleteStrict.bind(storage);
    return vi.spyOn(storage, 'deleteStrict').mockImplementation(async (key) => {
      if (key.startsWith(presentationPrefix(u.id))) throw new Error('asset bucket down');
      return real(key);
    });
  };

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(StorageService);
    files = t.app.get(PendingFileDeletionsService);
    jpeg = await canvas(3000, 1500).withExif({ IFD0: { Artist: 'Ayse Yilmaz' } }).jpeg().toBuffer();
  });
  beforeEach(() => {
    flag = true;
    const config = t.app.get(AppConfigService);
    const real = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: Parameters<typeof real>[0]) => (key === 'PROJECT_RENDERS_ENABLED' ? flag : real(key))) as typeof config.get);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  it('stores a picture and a small one, lists them newest first, and deletes both files', async () => {
    const s = await setup();
    const batchId = randomUUID();
    const a = await stored(s, { batchId, position: '0', name: ' Pencereden ' });
    expect(a).toEqual({
      id: expect.any(String), batchId, position: 0, name: 'Pencereden', designId: s.designId, designName: 'Açık tonlar', width: 2400, height: 1200,
      url: expect.any(String), thumbUrl: expect.any(String), createdAt: expect.any(String),
    });
    const b = await stored(s, { batchId, position: '1', name: 'Pencereden' }); // two pictures may have the same name
    expect((await list(s)).map((r) => r.id)).toEqual([b.id, a.id]);
    const sizes = [];
    for (const url of [a.url, a.thumbUrl]) {
      const answer = await fetch(url); // public, as the project page loads it
      expect([answer.headers.get('content-type'), answer.headers.get('cache-control')]).toEqual(['image/webp', 'public, max-age=86400']);
      const body = Buffer.from(await answer.arrayBuffer());
      const meta = await sharp(body).metadata();
      sizes.push([meta.format, meta.width, meta.height, meta.exif]);
      expect(url).not.toContain(s.projectId);
    }
    expect(sizes).toEqual([['webp', 2400, 1200, undefined], ['webp', 480, 240, undefined]]);

    await remove(s, a.id).expect(204);
    await remove(s, a.id).expect(404);
    expect(await inStorage(s.u)).toEqual([keyOf(b.url), keyOf(b.thumbUrl)].sort());
    expect(await records(s.u)).toEqual([]);
    expect((await list(s)).map((r) => r.id)).toEqual([b.id]);
  });

  it('another designer, a vendor and a visitor reach nothing; foreign and unknown ids answer the same 404', async () => {
    const [mine, theirs] = [await setup(), await setup()];
    const r = await stored(mine, { name: 'Gizli' });
    const other = await project(mine.u);
    for (const id of [mine.projectId, randomUUID()]) {
      for (const res of [
        await t.http().get(base(id)).set(as(theirs.u)),
        await upload(theirs, {}, jpeg, theirs.u, id),
        await t.http().delete(`${base(id)}/${r.id}`).set(as(theirs.u)),
      ]) {
        expect([res.status, res.body.code]).toEqual([404, 'NOT_FOUND']);
        expect(JSON.stringify(res.body)).not.toContain('Gizli');
      }
    }
    // My project with a foreign picture, a foreign design, or my own design that belongs to no home of this project.
    await t.http().delete(`${base(theirs.projectId)}/${r.id}`).set(as(theirs.u)).expect(404);
    await t.http().delete(`${base(other)}/${r.id}`).set(as(mine.u)).expect(404);
    await upload(theirs, { designId: mine.designId }).expect(404);
    await upload(mine, { designId: randomUUID() }).expect(404);
    await upload(mine, {}, jpeg, mine.u, other).expect(404);
    expect(await list(mine)).toEqual([r]);
    expect(await inStorage(theirs.u)).toEqual([]);
    await t.http().get(base(mine.projectId)).expect(401);
    const vendor = await registerVendor(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: vendor.email } })).id);
    await t.http().get(base(mine.projectId)).set(bearer(vendor.accessToken)).expect(403);
    // The client's link says nothing about them.
    const share = (await t.http().post(`${api}/projects/${mine.projectId}/shares`).set(as(mine.u)).send({}).expect(201)).body as { token: string };
    const view = JSON.stringify((await t.http().get(`${api}/public/project-shares/${share.token}`).expect(200)).body);
    for (const secret of ['Gizli', '/renders/', keyOf(r.url)]) expect(view).not.toContain(secret);
  });

  it('a deleted design and the design of an unlinked home take no new picture; the stored ones stay', async () => {
    const s = await setup();
    const kept = await stored(s);
    await t.http().delete(`${api}/projects/${s.projectId}/homes/${s.homeId}`).set(as(s.u)).expect(200);
    await upload(s).expect(404);
    await t.http().put(`${api}/projects/${s.projectId}/homes/${s.homeId}`).set(as(s.u)).expect(200);
    await t.http().delete(`${api}/designs/${s.designId}`).set(as(s.u)).expect(204);
    await upload(s).expect(404);
    expect(await list(s)).toEqual([kept]);
    expect(await inStorage(s.u)).toHaveLength(2);
  });

  it('flag, plan and project answer before the body is read; without them the list and the deletion still work', async () => {
    const s = await setup();
    const r = await stored(s);
    const [again, third] = [await stored(s), await stored(s)];
    const huge = Buffer.alloc(11 * 1024 * 1024);
    // Too large and with a field too many: whoever reads the form answers 413 or 400.
    expect((await upload(s, { extra: 'x' }, huge, s.u, randomUUID())).status).toBe(404);
    await t.http().post(base('not-an-id')).set(as(s.u)).expect(400);
    await assignPlan(t, s.u.accessToken, 'user_free');
    expect((await upload(s, { extra: 'x' }, huge)).body).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
    expect(await list(s)).toHaveLength(3);
    await remove(s, again.id).expect(204);
    flag = false;
    const off = await upload(s, { extra: 'x' }, huge);
    expect([off.status, off.body.code, off.body.details]).toEqual([422, 'FEATURE_DISABLED', { feature: 'PROJECT_RENDERS_ENABLED' }]);
    await remove(s, third.id).expect(204);
    expect(await list(s)).toEqual([r]);
  });

  it('the project and the design say what is switched on; the design says nothing new while it is off', async () => {
    const s = await setup();
    const features = async (path: string) => ((await t.http().get(`${api}${path}`).set(as(s.u)).expect(200)).body as { features: Record<string, boolean> }).features;
    expect(await features(`/projects/${s.projectId}`)).toMatchObject({ projectRenders: true, savedCameras: false });
    expect(await features(`/designs/${s.designId}`)).toMatchObject({ projectRenders: true });
    flag = false;
    expect(await features(`/projects/${s.projectId}`)).toMatchObject({ projectRenders: false });
    expect(await features(`/designs/${s.designId}`)).not.toHaveProperty('projectRenders');
  });

  it('only a JPEG by content; too many pixels, bytes, files, fields or characters are refused and nothing is stored', async () => {
    const s = await setup();
    for (const file of [
      await canvas(20, 20).png().toBuffer(), await canvas(20, 20).webp().toBuffer(), await canvas(20, 20).gif().toBuffer(),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), Buffer.from('not an image'), await canvas(4000, 2501).jpeg().toBuffer(),
    ]) expect((await upload(s, {}, file).expect(400)).body).toMatchObject({ code: 'INVALID_IMAGE' });
    expect((await upload(s, {}, null).expect(400)).body).toMatchObject({ code: 'INVALID_IMAGE' });
    expect((await upload(s, {}, Buffer.alloc(10 * 1024 * 1024 + 1)).expect(413)).body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    await upload(s).attach('image', jpeg, { filename: 'b.jpg', contentType: 'image/jpeg' }).expect(400);
    const forms: Record<string, string>[] = [{ extra: 'x' }, { name: 'x'.repeat(1025) }, { name: 'x'.repeat(61) }, { name: ' ' }, { position: '20' }, { position: '' }, { batchId: 'x' }, { designId: '' }];
    for (const bad of forms) expect((await upload(s, bad)).status, JSON.stringify(bad)).toBe(400);
    await t.http().post(base(s.projectId)).set(as(s.u)).send({ designId: s.designId, batchId: randomUUID(), position: '0', name: 'JSON' }).expect(400);
    expect([await list(s), await inStorage(s.u)]).toEqual([[], []]);
    await stored(s, { name: '😀'.repeat(30) });
  });

  it('the same key again answers with the stored row and is not decoded; two at once store one row and two files', async () => {
    const s = await setup();
    const key = { batchId: randomUUID(), position: '3' };
    const first = await stored(s, key);
    const run = vi.spyOn(photoQueue, 'run');
    expect(await stored(s, { ...key, name: 'Başka ad' })).toEqual(first);
    expect(run).not.toHaveBeenCalled();
    const second = { batchId: randomUUID(), position: '0' };
    const [a, b] = await Promise.all([stored(s, second), stored(s, second)]);
    expect(a).toEqual(b);
    expect(await t.prisma.projectRender.count({ where: { projectId: s.projectId } })).toBe(2);
    expect(await inStorage(s.u)).toHaveLength(4);
    // The same key in another project is another picture.
    const other = await setup(s.u);
    expect((await stored(other, key)).id).not.toBe(first.id);
  });

  it('at most 100 pictures, also under two uploads at once', async () => {
    const s = await setup();
    const row = { projectId: s.projectId, designId: s.designId, designName: 'x', name: 'x', width: 1, height: 1, bytes: 1, imageKey: 'x', thumbKey: 'x' };
    await t.prisma.projectRender.createMany({
      data: Array.from({ length: MAX_PROJECT_RENDERS - 1 }, (_, i) => ({ ...row, batchId: `b${Math.floor(i / 20)}`, position: i % 20 })),
    });
    const answers = await Promise.all([upload(s), upload(s, { position: '1' })]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(answers.find((r) => r.status === 409)!.body).toMatchObject({ code: 'RENDER_LIMIT' });
    expect(await inStorage(s.u)).toHaveLength(2);
    const run = vi.spyOn(photoQueue, 'run');
    await upload(s).expect(409);
    expect(run).not.toHaveBeenCalled();
  });

  it('the database holds the limits of a row too', async () => {
    const s = await setup();
    const row = { projectId: s.projectId, designId: s.designId, designName: 'x', name: 'x', batchId: 'b', position: 0, width: 1, height: 1, bytes: 1, imageKey: 'x', thumbKey: 'x' };
    for (const bad of [{ name: '' }, { name: 'x'.repeat(61) }, { position: -1 }, { position: 20 }, { width: 0 }, { height: 0 }, { bytes: 0 }])
      await expect(t.prisma.projectRender.create({ data: { ...row, ...bad } }), JSON.stringify(bad)).rejects.toThrow(/_check/);
    await t.prisma.projectRender.create({ data: { ...row, name: 'x'.repeat(60), position: 19 } });
    await expect(t.prisma.projectRender.create({ data: { ...row, position: 19 } })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('PHOTO_BUSY while the image line has no place for this user', async () => {
    const s = await setup();
    let open!: () => void;
    const wait = new Promise<void>((r) => { open = r; });
    const busy = [1, 2].map(() => photoQueue.run(s.u.id, () => wait));
    expect((await upload(s).expect(429)).body).toMatchObject({ code: 'PHOTO_BUSY' });
    open();
    await Promise.all(busy);
    await stored(s);
  });

  it('PHOTO_BUSY while two uploads of this user are in progress; dropped ones free their places and are no error in the log', async () => {
    const s = await setup();
    const server = t.app.getHttpServer() as http.Server;
    const checked = vi.spyOn(t.app.get(ProjectRendersService), 'assertMayUpload');
    const logged = vi.spyOn(Logger.prototype, 'error');
    const open = [1, 2].map(() => {
      const req = http.request({
        host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: base(s.projectId), method: 'POST', agent: false,
        headers: { ...as(s.u), 'content-type': 'multipart/form-data; boundary=b' },
      });
      req.on('error', () => undefined);
      req.write('--b\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\n\r\nabc');
      return req;
    });
    await vi.waitFor(() => expect(checked).toHaveBeenCalledTimes(2), 10_000);
    await Promise.all(checked.mock.results.map((r) => r.value as Promise<void>));
    expect((await upload(s).expect(429)).body).toMatchObject({ code: 'PHOTO_BUSY' });
    for (const req of open) req.destroy();
    await vi.waitFor(async () => { await upload(s).expect(201); }, 10_000);
    expect(await list(s)).toHaveLength(1);
    expect(logged).not.toHaveBeenCalled();
  });

  describe('files that have to go', () => {
    it('storage fails at the deletion: both files are recorded and the daily job deletes them', async () => {
      const s = await setup();
      const [r, kept] = [await stored(s), await stored(s)];
      const down = storageDownFor(s.u);
      await remove(s, r.id).expect(204);
      expect(await records(s.u)).toEqual([keyOf(r.url), keyOf(r.thumbUrl)].sort());
      expect(await inStorage(s.u)).toHaveLength(4);
      down.mockRestore();
      await job();
      expect([await records(s.u), await inStorage(s.u)]).toEqual([[], [keyOf(kept.url), keyOf(kept.thumbUrl)].sort()]);
    });

    it('the project and the account take their pictures with them, also when storage fails first', async () => {
      const s = await setup();
      await stored(s);
      const second = await setup(s.u);
      await stored(second);
      const down = storageDownFor(s.u);
      await t.http().delete(`${api}/projects/${s.projectId}`).set(as(s.u)).expect(204);
      expect(await t.prisma.projectRender.count({ where: { projectId: s.projectId } })).toBe(0);
      expect(await inStorage(s.u)).toHaveLength(4);
      down.mockRestore();
      await job();
      expect(await storage.listKeys(presentationPrefix(s.u.id, s.projectId))).toEqual([]);
      expect(await inStorage(s.u)).toHaveLength(2);
      await t.http().post(`${api}/users/me/delete`).set(as(s.u)).send({ password: s.u.password }).expect(202);
      expect(await inStorage(s.u)).toEqual([]);
      expect(await t.prisma.projectRender.count({ where: { projectId: second.projectId } })).toBe(0);
    });

    it('one of the two files cannot be stored: the other one goes too, and the next try stores both', async () => {
      const s = await setup();
      const real = storage.put.bind(storage);
      const key = { batchId: randomUUID() };
      vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
        if (args[0].endsWith('-s.webp')) throw new Error('timed out');
        return real(...args);
      });
      await upload(s, key).expect(500);
      expect([await list(s), await inStorage(s.u)]).toEqual([[], []]);
      vi.mocked(storage.put).mockRestore();
      await stored(s, key);
      await job();
      expect([await records(s.u), (await inStorage(s.u)).length]).toEqual([[], 2]);
    });

    it('a project deleted while its picture is stored leaves no file', async () => {
      const s = await setup();
      const real = storage.put.bind(storage);
      vi.spyOn(storage, 'put').mockImplementationOnce(async (...args) => {
        await t.http().delete(`${api}/projects/${s.projectId}`).set(as(s.u)).expect(204);
        return real(...args);
      });
      await upload(s).expect(404);
      expect(await inStorage(s.u)).toEqual([]);
    });

    it('the answer of the insert is lost after the commit: the row keeps both files, and the retry gets it', async () => {
      const s = await setup();
      const key = { batchId: randomUUID() };
      const real = t.prisma.$transaction.bind(t.prisma) as (...args: unknown[]) => Promise<unknown>;
      let lost = false;
      vi.spyOn(t.prisma, '$transaction').mockImplementation((async (...args: unknown[]) => {
        const answer = await real(...args);
        if (!lost && answer && typeof answer === 'object' && 'thumbKey' in answer) {
          lost = true;
          throw new Error('connection lost');
        }
        return answer;
      }) as never);
      await upload(s, key).expect(500);
      expect(lost).toBe(true);
      expect(await records(s.u)).toHaveLength(2);
      await job();
      expect([await records(s.u), (await inStorage(s.u)).length]).toEqual([[], 2]);
      const [row] = await list(s);
      expect(await stored(s, key)).toEqual(row);
      expect(await inStorage(s.u)).toHaveLength(2);
    });
  });

  describe('in a presentation', () => {
    interface Published { version: number; renders: { url: string; width: number; height: number }[] }
    async function withSet() {
      const s = await setup();
      const set = (await t.http().post(`${api}/homes/${s.homeId}/designs`).set(as(s.u)).send({ name: 'Konsept 1' }).expect(201)).body as { id: string };
      return { ...s, setId: set.id };
    }
    type WithSet = Awaited<ReturnType<typeof withSet>>;
    const publish = (s: WithSet, renderIds: unknown, uploads: Buffer[] = []) => {
      let req = t.http().post(`${api}/projects/${s.projectId}/presentations`).set(as(s.u)).field('meta', JSON.stringify({ homeDesignId: s.setId, title: 'Sunum', renderIds }));
      uploads.forEach((file, i) => { req = req.attach('renders', file, { filename: `u${i}.jpg`, contentType: 'image/jpeg' }); });
      return req;
    };

    it('acceptance: the chosen pictures come first, in order, and the version keeps its copies after they are deleted; the flag does not matter', async () => {
      const s = await withSet();
      const batchId = randomUUID();
      const [a, b] = [await stored(s, { batchId, position: '0' }), await stored(s, { batchId, position: '1' })];
      flag = false;
      const view = (await publish(s, [b.id, a.id], [await canvas(60, 30).jpeg().toBuffer()]).expect(201)).body as Published;
      expect(view.renders.map((r) => [r.width, r.height])).toEqual([[2400, 1200], [2400, 1200], [60, 30]]);
      const text = JSON.stringify(view);
      for (const own of [a.id, b.id, keyOf(a.url), keyOf(b.url)]) expect(text).not.toContain(own);
      for (const r of [a, b]) await remove(s, r.id).expect(204);
      const share = (await t.http().post(`${api}/projects/${s.projectId}/shares`).set(as(s.u)).send({}).expect(201)).body as { token: string };
      const seen = (await t.http().get(`${api}/public/project-shares/${share.token}`).expect(200)).body as { presentation: Published };
      expect(seen.presentation.renders).toEqual(view.renders);
      for (const { url } of view.renders.slice(0, 2)) {
        const answer = await fetch(url);
        expect([answer.status, answer.headers.get('content-type'), answer.headers.get('cache-control')]).toEqual([200, 'image/webp', 'public, max-age=86400']);
      }
      expect(await inStorage(s.u)).toHaveLength(3);
      await job();
      expect(await inStorage(s.u)).toHaveLength(3);
    });

    it('foreign, unknown and repeated ids, and more than 12 pictures together, are refused before anything is stored', async () => {
      const [s, other] = [await withSet(), await withSet()];
      const mine: Render[] = [];
      for (let i = 0; i < 2; i++) mine.push(await stored(s, { position: String(i) }));
      const theirs = await stored(other);
      const own = await setup(s.u);
      const elsewhere = await stored(own); // the same designer, another project
      const before = await inStorage(s.u);
      const small = await canvas(10, 10).jpeg().toBuffer();
      for (const ids of [[theirs.id], [randomUUID()], [mine[0]!.id, elsewhere.id]])
        expect((await publish(s, ids).expect(404)).body).toMatchObject({ code: 'NOT_FOUND', details: { field: 'renderIds' } });
      for (const [ids, count] of [[[mine[0]!.id, mine[0]!.id], 0], [['x'], 0], ['x', 0], [Array.from({ length: 13 }, () => randomUUID()), 0], [mine.map((r) => r.id), 11]] as const)
        expect((await publish(s, ids, Array.from({ length: count }, () => small)).expect(400)).body).toMatchObject({ code: 'VALIDATION_FAILED' });
      const bad = await publish(s, [mine[0]!.id], [small, Buffer.from('not an image')]).expect(400);
      expect(bad.body).toMatchObject({ code: 'INVALID_IMAGE', details: { index: 1 } });
      expect(await inStorage(s.u)).toEqual(before);
      expect(((await publish(s, mine.map((r) => r.id), Array.from({ length: 10 }, () => small)).expect(201)).body as Published).renders).toHaveLength(12);
    });

    it('a picture deleted between the check and the copy is a 404, a failed copy a 503; both leave nothing behind', async () => {
      const s = await withSet();
      const [a, b] = [await stored(s), await stored(s)];
      const real = storage.copyPresentationObject.bind(storage);
      const small = await canvas(10, 10).jpeg().toBuffer();
      const before = await inStorage(s.u);
      const copy = vi.spyOn(storage, 'copyPresentationObject').mockImplementation(async (...args) => {
        if (args[0] === keyOf(b.url)) throw new Error('timed out');
        return real(...args);
      });
      expect((await publish(s, [a.id, b.id], [small]).expect(503)).body).toMatchObject({ code: 'RENDER_COPY_FAILED' });
      expect(await inStorage(s.u)).toEqual(before);
      copy.mockImplementation(async (...args) => {
        if (args[0] === keyOf(b.url)) await remove(s, b.id).expect(204);
        return real(...args); // storage itself has no source for the copy
      });
      expect((await publish(s, [a.id, b.id], [small]).expect(404)).body).toMatchObject({ code: 'NOT_FOUND', details: { field: 'renderIds' } });
      await job();
      expect([await records(s.u), await inStorage(s.u)]).toEqual([[], [keyOf(a.url), keyOf(a.thumbUrl)].sort()]);
      expect(await t.prisma.projectPresentation.count({ where: { projectId: s.projectId } })).toBe(0);
    });
  });
});
