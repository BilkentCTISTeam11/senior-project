import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assignPlan, bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * PRO-V1-2 (docs/tasks/pro/PRO-V1-2-client-projects.md): clients and client projects. Acceptance (ClickUp z8tj1j61x6):
 * a Pro user opens and manages two separate projects for two clients; another user cannot reach them.
 */
describe('client projects (PRO-V1-2)', () => {
  let t: TestApp;
  const api = '/api/v1';
  const users: string[] = [];

  type User = Awaited<ReturnType<typeof registerUser>> & { id: string };
  async function user(planCode?: string): Promise<User> {
    const u = await registerUser(t, { name: 'Tasarımcı Test' });
    if (planCode) await assignPlan(t, u.accessToken, planCode);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    users.push(row.id);
    return { ...u, id: row.id };
  }
  const pro = () => user('user_pro_monthly');
  const as = (u: User) => bearer(u.accessToken);
  async function rect(u: User, name = 'Salon') {
    const res = await t.http().post(`${api}/rooms/rect`).set(as(u)).send({ name, width: 4, depth: 3, ceilingHeight: 2.6 }).expect(201);
    return res.body as { id: string; homeId: string };
  }
  const createProject = (u: User, body: Record<string, unknown>) => t.http().post(`${api}/projects`).set(as(u)).send(body);
  const detail = async (u: User, id: string) => (await t.http().get(`${api}/projects/${id}`).set(as(u)).expect(200)).body;
  const link = (u: User, id: string, homeId: string) => t.http().put(`${api}/projects/${id}/homes/${homeId}`).set(as(u));

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    if (t) {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      await t.close();
    }
  });

  it('acceptance: a Pro user manages two projects for two clients; another user reaches none of them', async () => {
    const designer = await pro();
    const homeA = await rect(designer, 'Ayşe salon');
    const homeB = await rect(designer, 'Mehmet salon');

    const a = (await createProject(designer, { name: 'Ayşe H. — Çankaya daire', client: { name: 'Ayşe H.', email: 'ayse@example.test', phone: '+90 555 000 00 01' } }).expect(201)).body;
    const b = (await createProject(designer, { name: 'Mehmet K. — Bahçeli ofis', client: { name: 'Mehmet K.' }, status: 'ON_HOLD' }).expect(201)).body;
    expect(a).toMatchObject({ status: 'ACTIVE', client: { name: 'Ayşe H.', email: 'ayse@example.test', phone: '+90 555 000 00 01' }, homes: [] });
    expect(b.client.id).not.toBe(a.client.id);

    await link(designer, a.id, homeA.homeId).expect(200);
    await link(designer, a.id, homeA.homeId).expect(200); // idempotent
    await link(designer, b.id, homeB.homeId).expect(200);
    const set = (await t.http().post(`${api}/homes/${homeA.homeId}/designs`).set(as(designer)).send({ name: 'Konsept 1' }).expect(201)).body;
    const standalone = (await t.http().post(`${api}/designs`).set(as(designer)).send({ roomId: homeB.id, name: 'Ofis taslak' }).expect(201)).body;

    const da = await detail(designer, a.id);
    expect(da.homes).toHaveLength(1);
    expect(da.homes[0]).toMatchObject({ id: homeA.homeId, name: 'Ayşe salon', spaceCount: 1, primaryRoomId: homeA.id });
    expect(da.homes[0].designSets.map((s: { id: string }) => s.id)).toEqual([set.id]);
    const db = await detail(designer, b.id);
    expect(db.homes[0].designs.map((d: { id: string }) => d.id)).toContain(standalone.id);
    expect(db.homes[0].designs.find((d: { id: string }) => d.id === standalone.id)).toMatchObject({ roomId: homeB.id, roomName: 'Mehmet salon' });

    const list = (await t.http().get(`${api}/projects`).set(as(designer)).expect(200)).body as { id: string; homeCount: number }[];
    expect(list.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
    expect(list.every((p) => p.homeCount === 1)).toBe(true);
    const onHold = (await t.http().get(`${api}/projects?status=ON_HOLD`).set(as(designer)).expect(200)).body as { id: string }[];
    expect(onHold.map((p) => p.id)).toEqual([b.id]);
    const clients = (await t.http().get(`${api}/clients`).set(as(designer)).expect(200)).body as { name: string; projectCount: number }[];
    expect(clients.map((c) => [c.name, c.projectCount])).toEqual([['Ayşe H.', 1], ['Mehmet K.', 1]]);

    // Manage: rename, status, move a client, unlink.
    const renamed = (await t.http().patch(`${api}/projects/${a.id}`).set(as(designer)).send({ name: 'Ayşe H. — revize', status: 'COMPLETED', note: 'Teslim edildi' }).expect(200)).body;
    expect(renamed).toMatchObject({ name: 'Ayşe H. — revize', status: 'COMPLETED', note: 'Teslim edildi' });

    // Another Pro user: every read and write on the designer's rows is 404, and the lists are empty.
    const other = await pro();
    const otherHome = await rect(other, 'Başka ev');
    expect((await t.http().get(`${api}/projects`).set(as(other)).expect(200)).body).toEqual([]);
    expect((await t.http().get(`${api}/clients`).set(as(other)).expect(200)).body).toEqual([]);
    for (const id of [a.id, b.id]) {
      expect((await t.http().get(`${api}/projects/${id}`).set(as(other)).expect(404)).body.code).toBe('NOT_FOUND');
      await t.http().patch(`${api}/projects/${id}`).set(as(other)).send({ name: 'x' }).expect(404);
      await t.http().delete(`${api}/projects/${id}`).set(as(other)).expect(404);
      await link(other, id, otherHome.homeId).expect(404);
      await t.http().delete(`${api}/projects/${id}/homes/${homeA.homeId}`).set(as(other)).expect(404);
      await t.http().post(`${api}/projects/${id}/shares`).set(as(other)).send({}).expect(404);
      await t.http().get(`${api}/projects/${id}/shares`).set(as(other)).expect(404);
    }
    await t.http().patch(`${api}/clients/${a.client.id}`).set(as(other)).send({ name: 'x' }).expect(404);
    await t.http().delete(`${api}/clients/${a.client.id}`).set(as(other)).expect(404);
    // The other user's project cannot take the designer's home or client.
    const own = (await createProject(other, { name: 'Kendi işim' }).expect(201)).body;
    await link(other, own.id, homeA.homeId).expect(404);
    await createProject(other, { name: 'Çalıntı', clientId: a.client.id }).expect(404);
    await t.http().patch(`${api}/projects/${own.id}`).set(as(other)).send({ clientId: a.client.id }).expect(404);
    // Nothing of the designer's changed.
    expect((await detail(designer, a.id)).homes).toHaveLength(1);
    expect((await detail(designer, b.id)).name).toBe('Mehmet K. — Bahçeli ofis');
  });

  it('Pro gate: Free and Plus cannot create a project or a client; vendors are refused; a downgrade keeps existing projects', async () => {
    for (const plan of [undefined, 'user_plus_monthly']) {
      const u = await user(plan);
      const res = await createProject(u, { name: 'Deneme' }).expect(403);
      expect(res.body).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
      await t.http().post(`${api}/clients`).set(as(u)).send({ name: 'Müşteri' }).expect(403);
      expect((await t.http().get(`${api}/projects`).set(as(u)).expect(200)).body).toEqual([]);
    }
    const vendor = await registerVendor(t, `Proje vendor ${randomUUID().slice(0, 8)}`);
    await t.http().get(`${api}/projects`).set(bearer(vendor.accessToken)).expect(403);
    await t.prisma.user.deleteMany({ where: { email: vendor.email } });

    const u = await pro();
    const p = (await createProject(u, { name: 'Önce Pro' }).expect(201)).body;
    await assignPlan(t, u.accessToken, 'user_free');
    await t.http().patch(`${api}/projects/${p.id}`).set(as(u)).send({ status: 'ARCHIVED' }).expect(200);
    const home = await rect(u);
    await link(u, p.id, home.homeId).expect(200);
    await createProject(u, { name: 'Sonra' }).expect(403);
  });

  it('home links: one project per home, deleted homes are hidden, unlink keeps the home; validation', async () => {
    const u = await pro();
    const p1 = (await createProject(u, { name: 'P1' }).expect(201)).body;
    const p2 = (await createProject(u, { name: 'P2' }).expect(201)).body;
    const home = await rect(u, 'Mutfak');
    await link(u, p1.id, home.homeId).expect(200);
    expect((await link(u, p2.id, home.homeId).expect(409)).body.code).toBe('HOME_IN_OTHER_PROJECT');
    await link(u, p1.id, randomUUID()).expect(404);

    const unlinked = (await t.http().delete(`${api}/projects/${p1.id}/homes/${home.homeId}`).set(as(u)).expect(200)).body;
    expect(unlinked.homes).toEqual([]);
    await t.http().delete(`${api}/projects/${p1.id}/homes/${home.homeId}`).set(as(u)).expect(200); // idempotent
    await t.http().get(`${api}/homes/${home.homeId}`).set(as(u)).expect(200); // the home is untouched
    await link(u, p2.id, home.homeId).expect(200);

    // Deleting the only room deletes the home: the project hides it, then the home can no longer be linked.
    await t.http().delete(`${api}/rooms/${home.id}`).set(as(u)).expect(204);
    expect((await detail(u, p2.id)).homes).toEqual([]);
    expect(((await t.http().get(`${api}/projects`).set(as(u)).expect(200)).body as { id: string; homeCount: number }[]).find((p) => p.id === p2.id)!.homeCount).toBe(0);

    // Deleting a project keeps its homes.
    const kept = await rect(u, 'Yatak odası');
    await link(u, p1.id, kept.homeId).expect(200);
    await t.http().delete(`${api}/projects/${p1.id}`).set(as(u)).expect(204);
    await t.http().get(`${api}/projects/${p1.id}`).set(as(u)).expect(404);
    await t.http().get(`${api}/homes/${kept.homeId}`).set(as(u)).expect(200);

    // Validation.
    await createProject(u, { name: '' }).expect(400);
    await createProject(u, { name: 'x', status: 'DONE' }).expect(400);
    await createProject(u, { name: 'x', client: { name: 'A', email: 'not-an-email' } }).expect(400);
    await createProject(u, { name: 'x', client: { name: 'A', phone: 'call me' } }).expect(400);
    await createProject(u, { name: 'x', clientId: randomUUID(), client: { name: 'A' } }).expect(400);
    await t.http().patch(`${api}/projects/${p2.id}`).set(as(u)).send({}).expect(400);
    // Review: null on a required column and an array for `client` are 400, never a 500.
    await t.http().patch(`${api}/projects/${p2.id}`).set(as(u)).send({ name: null }).expect(400);
    await t.http().patch(`${api}/projects/${p2.id}`).set(as(u)).send({ status: null }).expect(400);
    await createProject(u, { name: 'x', client: [] }).expect(400);
    await createProject(u, { name: 'x', client: [{ name: 'a' }] }).expect(400);
    await createProject(u, { name: 'x', client: {} }).expect(400);
    await t.http().get(`${api}/projects/not-a-uuid`).set(as(u)).expect(400);
  });

  it('clients: create, edit (blank clears), reuse across projects, in-use refusal, unlink then delete', async () => {
    const u = await pro();
    const c = (await t.http().post(`${api}/clients`).set(as(u)).send({ name: 'Zeynep', email: 'z@example.test', note: 'Kapı kodu yok' }).expect(201)).body;
    const edited = (await t.http().patch(`${api}/clients/${c.id}`).set(as(u)).send({ phone: '0312 000 00 00', note: '' }).expect(200)).body;
    expect(edited).toMatchObject({ name: 'Zeynep', email: 'z@example.test', phone: '0312 000 00 00', note: null });
    const p1 = (await createProject(u, { name: 'Salon', clientId: c.id }).expect(201)).body;
    await createProject(u, { name: 'Banyo', clientId: c.id }).expect(201);
    expect((await t.http().delete(`${api}/clients/${c.id}`).set(as(u)).expect(409)).body.code).toBe('CLIENT_IN_USE');
    expect((await t.http().patch(`${api}/projects/${p1.id}`).set(as(u)).send({ clientId: null }).expect(200)).body.client).toBeNull();
    await t.prisma.project.deleteMany({ where: { userId: u.id, clientId: c.id } });
    await t.http().patch(`${api}/clients/${c.id}`).set(as(u)).send({ name: null }).expect(400);
    await t.http().delete(`${api}/clients/${c.id}`).set(as(u)).expect(204);
    await t.http().delete(`${api}/clients/${c.id}`).set(as(u)).expect(404);
    // The database holds the owner rule too: a project cannot point at another user's client.
    const other = await pro();
    const foreign = (await t.http().post(`${api}/clients`).set(as(other)).send({ name: 'Yabancı' }).expect(201)).body;
    await expect(t.prisma.project.update({ where: { id: p1.id }, data: { clientId: foreign.id } })).rejects.toThrow();
  });

  it('B1: share response includes tokenHint (last 4 chars); B13: listShares includes inactive shares', async () => {
    const u = await pro();
    const home = await rect(u, 'B1 test');
    const p = (await createProject(u, { name: 'B1-B13 Test' }).expect(201)).body;
    await link(u, p.id, home.homeId).expect(200);

    // B1: createShare returns tokenHint
    const share = (await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({}).expect(201)).body;
    expect(share.tokenHint).toBeDefined();
    expect(share.tokenHint).toHaveLength(4);
    expect(share.token.endsWith(share.tokenHint)).toBe(true);

    // B13: Create another share and revoke it
    const share2 = (await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({}).expect(201)).body;
    await t.http().delete(`${api}/project-shares/${share2.id}`).set(as(u)).expect(204);

    // B13: Create an expired share
    const share3 = (await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({ expiresInDays: 1 }).expect(201)).body;
    await t.prisma.projectShare.update({ where: { id: share3.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    // B13: listShares returns all shares including inactive ones, with tokenHint
    const shares = (await t.http().get(`${api}/projects/${p.id}/shares`).set(as(u)).expect(200)).body as { id: string; active: boolean; tokenHint: string; revokedAt: string | null }[];
    expect(shares).toHaveLength(3);
    expect(shares.every((s) => s.tokenHint?.length === 4)).toBe(true);
    const activeShare = shares.find((s) => s.id === share.id);
    const revokedShare = shares.find((s) => s.id === share2.id);
    const expiredShare = shares.find((s) => s.id === share3.id);
    expect(activeShare?.active).toBe(true);
    expect(revokedShare?.active).toBe(false);
    expect(revokedShare?.revokedAt).not.toBeNull();
    expect(expiredShare?.active).toBe(false);
  });

  it('B4: HOME_IN_OTHER_PROJECT error includes projectName', async () => {
    const u = await pro();
    const home = await rect(u, 'B4 test');
    const p1 = (await createProject(u, { name: 'First Project' }).expect(201)).body;
    const p2 = (await createProject(u, { name: 'Second Project' }).expect(201)).body;
    await link(u, p1.id, home.homeId).expect(200);

    // Try to link the same home to a different project
    const res = await link(u, p2.id, home.homeId).expect(409);
    expect(res.body.code).toBe('HOME_IN_OTHER_PROJECT');
    // B4: extra fields go under `details` per HttpExceptionFilter
    expect(res.body.details.projectName).toBe('First Project');
  });

  it('read-only link: the client sees names and thumbnails, no contact data; revoke and expiry close it', async () => {
    const u = await pro();
    const home = await rect(u, 'Oturma odası');
    const p = (await createProject(u, { name: 'Elif — sunum', client: { name: 'Elif', email: 'elif@example.test', phone: '05550000000' } }).expect(201)).body;
    await link(u, p.id, home.homeId).expect(200);
    await t.http().post(`${api}/designs`).set(as(u)).send({ roomId: home.id, name: 'Öneri A' }).expect(201);

    const share = (await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({}).expect(201)).body;
    expect(share.url).toMatch(new RegExp(`/share/project/${share.token}$`));
    expect(share.tokenHint).toHaveLength(4); // B1: tokenHint present
    const view = await t.http().get(`${api}/public/project-shares/${share.token}`).expect(200);
    expect(view.body).toMatchObject({ name: 'Elif — sunum', status: 'ACTIVE', designerName: 'Tasarımcı Test', homes: [{ name: 'Oturma odası', designs: [{ name: 'Öneri A', roomName: 'Oturma odası' }] }] });
    const raw = JSON.stringify(view.body);
    for (const secret of ['elif@example.test', '05550000000', p.id, home.homeId, u.email]) expect(raw).not.toContain(secret);
    expect(view.body).not.toHaveProperty('client');

    const shares = (await t.http().get(`${api}/projects/${p.id}/shares`).set(as(u)).expect(200)).body;
    expect(shares).toEqual([expect.objectContaining({ id: share.id, active: true, revokedAt: null })]);
    expect(JSON.stringify(shares)).not.toContain(share.token);

    // Another user cannot revoke it; the owner can (idempotent), and the link answers 404 after.
    const other = await pro();
    await t.http().delete(`${api}/project-shares/${share.id}`).set(as(other)).expect(404);
    await t.http().delete(`${api}/project-shares/${share.id}`).set(as(u)).expect(204);
    await t.http().delete(`${api}/project-shares/${share.id}`).set(as(u)).expect(204);
    await t.http().get(`${api}/public/project-shares/${share.token}`).expect(404);
    await t.http().get(`${api}/public/project-shares/${'x'.repeat(43)}`).expect(404);

    // Expiry.
    const timed = (await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({ expiresInDays: 1 }).expect(201)).body;
    await t.http().get(`${api}/public/project-shares/${timed.token}`).expect(200);
    await t.prisma.projectShare.update({ where: { id: timed.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await t.http().get(`${api}/public/project-shares/${timed.token}`).expect(404);
    await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({ expiresInDays: 91 }).expect(400);

    // At most 5 active links.
    for (let i = 0; i < 5; i++) await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({}).expect(201);
    expect((await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({}).expect(409)).body.code).toBe('SHARE_LIMIT');

    // Deleting the project kills its links.
    const last = (await t.http().get(`${api}/projects/${p.id}/shares`).set(as(u)).expect(200)).body as unknown[];
    expect(last.length).toBe(7);
    await t.http().delete(`${api}/projects/${p.id}`).set(as(u)).expect(204);
    expect(await t.prisma.projectShare.count({ where: { projectId: p.id } })).toBe(0);
  });

  it('account deletion removes clients, projects and their links in the content step (KVKK minimum)', async () => {
    const u = await pro();
    const home = await rect(u);
    const p = (await createProject(u, { name: 'Silinecek', client: { name: 'Gizli Müşteri', email: 'gizli@example.test' } }).expect(201)).body;
    await link(u, p.id, home.homeId).expect(200);
    const share = (await t.http().post(`${api}/projects/${p.id}/shares`).set(as(u)).send({}).expect(201)).body;
    await t.http().post(`${api}/users/me/delete`).set(as(u)).send({ password: u.password }).expect(202);
    expect(await t.prisma.client.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.project.count({ where: { userId: u.id } })).toBe(0);
    expect(await t.prisma.projectHome.count({ where: { homeId: home.homeId } })).toBe(0);
    await t.http().get(`${api}/public/project-shares/${share.token}`).expect(404);
  });
});
