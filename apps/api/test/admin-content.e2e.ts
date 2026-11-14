import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// Registers a few vendors and users; the registration throttle (5/min) is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

interface TreeNode {
  id: string;
  children: TreeNode[];
}
const flatten = (nodes: TreeNode[]): string[] => nodes.flatMap((n) => [n.id, ...flatten(n.children)]);

/** Faz 4 — content & platform: categories (A12), home curation (A13), policies (A17), settings and status (A18). */
describe('admin content', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('cnt');
  const userEmails: string[] = [];
  const categoryIds: string[] = [];
  const moduleIds: string[] = [];
  const policyIds: string[] = [];

  const race = async (requests: Promise<{ status: number }>[]) => (await Promise.all(requests)).map((r) => r.status).sort();

  async function category(name: string, parentId?: string) {
    const res = await t.http().post('/api/v1/admin/categories').set(bearer(admin)).send({ name, ...(parentId ? { parentId } : {}) }).expect(201);
    categoryIds.push(res.body.id);
    return res.body as { id: string; slug: string; depth: number };
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
  });

  afterAll(async () => {
    await t.prisma.systemSetting.deleteMany({ where: { key: { in: ['sla.reportHours', 'locale.default', 'notify.newVendorApplication'] } } });
    await t.prisma.homeModule.deleteMany({ where: { id: { in: moduleIds } } });
    await t.prisma.policyVersion.deleteMany({ where: { policyId: { in: policyIds } } });
    await t.prisma.policy.deleteMany({ where: { id: { in: policyIds } } });
    await t.prisma.product.deleteMany({ where: { categoryId: { in: categoryIds } } });
    // Children first (the list is in creation order; parents were created before their children).
    for (const id of [...categoryIds].reverse()) await t.prisma.category.deleteMany({ where: { id } });
    await t.prisma.vendorProfile.deleteMany({ where: { user: { email: { in: userEmails } } } });
    await t.prisma.user.deleteMany({ where: { email: { in: userEmails } } });
    await t.close();
  });

  it('every content route is ADMIN-only', async () => {
    const user = await registerUser(t);
    userEmails.push(user.email);
    const v = await registerVendor(t, `Content ${stamp} auth`);
    userEmails.push(v.email);
    const id = randomUUID();
    const routes: [method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string][] = [
      ['get', '/api/v1/admin/categories'],
      ['post', '/api/v1/admin/categories'],
      ['patch', `/api/v1/admin/categories/${id}`],
      ['delete', `/api/v1/admin/categories/${id}`],
      ['post', `/api/v1/admin/categories/${id}/fields`],
      ['get', '/api/v1/admin/home-modules'],
      ['get', '/api/v1/admin/home-modules/preview'],
      ['post', '/api/v1/admin/home-modules'],
      ['post', '/api/v1/admin/home-modules/reorder'],
      ['get', '/api/v1/admin/policies'],
      ['post', `/api/v1/admin/policies/versions/${id}/publish`],
      ['get', '/api/v1/admin/settings'],
      ['put', '/api/v1/admin/settings'],
      ['get', '/api/v1/admin/system/status'],
      // OC-08 08b-1: the admin's re-judge.
      ['post', `/api/v1/admin/assets/${id}/judge`],
    ];
    for (const [method, path] of routes) {
      await t.http()[method](path).send({}).expect(401);
      await t.http()[method](path).set(bearer(user.accessToken)).send({}).expect(403);
      await t.http()[method](path).set(bearer(v.accessToken)).send({}).expect(403);
    }
  });

  describe('categories (A12)', () => {
    it('accepts own room tags, validates them, and audits the previous value', async () => {
      const created = await t.http().post('/api/v1/admin/categories').set(bearer(admin)).send({ name: `Room Tags ${stamp}`, roomTypes: ['LIVING'] }).expect(201);
      const row = created.body;
      categoryIds.push(row.id);
      expect(row.roomTypes).toEqual(['LIVING']);
      const path = `/api/v1/admin/categories/${row.id}`;
      for (const roomTypes of [['INVALID'], ['LIVING', 'LIVING'], 'LIVING', null, Array(14).fill('LIVING')]) {
        await t.http().patch(path).set(bearer(admin)).send({ roomTypes }).expect(400);
      }
      const changed = await t.http().patch(path).set(bearer(admin)).send({ roomTypes: ['OFFICE', 'STUDY'] }).expect(200);
      expect(changed.body.roomTypes).toEqual(['OFFICE', 'STUDY']);
      const detail = await t.http().get(path).set(bearer(admin)).expect(200);
      expect(detail.body.roomTypes).toEqual(['OFFICE', 'STUDY']);
      const list = await t.http().get('/api/v1/admin/categories').set(bearer(admin)).expect(200);
      expect(list.body.find((c: { id: string }) => c.id === row.id).roomTypes).toEqual(['OFFICE', 'STUDY']);
      const audit = await t.prisma.adminAuditLog.findFirst({ where: { action: 'category.update', targetId: row.id } });
      expect(audit?.metadata).toMatchObject({ before: { roomTypes: ['LIVING'] } });
      await t.http().patch(path).set(bearer(admin)).send({ roomTypes: [] }).expect(200);
    });

    it('creates a three-level tree with Turkish slugs and refuses a fourth level', async () => {
      const root = await category(`Oturma Grubu ${stamp}`);
      expect(root.depth).toBe(0);
      expect(root.slug).toBe(`oturma-grubu-${stamp}`);
      const mid = await category(`Köşe Takımı ${stamp}`, root.id);
      const leaf = await category(`Çift Kişilik ${stamp}`, mid.id);
      expect(leaf.depth).toBe(2);
      expect(leaf.slug.startsWith('cift-kisilik-')).toBe(true);
      const deep = await t.http().post('/api/v1/admin/categories').set(bearer(admin)).send({ name: 'Too deep', parentId: leaf.id }).expect(400);
      expect(deep.body.code).toBe('CATEGORY_DEPTH');
      // A second category with the same name gets a free slug; an explicit duplicate slug is a 409.
      const again = await category(`Oturma Grubu ${stamp}`);
      expect(again.slug).not.toBe(root.slug);
      const dup = await t.http().patch(`/api/v1/admin/categories/${again.id}`).set(bearer(admin)).send({ slug: root.slug }).expect(409);
      expect(dup.body.code).toBe('CATEGORY_SLUG_TAKEN');

      // Moving under its own descendant is a cycle; moving a two-level subtree under a level-1 node is too deep.
      const cycle = await t.http().patch(`/api/v1/admin/categories/${root.id}`).set(bearer(admin)).send({ parentId: leaf.id }).expect(400);
      expect(cycle.body.code).toBe('CATEGORY_CYCLE');
      const other = await category(`Diğer ${stamp}`);
      const otherMid = await category(`Diğer Alt ${stamp}`, other.id);
      const tooDeep = await t.http().patch(`/api/v1/admin/categories/${mid.id}`).set(bearer(admin)).send({ parentId: otherMid.id }).expect(400);
      expect(tooDeep.body.code).toBe('CATEGORY_DEPTH');
      // Moving it to the top keeps the subtree's relative depth.
      await t.http().patch(`/api/v1/admin/categories/${mid.id}`).set(bearer(admin)).send({ parentId: null }).expect(200);
      const moved = await t.prisma.category.findMany({ where: { id: { in: [mid.id, leaf.id] } }, select: { id: true, depth: true } });
      expect(Object.fromEntries(moved.map((m) => [m.id, m.depth]))).toEqual({ [mid.id]: 0, [leaf.id]: 1 });

      const audit = await t.prisma.adminAuditLog.findFirst({ where: { action: 'category.move', targetId: mid.id } });
      expect(audit?.metadata).toMatchObject({ before: { parentId: root.id } });
    });

    it('hides a subtree from the public tree, never deletes a category in use, deletes an empty one', async () => {
      const root = await category(`Gizli ${stamp}`);
      const child = await category(`Gizli Alt ${stamp}`, root.id);
      const before = flatten((await t.http().get('/api/v1/categories').expect(200)).body);
      expect(before).toEqual(expect.arrayContaining([root.id, child.id]));

      await t.http().patch(`/api/v1/admin/categories/${root.id}`).set(bearer(admin)).send({ status: 'HIDDEN' }).expect(200);
      const after = flatten((await t.http().get('/api/v1/categories').expect(200)).body);
      expect(after).not.toContain(root.id);
      expect(after).not.toContain(child.id);
      const list = (await t.http().get('/api/v1/admin/categories').set(bearer(admin)).expect(200)).body as { id: string; status: string; children: number }[];
      expect(list.find((c) => c.id === root.id)).toMatchObject({ status: 'HIDDEN', children: 1 });
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'category.hide', targetId: root.id } })).toBe(1);

      const inUse = await t.http().delete(`/api/v1/admin/categories/${root.id}`).set(bearer(admin)).expect(409);
      expect(inUse.body.code).toBe('CATEGORY_IN_USE');

      const v = await registerVendor(t, `Content ${stamp} cat`);
      userEmails.push(v.email);
      const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
      await t.prisma.product.create({
        data: { vendorId: me.body.id, categoryId: child.id, name: `P ${stamp}`, slug: `p-${stamp}`, price: 100, width: 1, depth: 1, height: 1 },
      });
      expect((await t.http().delete(`/api/v1/admin/categories/${child.id}`).set(bearer(admin)).expect(409)).body.details).toMatchObject({ products: 1 });

      const empty = await category(`Boş ${stamp}`);
      await t.http().delete(`/api/v1/admin/categories/${empty.id}`).set(bearer(admin)).expect(204);
      expect(await t.prisma.category.count({ where: { id: empty.id } })).toBe(0);
    });

    it('reorders siblings only', async () => {
      const root = await category(`Sıra ${stamp}`);
      const a = await category(`A ${stamp}`, root.id);
      const b = await category(`B ${stamp}`, root.id);
      await t.http().post('/api/v1/admin/categories/reorder').set(bearer(admin)).send({ ids: [b.id, a.id] }).expect(200);
      const rows = await t.prisma.category.findMany({ where: { parentId: root.id }, orderBy: { sortOrder: 'asc' }, select: { id: true } });
      expect(rows.map((r) => r.id)).toEqual([b.id, a.id]);
      const mixed = await t.http().post('/api/v1/admin/categories/reorder').set(bearer(admin)).send({ ids: [root.id, a.id] }).expect(400);
      expect(mixed.body.code).toBe('CATEGORY_SIBLINGS');
    });

    it('manages the fields a category expects', async () => {
      const root = await category(`Alanlar ${stamp}`);
      const base = `/api/v1/admin/categories/${root.id}/fields`;
      const noOptions = await t.http().post(base).set(bearer(admin)).send({ key: 'material', label: 'Malzeme', type: 'SELECT' }).expect(400);
      expect(noOptions.body.code).toBe('FIELD_OPTIONS');
      await t.http().post(base).set(bearer(admin)).send({ key: 'Bad Key', label: 'x', type: 'TEXT' }).expect(400);
      const field = (await t.http().post(base).set(bearer(admin)).send({ key: 'material', label: 'Malzeme', type: 'SELECT', required: true, options: ['Meşe', 'Ceviz'] }).expect(201)).body;
      expect((await t.http().post(base).set(bearer(admin)).send({ key: 'material', label: 'Again', type: 'TEXT' }).expect(409)).body.code).toBe('FIELD_KEY_TAKEN');
      await t.http().patch(`${base}/${field.id}`).set(bearer(admin)).send({ label: 'Ana malzeme', required: false }).expect(200);
      const detail = (await t.http().get(`/api/v1/admin/categories/${root.id}`).set(bearer(admin)).expect(200)).body;
      expect(detail.fields).toEqual([expect.objectContaining({ key: 'material', label: 'Ana malzeme', required: false, options: ['Meşe', 'Ceviz'] })]);
      await t.http().delete(`${base}/${field.id}`).set(bearer(admin)).expect(204);
      expect(await t.prisma.categoryField.count({ where: { categoryId: root.id } })).toBe(0);
    });
  });

  describe('home curation (A13)', () => {
    it('validates each module type, publishes on a schedule and serves only public content', async () => {
      const post = (body: object) => t.http().post('/api/v1/admin/home-modules').set(bearer(admin)).send(body);
      expect((await post({ type: 'HERO', title: 'Hero', config: { linkUrl: 'https://evil.example' } }).expect(400)).body.code).toBe('HOME_CONFIG');
      expect((await post({ type: 'FEATURED_VENDORS', title: 'Vendors', config: { vendorIds: [] } }).expect(400)).body.code).toBe('HOME_CONFIG');
      expect((await post({ type: 'NEW_ARRIVALS', title: 'New', config: { days: 200 } }).expect(400)).body.code).toBe('HOME_CONFIG');
      expect((await post({ type: 'BY_ROOM', title: 'Rooms', config: { rooms: [] } }).expect(400)).body.code).toBe('HOME_CONFIG');

      // One approved vendor with a live product, one pending vendor; a live and an offline product.
      const approved = await registerVendor(t, `Content ${stamp} home ok`);
      const pending = await registerVendor(t, `Content ${stamp} home pending`);
      userEmails.push(approved.email, pending.email);
      const okId = (await t.http().get('/api/v1/vendor/me').set(bearer(approved.accessToken)).expect(200)).body.id as string;
      const pendingId = (await t.http().get('/api/v1/vendor/me').set(bearer(pending.accessToken)).expect(200)).body.id as string;
      await t.http().post(`/api/v1/admin/vendors/${okId}/approve`).set(bearer(admin)).send({}).expect(201);
      const leaf = await category(`Vitrin ${stamp}`);
      const mk = (label: string, status: 'ACTIVE' | 'DRAFT') =>
        t.prisma.product.create({ data: { vendorId: okId, categoryId: leaf.id, name: `${label} ${stamp}`, slug: `${label}-${stamp}`, price: 100, width: 1, depth: 1, height: 1, status } });
      const live = await mk('live', 'ACTIVE');
      const draft = await mk('draft', 'DRAFT');

      const hero = (await post({ type: 'HERO', title: `Hero ${stamp}`, config: { linkUrl: '/search?q=koltuk', linkLabel: 'Keşfet' } }).expect(201)).body;
      const vendors = (await post({ type: 'FEATURED_VENDORS', title: `Vendors ${stamp}`, config: { vendorIds: [okId, pendingId] } }).expect(201)).body;
      const picks = (await post({ type: 'EDITORS_PICK', title: `Picks ${stamp}`, config: { productIds: [draft.id, live.id] } }).expect(201)).body;
      moduleIds.push(hero.id, vendors.id, picks.id);
      expect(hero.status).toBe('DRAFT');

      // Drafts are not public, but they are in the preview.
      const pub0 = (await t.http().get('/api/v1/home').expect(200)).body as { id: string }[];
      expect(pub0.map((m) => m.id)).not.toContain(hero.id);
      const preview = (await t.http().get('/api/v1/admin/home-modules/preview').set(bearer(admin)).expect(200)).body as { id: string }[];
      expect(preview.map((m) => m.id)).toEqual(expect.arrayContaining([hero.id, vendors.id, picks.id]));

      const patch = (id: string, body: object) => t.http().patch(`/api/v1/admin/home-modules/${id}`).set(bearer(admin)).send(body);
      await patch(vendors.id, { status: 'ACTIVE' }).expect(200);
      await patch(picks.id, { status: 'ACTIVE' }).expect(200);
      // Scheduled for tomorrow: active but not yet public.
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
      expect((await patch(hero.id, { status: 'ACTIVE', startsAt: tomorrow }).expect(200)).body.state).toBe('SCHEDULED');
      expect((await patch(hero.id, { endsAt: new Date(Date.now() - 1000).toISOString() }).expect(400)).body.code).toBe('HOME_WINDOW');

      const pub = (await t.http().get('/api/v1/home').expect(200)).body as { id: string; content: { vendors?: { id: string }[]; products?: { id: string }[] } }[];
      expect(pub.map((m) => m.id)).not.toContain(hero.id);
      expect(pub.find((m) => m.id === vendors.id)?.content.vendors?.map((v) => v.id)).toEqual([okId]);
      expect(pub.find((m) => m.id === picks.id)?.content.products?.map((p) => p.id)).toEqual([live.id]);

      const admins = (await t.http().get('/api/v1/admin/home-modules').set(bearer(admin)).expect(200)).body;
      expect(admins.modules.find((m: { id: string }) => m.id === hero.id).state).toBe('SCHEDULED');
      expect(admins.checks.offlineProducts).toBeGreaterThanOrEqual(2);
      expect(admins.checks.missingImages).toBeGreaterThanOrEqual(2);

      // Reorder and archive.
      await t.http().post('/api/v1/admin/home-modules/reorder').set(bearer(admin)).send({ ids: [picks.id, vendors.id, hero.id] }).expect(200);
      const order = (await t.http().get('/api/v1/home').expect(200)).body.map((m: { id: string }) => m.id).filter((id: string) => moduleIds.includes(id));
      expect(order).toEqual([picks.id, vendors.id]);
      await patch(picks.id, { status: 'ARCHIVED' }).expect(200);
      expect((await t.http().get('/api/v1/home').expect(200)).body.map((m: { id: string }) => m.id)).not.toContain(picks.id);
      expect(await t.prisma.adminAuditLog.count({ where: { targetType: 'home_module', targetId: { in: [hero.id, picks.id] } } })).toBeGreaterThanOrEqual(4);
      expect((await t.http().post('/api/v1/admin/home-modules/reorder').set(bearer(admin)).send({ ids: [randomUUID()] }).expect(400)).body.code).toBe('HOME_REORDER');
    });
  });

  describe('policies (A17)', () => {
    it('drafts, edits and publishes a version; the previous one is archived; one draft at a time', async () => {
      const created = (
        await t
          .http()
          .post('/api/v1/admin/policies')
          .set(bearer(admin))
          .send({ key: `test-${stamp}`.toLowerCase(), title: `Test politikası ${stamp}`, summary: 'İlk sürüm', rules: [{ title: 'Kural', detail: 'Açıklama', required: true }] })
          .expect(201)
      ).body;
      policyIds.push(created.id);
      expect(created.draft.version).toBe('1.0');
      await t.http().post('/api/v1/admin/policies').set(bearer(admin)).send({ key: `test-${stamp}`.toLowerCase(), title: 'Dup', summary: 'xyz', rules: [] }).expect(409);

      // Only one draft per policy.
      expect((await t.http().post(`/api/v1/admin/policies/${created.id}/versions`).set(bearer(admin)).expect(409)).body.code).toBe('POLICY_DRAFT_OPEN');

      // Publishing twice at once: one wins.
      const publish = () => t.http().post(`/api/v1/admin/policies/versions/${created.draft.id}/publish`).set(bearer(admin));
      expect(await race([publish(), publish()])).toEqual([201, 409]);
      // A published version is frozen.
      expect((await t.http().patch(`/api/v1/admin/policies/versions/${created.draft.id}`).set(bearer(admin)).send({ summary: 'changed' }).expect(409)).body.code).toBe('POLICY_NOT_DRAFT');

      const v11 = (await t.http().post(`/api/v1/admin/policies/${created.id}/versions`).set(bearer(admin)).expect(201)).body;
      expect(v11).toMatchObject({ version: '1.1', status: 'DRAFT', summary: 'İlk sürüm' });
      await t.http().patch(`/api/v1/admin/policies/versions/${v11.id}`).set(bearer(admin)).send({ summary: 'İkinci sürüm', rules: [] }).expect(200);
      await t.http().post(`/api/v1/admin/policies/versions/${v11.id}/publish`).set(bearer(admin)).expect(201);

      const detail = (await t.http().get(`/api/v1/admin/policies/${created.id}`).set(bearer(admin)).expect(200)).body;
      expect(detail.versions.map((v: { version: string; status: string }) => `${v.version}:${v.status}`)).toEqual(['1.1:ACTIVE', '1.0:ARCHIVED']);
      const list = (await t.http().get('/api/v1/admin/policies').set(bearer(admin)).expect(200)).body;
      expect(list.find((p: { id: string }) => p.id === created.id)).toMatchObject({ active: { version: '1.1' }, draft: null });
      // The four seeded policies are there and live.
      expect(list.filter((p: { key: string; active: unknown }) => ['vendor-acceptance', 'product-publishing', 'review-community', 'appeal-process'].includes(p.key) && p.active)).toHaveLength(4);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'policy.publish', targetId: created.id } })).toBe(2);
    });
  });

  describe('settings and status (A18)', () => {
    it('validates settings, logs the change and applies it', async () => {
      const put = (body: object) => t.http().put('/api/v1/admin/settings').set(bearer(admin)).send(body);
      expect((await put({ 'sla.unknown': 1 }).expect(400)).body.code).toBe('SETTING_UNKNOWN');
      expect((await put({ 'sla.reportHours': 0 }).expect(400)).body.code).toBe('SETTING_INVALID');
      expect((await put({ 'locale.default': 'de' }).expect(400)).body.code).toBe('SETTING_INVALID');

      await put({ 'sla.reportHours': 6, 'locale.default': 'en', 'notify.newVendorApplication': 'off' }).expect(200);
      const read = (await t.http().get('/api/v1/admin/settings').set(bearer(admin)).expect(200)).body;
      expect(read.values).toMatchObject({ 'sla.reportHours': 6, 'locale.default': 'en', 'risk.highFailedChecks': 3 });
      const audit = await t.prisma.adminAuditLog.findFirst({ where: { action: 'settings.update' }, orderBy: { createdAt: 'desc' } });
      expect(audit?.metadata).toMatchObject({ 'sla.reportHours': { from: 24, to: 6 }, 'locale.default': { from: 'tr', to: 'en' } });

      // A06 priority uses the report target time.
      expect((await t.http().get('/api/v1/admin/reviews/counts').set(bearer(admin)).expect(200)).body.priorityHours).toBe(6);

      // New accounts get the default language; the team is not mailed about the application.
      const sentBefore = t.mail.sent.length;
      const v = await registerVendor(t, `Content ${stamp} settings`);
      userEmails.push(v.email);
      expect((await t.prisma.user.findUniqueOrThrow({ where: { email: v.email } })).locale).toBe('en');
      const newMail = t.mail.sent.slice(sentBefore);
      expect(newMail.some((m) => m.subject.includes('yeni satıcı başvurusu'))).toBe(false);
      expect(newMail.some((m) => m.to === v.email)).toBe(true);

      // Back to the defaults: the team hears about the next application.
      await put({ 'sla.reportHours': 24, 'locale.default': 'tr', 'notify.newVendorApplication': 'email' }).expect(200);
      const before2 = t.mail.sent.length;
      const v2 = await registerVendor(t, `Content ${stamp} settings2`);
      userEmails.push(v2.email);
      expect(t.mail.sent.slice(before2).some((m) => m.subject.includes('yeni satıcı başvurusu'))).toBe(true);
      expect((await t.prisma.user.findUniqueOrThrow({ where: { email: v2.email } })).locale).toBe('tr');
      await loginAs(t, v2.email, v2.password);
    });

    it('reports the live state of the platform', async () => {
      const res = (await t.http().get('/api/v1/admin/system/status').set(bearer(admin)).expect(200)).body;
      const byKey = Object.fromEntries(res.services.map((s: { key: string; state: string }) => [s.key, s.state]));
      expect(byKey).toMatchObject({ api: 'ok', database: 'ok', storage: 'ok', search: 'ok', webhook: 'not_configured', backup: 'not_configured', analytics: 'not_configured' });
      expect(['ok', 'degraded']).toContain(byKey.worker);
      expect(byKey.mail).toBe('not_configured');
    });
  });
});
