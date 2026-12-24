import { randomUUID } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client';
import { photoQueue } from '../src/projects/image-step';
import { UPLOAD_PREFIX } from '../src/projects/presentation-uploads';
import { presentationPrefix } from '../src/projects/presentation.views';
import { MAX_RENDER_BYTES } from '../src/projects/presentations.service';
import { StorageService } from '../src/storage/storage.service';
import { adminToken, assignPlan, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): client presentations. Acceptance (ClickUp z8tj1j61x9): the client
 * approves 3 products and comments on 1 through the link; the designer sees it on the project.
 */
describe('client presentations (PRO-V1-5)', () => {
  let t: TestApp;
  let storage: StorageService;
  const api = '/api/v1';
  const users: string[] = [];
  const stamp = unique('pres');
  let vendorEmail = '';
  let vendorId = '';
  let categoryId = '';
  const prod = { sofa: '', table: '', chair: '', floor: '' };

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(planCode = 'user_pro_monthly'): Promise<User> {
    const u = await registerUser(t, { name: 'Tasarımcı Test' });
    if (planCode) await assignPlan(t, u.accessToken, planCode);
    const row = await t.prisma.user.update({ where: { email: u.email }, data: { emailVerified: true } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const as = (u: User) => bearer(u.accessToken);

  const square = [[0, 0], [5, 0], [5, 4], [0, 4]];
  async function home(u: User, name = 'Salon') {
    const res = await t.http().post(`${api}/homes/capture/rooms`).set(as(u)).send({
      captureKey: randomUUID(), name, ceilingHeight: 2.6, floorPolygon: square, openings: [], capturedObjects: [],
      consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0,
    }).expect(201);
    return res.body as { homeId: string; room: { id: string } };
  }
  const item = (id: string, productId: string, x: number) => ({
    id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  });
  async function seed(designId: string, patch: Record<string, unknown>) {
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: designId } });
    await t.prisma.design.update({ where: { id: designId }, data: { scene: { ...(row.scene as Record<string, unknown>), ...patch } as unknown as Prisma.InputJsonValue } });
  }

  /** A Pro designer with a project, a linked home, a set whose member holds sofa ×2, table, chair and a floor finish, and a live link. */
  async function setup() {
    const designer = await user();
    const h = await home(designer);
    const project = (await t.http().post(`${api}/projects`).set(as(designer)).send({ name: `Ayşe H. ${stamp}`, client: { name: 'Ayşe H.', email: 'ayse@example.test' } }).expect(201)).body as { id: string };
    await t.http().put(`${api}/projects/${project.id}/homes/${h.homeId}`).set(as(designer)).expect(200);
    const set = (await t.http().post(`${api}/homes/${h.homeId}/designs`).set(as(designer)).send({ name: 'Konsept 1' }).expect(201)).body as { id: string };
    const member = (await t.http().put(`${api}/home-designs/${set.id}/members/${h.room.id}`).set(as(designer)).expect(200)).body as { designId: string };
    await seed(member.designId, {
      items: [item('s1', prod.sofa, 1), item('s2', prod.sofa, 2.5), item('t', prod.table, 4), item('c', prod.chair, 3)],
      floor: { key: 'floor/fayans', productId: prod.floor },
    });
    const share = (await t.http().post(`${api}/projects/${project.id}/shares`).set(as(designer)).send({}).expect(201)).body as { id: string; token: string };
    return { designer, home: h, project, set, designId: member.designId, share };
  }

  const png = () => sharp({ create: { width: 3200, height: 1800, channels: 3, background: '#a0a0a0' } }).png().toBuffer();
  const SVG = '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297"><path d="M10 10H400V280H10Z"/><text x="20" y="20">Salon</text></svg>';
  type Item = { key: string; name: string; kind: string; quantity: number; status: string | null; comments: { body: string; authorName: string | null }[] };
  type Detail = {
    version: number; title: string; unseen: boolean; counts: { approved: number; changesRequested: number; comments: number };
    renders: { url: string; width: number; height: number }[]; plans: { level: string; url: string }[]; rooms: { name: string; items: Item[]; quoteOnly: string[] }[];
  };
  let image: Buffer;
  function publish(u: User, projectId: string, setId: string, opts: { renders?: number; svg?: string; title?: string } = {}) {
    let req = t.http().post(`${api}/projects/${projectId}/presentations`).set(as(u))
      .field('meta', JSON.stringify({ homeDesignId: setId, title: opts.title ?? 'İlk sunum', note: 'Salon önerisi', planLevels: ['Zemin kat'] }));
    for (let i = 0; i < (opts.renders ?? 1); i++) req = req.attach('renders', image, { filename: `r${i}.png`, contentType: 'image/png' });
    return req.attach('plans', Buffer.from(opts.svg ?? SVG), { filename: 'plan.svg', contentType: 'image/svg+xml' });
  }
  const respond = (token: string, body: Record<string, unknown>) => t.http().post(`${api}/public/project-shares/${token}/responses`).send(body);
  const keyOf = (url: string) => url.slice(storage.publicUrlFor('').length);
  const items = (d: Detail) => d.rooms.flatMap((r) => r.items);

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(StorageService);
    image = await png();
    const v = await registerVendor(t, `Sunum Mobilya ${stamp}`);
    vendorEmail = v.email;
    const admin = await adminToken(t);
    vendorId = (await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200)).body.id as string;
    await t.http().post(`${api}/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    categoryId = (await t.prisma.category.create({ data: { name: `Sunum ${stamp}`, slug: `sunum-${stamp}`, depth: 2 } })).id;
    const make = async (key: keyof typeof prod, price: number, extra: Record<string, unknown> = {}) => {
      prod[key] = (await t.prisma.product.create({
        data: { vendorId, categoryId, name: `${key} ${stamp}`, slug: `${key}-${stamp}`, status: 'ACTIVE', price, width: 1, depth: 0.6, height: 0.8, ...extra } as never,
      })).id;
    };
    await make('sofa', 25000);
    await make('table', 8000);
    await make('chair', 3000);
    await make('floor', 400, { kind: 'SURFACE', width: 1, depth: 1, height: 0.01, surface: { create: { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 0.6, repeatHeight: 0.6, colorMapUrl: 'https://example.invalid/c.jpg' } } });
    await t.prisma.productImage.create({ data: { productId: prod.sofa, objectKey: `x/${stamp}.webp`, url: `https://cdn.example.invalid/${stamp}-sofa.webp`, sortOrder: 0 } });
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.prisma.product.deleteMany({ where: { vendorId } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.prisma.user.deleteMany({ where: { email: vendorEmail } });
    await t.close();
  });

  it('acceptance: the client approves 3 items and comments on 1 through the link; the designer sees them, unseen then seen', async () => {
    const s = await setup();
    const before = (await t.http().get(`${api}/public/project-shares/${s.share.token}`).expect(200)).body;
    expect(before.presentation).toBeNull();

    const pub = (await publish(s.designer, s.project.id, s.set.id).expect(201)).body as Detail;
    expect(pub).toMatchObject({ version: 1, title: 'İlk sunum', unseen: false, counts: { approved: 0, changesRequested: 0, comments: 0 } });
    expect(pub.renders).toHaveLength(1);
    expect(pub.renders[0]).toMatchObject({ width: 2400, height: 1350 }); // longest side capped at 2400
    expect(pub.plans).toEqual([{ level: 'Zemin kat', url: expect.stringMatching(/plan-1\.svg$/) }]);
    expect(await storage.exists(keyOf(pub.renders[0]!.url))).toBe(true);
    const all = items(pub);
    expect(all.map((i) => [i.kind, i.name, i.quantity])).toEqual([
      ['product', `sofa ${stamp}`, 2],
      ['product', `table ${stamp}`, 1],
      ['product', `chair ${stamp}`, 1],
      ['surface', `floor ${stamp}`, expect.any(Number)],
    ]);
    expect(all[0]).toMatchObject({ imageUrl: `https://cdn.example.invalid/${stamp}-sofa.webp`, vendorName: `Sunum Mobilya ${stamp}`, unitPrice: 25000, total: 50000 });

    // The client's view: the latest version, no ids, no contact data.
    const view = (await t.http().get(`${api}/public/project-shares/${s.share.token}`).expect(200)).body;
    expect(view.presentation).toMatchObject({ version: 1, title: 'İlk sunum', homeName: 'Salon', rooms: [{ items: expect.any(Array) }] });
    const raw = JSON.stringify(view);
    for (const secret of ['ayse@example.test', s.project.id, s.set.id, s.home.room.id, s.designer.id, s.designer.email]) expect(raw).not.toContain(secret);

    const [sofa, table, chair, floor] = all;
    for (const it of [sofa!, table!, chair!]) {
      const r = (await respond(s.share.token, { version: 1, itemKey: it.key, kind: 'APPROVED', authorName: 'Ayşe' }).expect(201)).body;
      expect(r).toMatchObject({ itemKey: it.key, status: 'APPROVED', comments: [] });
    }
    const c = (await respond(s.share.token, { version: 1, itemKey: floor!.key, kind: 'COMMENT', body: 'Bir ton açık olabilir mi?', authorName: 'Ayşe' }).expect(201)).body;
    expect(c).toMatchObject({ status: null, comments: [{ kind: 'COMMENT', body: 'Bir ton açık olabilir mi?', authorName: 'Ayşe' }] });

    // The designer: counts and the badge, then the version marks it seen.
    const list = (await t.http().get(`${api}/projects/${s.project.id}/presentations`).set(as(s.designer)).expect(200)).body as Detail[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ version: 1, unseen: true, counts: { approved: 3, changesRequested: 0, comments: 1 } });
    const projects = (await t.http().get(`${api}/projects`).set(as(s.designer)).expect(200)).body as { id: string; presentationUnseen: boolean }[];
    expect(projects.find((p) => p.id === s.project.id)?.presentationUnseen).toBe(true);
    const detail = (await t.http().get(`${api}/projects/${s.project.id}/presentations/1`).set(as(s.designer)).expect(200)).body as Detail;
    expect(items(detail).map((i) => i.status)).toEqual(['APPROVED', 'APPROVED', 'APPROVED', null]);
    expect(items(detail)[3]!.comments.map((x) => x.body)).toEqual(['Bir ton açık olabilir mi?']);
    await t.http().post(`${api}/projects/${s.project.id}/presentations/1/seen`).set(as(s.designer)).expect(204);
    expect(((await t.http().get(`${api}/projects/${s.project.id}`).set(as(s.designer)).expect(200)).body as { presentationUnseen: boolean }).presentationUnseen).toBe(false);

    // One mail for these answers, with the counts and never the client's words.
    const mails = t.mail.sent.filter((m) => m.to === s.designer.email && m.subject.includes(stamp));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain('1 onay'); // sent on the first answer
    expect(mails[0]!.text).not.toContain('Bir ton açık');

    // A change request later moves the status; a new answer shows the badge again.
    await respond(s.share.token, { version: 1, itemKey: sofa!.key, kind: 'CHANGES_REQUESTED', body: 'Gri olsun' }).expect(201);
    const again = (await t.http().get(`${api}/projects/${s.project.id}/presentations`).set(as(s.designer)).expect(200)).body as Detail[];
    expect(again[0]).toMatchObject({ unseen: true, counts: { approved: 2, changesRequested: 1, comments: 2 } });
    expect(t.mail.sent.filter((m) => m.to === s.designer.email && m.subject.includes(stamp))).toHaveLength(1); // 30-minute throttle
  });

  it('bad answers: a comment without text 400, an unknown item or version 404, a dead link 404', async () => {
    const s = await setup();
    const pub = (await publish(s.designer, s.project.id, s.set.id).expect(201)).body as Detail;
    const key = items(pub)[0]!.key;
    await respond(s.share.token, { version: 1, itemKey: key, kind: 'COMMENT' }).expect(400);
    await respond(s.share.token, { version: 1, itemKey: key, kind: 'APPROVED', extra: 1 }).expect(400);
    await respond(s.share.token, { version: 1, itemKey: 'nope', kind: 'APPROVED' }).expect(404);
    await respond(s.share.token, { version: 2, itemKey: key, kind: 'APPROVED' }).expect(404);
    await respond('x'.repeat(43), { version: 1, itemKey: key, kind: 'APPROVED' }).expect(404);
    await t.http().delete(`${api}/project-shares/${s.share.id}`).set(as(s.designer)).expect(204);
    await respond(s.share.token, { version: 1, itemKey: key, kind: 'APPROVED' }).expect(404);
  });

  it('a version is frozen: changing the design leaves it as published; a newer version supersedes it for the client', async () => {
    const s = await setup();
    const v1 = (await publish(s.designer, s.project.id, s.set.id).expect(201)).body as Detail;
    await seed(s.designId, { items: [item('t', prod.table, 4)] });
    const still = (await t.http().get(`${api}/projects/${s.project.id}/presentations/1`).set(as(s.designer)).expect(200)).body as Detail;
    expect(items(still).map((i) => i.key)).toEqual(items(v1).map((i) => i.key));

    const v2 = (await publish(s.designer, s.project.id, s.set.id, { title: 'Revize' }).expect(201)).body as Detail;
    expect(v2.version).toBe(2);
    expect(items(v2).filter((i) => i.kind === 'product').map((i) => i.name)).toEqual([`table ${stamp}`]);
    const res = await respond(s.share.token, { version: 1, itemKey: items(v1)[0]!.key, kind: 'APPROVED' }).expect(409);
    expect(res.body).toMatchObject({ code: 'PRESENTATION_SUPERSEDED' });
    const view = (await t.http().get(`${api}/public/project-shares/${s.share.token}`).expect(200)).body;
    expect(view.presentation).toMatchObject({ version: 2, title: 'Revize' });
    const list = (await t.http().get(`${api}/projects/${s.project.id}/presentations`).set(as(s.designer)).expect(200)).body as Detail[];
    expect(list.map((p) => p.version)).toEqual([2, 1]);
  });

  it('Pro gate 403; another user’s project, an unlinked set and an unknown version 404; an unsafe plan or bad image 400', async () => {
    const s = await setup();
    const free = await user('');
    const freeRes = await publish(free, s.project.id, s.set.id).expect(403);
    expect(freeRes.body).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
    const stranger = await user();
    await publish(stranger, s.project.id, s.set.id).expect(404);
    await t.http().get(`${api}/projects/${s.project.id}/presentations`).set(as(stranger)).expect(404);
    await t.http().get(`${api}/projects/${s.project.id}/presentations/1`).set(as(s.designer)).expect(404);
    await t.http().post(`${api}/projects/${s.project.id}/presentations/1/seen`).set(as(s.designer)).expect(404);

    const loose = await home(s.designer, 'Başka ev');
    const otherSet = (await t.http().post(`${api}/homes/${loose.homeId}/designs`).set(as(s.designer)).send({ name: 'Bağlı değil' }).expect(201)).body as { id: string };
    await publish(s.designer, s.project.id, otherSet.id).expect(404);

    const bad = await publish(s.designer, s.project.id, s.set.id, { svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' }).expect(400);
    expect(bad.body).toMatchObject({ code: 'INVALID_PLAN', details: { reason: 'element' } });
    await t.http().post(`${api}/projects/${s.project.id}/presentations`).set(as(s.designer))
      .field('meta', JSON.stringify({ homeDesignId: s.set.id, title: 'X' }))
      .attach('renders', Buffer.from('not an image'), { filename: 'r.png', contentType: 'image/png' })
      .expect(400);
    await t.http().post(`${api}/projects/${s.project.id}/presentations`).set(as(s.designer))
      .field('meta', JSON.stringify({ homeDesignId: s.set.id, title: '' }))
      .expect(400);
    expect(await t.prisma.projectPresentation.count({ where: { projectId: s.project.id } })).toBe(0);
  });

  describe('renders and the shared image step (docs/tasks/pro/PRO-PRESENTATION-IMAGE-STEP.md)', () => {
    const realTmp = process.env.TMPDIR;
    let tmp = '';
    beforeAll(() => { process.env.TMPDIR = tmp = mkdtempSync(join(tmpdir(), 'pres-e2e-')); });
    afterAll(() => {
      if (realTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = realTmp;
      rmSync(tmp, { recursive: true, force: true });
    });
    /** The temporary folders of uploads that exist now. */
    const uploads = () => readdirSync(tmp).filter((name) => name.startsWith(UPLOAD_PREFIX));
    const picture = (width = 60, height = 30) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });
    /** Renders under the names and types given, without plans. */
    const send = (u: User, projectId: string, setId: string, renders: [Buffer, string?][]) => {
      let req = t.http().post(`${api}/projects/${projectId}/presentations`).set(as(u)).field('meta', JSON.stringify({ homeDesignId: setId, title: 'Render' }));
      for (const [i, [body, contentType = 'image/png']] of renders.entries()) req = req.attach('renders', body, { filename: `r${i}`, contentType });
      return req;
    };

    it('stores what the snapshot says: by content, turned by its EXIF, with the size of the file', async () => {
      const s = await setup();
      const turned = await picture(3200, 1600).withMetadata({ orientation: 6 }).jpeg().toBuffer();
      const pub = (await send(s.designer, s.project.id, s.set.id, [[turned, 'text/plain'], [await picture().webp().toBuffer(), 'image/png']]).expect(201)).body as Detail;
      expect(pub.renders.map((r) => [r.width, r.height])).toEqual([[1200, 2400], [60, 30]]);
      for (const r of pub.renders) {
        const meta = await sharp((await storage.readObject(keyOf(r.url), MAX_RENDER_BYTES))!).metadata();
        expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(['webp', r.width, r.height, undefined]);
      }
    });

    it('a refused file is named by its place; a file above 10 MB is 413; a full line is 429; nothing is stored and no version is made', async () => {
      const s = await setup();
      const good = await picture().png().toBuffer();
      const complex = await picture(4000, 2600).png({ progressive: true }).toBuffer();
      const prefix = presentationPrefix(s.designer.id, s.project.id);
      const nothing = async () => {
        expect(await storage.listKeys(prefix)).toEqual([]);
        expect(uploads()).toEqual([]);
        expect(await t.prisma.projectPresentation.count({ where: { projectId: s.project.id } })).toBe(0);
      };
      const bad = await send(s.designer, s.project.id, s.set.id, [[good], [await picture().gif().toBuffer()], [complex]]).expect(400);
      expect(bad.body).toMatchObject({ code: 'INVALID_IMAGE', details: { index: 1 } });
      const heavy = await send(s.designer, s.project.id, s.set.id, [[good], [good], [complex]]).expect(400);
      expect(heavy.body).toMatchObject({ code: 'PHOTO_TOO_COMPLEX', details: { index: 2 } });
      const large = await send(s.designer, s.project.id, s.set.id, [[good], [Buffer.alloc(MAX_RENDER_BYTES + 1)]]).expect(413);
      expect(large.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
      expect((large.body as { details?: { index?: number } }).details?.index).toBeUndefined();
      await nothing();

      let open!: () => void;
      const wait = new Promise<void>((r) => { open = r; });
      const others = ['a', 'b', 'c'].map((owner) => photoQueue.batch(owner, () => wait));
      const logged = vi.spyOn(Logger.prototype, 'error');
      const busy = await send(s.designer, s.project.id, s.set.id, [[good]]).expect(429);
      expect(busy.body).toMatchObject({ code: 'PHOTO_BUSY' });
      expect(logged).not.toHaveBeenCalled();
      logged.mockRestore();
      await nothing();
      open();
      await Promise.all(others);
      expect((await send(s.designer, s.project.id, s.set.id, [[good]]).expect(201)).body).toMatchObject({ version: 1 });
      expect(uploads()).toEqual([]);
    });

    it('two publishes at once: both are published, the second after a short wait', async () => {
      const [a, b] = [await setup(), await setup()];
      const files: [Buffer][] = [[await picture(3200, 1600).png().toBuffer()], [await picture().png().toBuffer()]];
      const both = await Promise.all([a, b].map((s) => send(s.designer, s.project.id, s.set.id, files).expect(201)));
      for (const res of both) expect((res.body as Detail).renders.map((r) => r.width)).toEqual([2400, 60]);
      expect(uploads()).toEqual([]);
    });

    it('a client that leaves while its publish waits gets no version, and its place is free', async () => {
      const s = await setup();
      let open!: () => void;
      const other = photoQueue.batch('a', () => new Promise<void>((r) => { open = r; }));
      const good = await picture().png().toBuffer();
      const batch = vi.spyOn(photoQueue, 'batch');
      const req = send(s.designer, s.project.id, s.set.id, [[good]]);
      const answer = req.then(() => 'answered', () => 'left');
      await vi.waitFor(() => expect(batch).toHaveBeenCalledTimes(1), 10_000);
      expect(uploads()).toHaveLength(1);
      req.abort();
      await vi.waitFor(() => expect(uploads()).toEqual([]), 10_000); // the other publish still prepares
      batch.mockRestore();
      open();
      await other;
      expect(await t.prisma.projectPresentation.count({ where: { projectId: s.project.id } })).toBe(0);
      expect((await send(s.designer, s.project.id, s.set.id, [[good]]).expect(201)).body).toMatchObject({ version: 1 });
      void answer;
    });

    it('no file is received without a session, for another user’s project, without the plan or for a wrong id', async () => {
      const s = await setup();
      const [stranger, free] = [await user(), await user('')];
      const file: [Buffer][] = [[Buffer.alloc(1_000_000)]];
      const written = vi.spyOn(fs, 'createWriteStream');
      await t.http().post(`${api}/projects/${s.project.id}/presentations`).attach('renders', file[0]![0], 'a.png').expect(401);
      await send(stranger, s.project.id, s.set.id, file).expect(404);
      expect((await send(free, s.project.id, s.set.id, file).expect(403)).body).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
      await send(s.designer, 'x', s.set.id, file).expect(400);
      expect(written).not.toHaveBeenCalled();
      expect((await send(s.designer, s.project.id, s.set.id, file).expect(400)).body).toMatchObject({ code: 'INVALID_IMAGE' });
      expect(written).toHaveBeenCalledTimes(1);
      written.mockRestore();
      expect(uploads()).toEqual([]);
    });

    it('the start of the API clears what an ended process left', async () => {
      const old = join(tmp, `${UPLOAD_PREFIX}999999999-abc`);
      mkdirSync(old);
      const second = await createTestApp();
      expect(existsSync(old)).toBe(false);
      await second.close();
    });
  });

  it('deleting the project removes its presentations, answers and stored files', async () => {
    const s = await setup();
    const pub = (await publish(s.designer, s.project.id, s.set.id).expect(201)).body as Detail;
    await respond(s.share.token, { version: 1, itemKey: items(pub)[0]!.key, kind: 'APPROVED' }).expect(201);
    await t.http().delete(`${api}/projects/${s.project.id}`).set(as(s.designer)).expect(204);
    expect(await t.prisma.projectPresentation.count({ where: { projectId: s.project.id } })).toBe(0);
    expect(await storage.exists(keyOf(pub.renders[0]!.url))).toBe(false);
    expect(await storage.exists(keyOf(pub.plans[0]!.url))).toBe(false);
  });
});
