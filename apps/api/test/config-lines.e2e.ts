import { createHash, randomBytes } from 'node:crypto';
import { emptyScene, SceneDocumentSchema } from '@keyif/scene-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { PLATFORM_LINE_OWNER } from '../src/config-lines/platform-owner';
import { type AdminRole, type Prisma } from '../src/generated/prisma/client';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * CV3-01b-1: the platform line owner (lazy, fail-closed), the admin authoring API, the exclusive `mutfak-modulu` leaf and
 * the public-surface matrix with a platform product present. The platform owner is a singleton, so this suite removes
 * any platform owner rows before and after it runs (the e2e database only).
 */
describe('CV3-01b-1 configurable lines and the platform owner', () => {
  const stamp = unique('cv3b');
  const started = new Date();
  const emails: string[] = [];
  let t: TestApp;
  let admin: string;
  let leafId: string;
  let ovenLeafId: string;
  let kitchenRootId: string;
  let lineId: string;
  let otherLineId: string;
  let templateId: string;
  let templateSlug: string;
  let templateName: string;

  const api = '/api/v1';
  const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');
  const race = async (requests: PromiseLike<{ status: number }>[]) => (await Promise.all(requests)).map((r) => r.status).sort();
  const options = () => ({
    frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }, { id: 'white-matt', labelTr: 'Mat beyaz', labelEn: 'Matt white' }],
    handle: [{ id: 'bar-steel', labelTr: 'Çelik çubuk', labelEn: 'Steel bar' }],
  });
  const payload = (extra: Record<string, unknown> = {}) => ({
    params: { width: { min: 0.3, max: 1.2, step: 0.05, standard: [0.6, 0.9] }, height: { min: 0.72, max: 0.72 }, depth: { min: 0.35, max: 0.6, step: 0.01 } },
    options: { doors: { values: [1, 2], default: 1 } },
    finishKinds: ['frontFinish', 'handle'],
    slots: [{ key: 'oven', kind: 'OVEN_UNDER', acceptsCategoryIds: [ovenLeafId] }],
    ...extra,
  });
  const template = (extra: Record<string, unknown> = {}) => ({ name: `Alt modül ${stamp}`, moduleType: 'BASE', width: 0.6, height: 0.72, depth: 0.56, payload: payload(), ...extra });

  async function purgePlatformOwner(): Promise<void> {
    const vendorIds = [...new Set([PLATFORM_LINE_OWNER.vendorId, ...(await t.prisma.platformVendor.findMany()).map((p) => p.vendorId)])];
    // Template products first (their cascade takes templates and revisions), then lines, the binding, the account.
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.configLine.deleteMany({ where: { ownerVendorId: { in: vendorIds } } });
    await t.prisma.platformVendor.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { OR: [{ id: PLATFORM_LINE_OWNER.userId }, { vendorProfile: { id: { in: vendorIds } } }] } });
  }

  async function staff(role: AdminRole): Promise<string> {
    const email = `${unique(`cv3b-${role.toLowerCase()}`)}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({ data: { email, name: `CV3 ${role}`, role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword('password123') } });
    await t.prisma.adminMember.create({ data: { userId: user.id, role } });
    return loginAs(t, email, 'password123');
  }

  async function approvedVendor(label: string) {
    const v = await registerVendor(t, `CV3 ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200);
    await t.http().post(`${api}/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: me.body.id as string, token: await loginAs(t, v.email, v.password) };
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    await purgePlatformOwner();
    const leaf = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'mutfak-modulu' }, include: { parent: true, placementRule: true } });
    expect(leaf).toMatchObject({ status: 'HIDDEN', parent: { slug: 'mutfak' }, placementRule: { allowedAnchors: [], carriesItems: true, acceptsRecessed: true } });
    leafId = leaf.id;
    kitchenRootId = leaf.parentId!;
    ovenLeafId = (await t.prisma.category.findUniqueOrThrow({ where: { slug: 'firin' } })).id;
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await purgePlatformOwner();
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      expect(await t.prisma.platformVendor.count()).toBe(0);
    } finally {
      await t.close();
    }
  });

  describe('admin authoring API', () => {
    it('is reserved to the catalogue area: CONTENT_EDITOR and end users 403, ANALYST read-only, MODERATOR and VENDOR_OPS write', async () => {
      const editor = await staff('CONTENT_EDITOR');
      const analyst = await staff('ANALYST');
      const user = await registerUser(t);
      emails.push(user.email);
      await t.http().get(`${api}/admin/config-lines`).set(bearer(editor)).expect(403);
      await t.http().get(`${api}/admin/config-lines`).set(bearer(user.accessToken)).expect(403);
      await t.http().get(`${api}/admin/config-lines`).expect(401);
      await t.http().get(`${api}/admin/config-lines`).set(bearer(analyst)).expect(200);
      await t.http().post(`${api}/admin/config-lines`).set(bearer(analyst)).send({ slug: `x-${stamp}`, name: 'X', kind: 'KITCHEN' }).expect(403);
      expect(await t.prisma.platformVendor.count()).toBe(0);
    });

    it('creates the platform owner lazily and once under two concurrent first requests (SUSPENDED, unusable login)', async () => {
      const moderator = await staff('MODERATOR');
      const vendorOps = await staff('VENDOR_OPS');
      const [a, b] = await Promise.all([
        t.http().post(`${api}/admin/config-lines`).set(bearer(moderator)).send({ slug: `renoda-mutfak-${stamp}`, name: 'Renoda Mutfak', kind: 'KITCHEN', options: options(), carcassDefaults: { panelT: 0.018 } }),
        t.http().post(`${api}/admin/config-lines`).set(bearer(vendorOps)).send({ slug: `renoda-depo-${stamp}`, name: 'Renoda Depolama', kind: 'STORAGE' }),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      lineId = a.body.id;
      otherLineId = b.body.id;
      expect(a.body).toMatchObject({ status: 'DRAFT', ownerKind: 'PLATFORM', ownerVendorId: PLATFORM_LINE_OWNER.vendorId, contentVersion: 1 });
      expect(b.body.options).toEqual({ frontFinish: [], handle: [], carcass: [], worktop: [] });
      expect(await t.prisma.platformVendor.findMany()).toEqual([expect.objectContaining({ vendorId: PLATFORM_LINE_OWNER.vendorId, purpose: 'CONFIG_LINE' })]);
      const vendor = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: PLATFORM_LINE_OWNER.vendorId }, include: { user: true, plan: true } });
      expect(vendor).toMatchObject({ status: 'SUSPENDED', slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri', contactPrefs: { inquiry: false }, plan: { audience: 'VENDOR', isDefault: true } });
      expect(vendor.user).toMatchObject({ email: 'platform-lines@renoda.invalid', role: 'VENDOR_USER', status: 'SUSPENDED' });
      expect(vendor.user.passwordHash).toMatch(/^\$argon2id\$/);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'config.platform_owner.create', targetId: PLATFORM_LINE_OWNER.vendorId, createdAt: { gte: started } } })).toBe(1);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'config.line.create', targetId: { in: [lineId, otherLineId] } } })).toBe(2);
      // A third line reuses the owner; a taken slug is 409.
      await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-mutfak-${stamp}`, name: 'Dup', kind: 'KITCHEN' }).expect(409);
      expect(await t.prisma.platformVendor.count()).toBe(1);
    });

    it('validates the option catalogue: duplicates, more than 64 per kind, over 32 kB, unknown keys', async () => {
      const send = (body: object) => t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `bad-${randomBytes(3).toString('hex')}`, name: 'Bad', kind: 'KITCHEN', ...body });
      const dup = await send({ options: { handle: [{ id: 'a', labelTr: 'a', labelEn: 'a' }, { id: 'a', labelTr: 'b', labelEn: 'b' }] } }).expect(422);
      expect(dup.body.code).toBe('CONFIG_OPTIONS_INVALID');
      await send({ options: { handle: Array.from({ length: 65 }, (_, i) => ({ id: `h${i}`, labelTr: 'h', labelEn: 'h' })) } }).expect(422);
      const big = Array.from({ length: 60 }, (_, i) => ({ id: `f${i}`, labelTr: 'é'.repeat(80), labelEn: 'x'.repeat(80) }));
      await send({ options: { frontFinish: big, handle: big, carcass: big } }).expect(422);
      await send({ options: { plinth: [] } }).expect(422);
      expect((await send({ carcassDefaults: { panelT: 18 } }).expect(422)).body.code).toBe('CONFIG_CARCASS_INVALID');
    });

    it('PATCH: add or hide only, compare-and-set on contentVersion (one of two racing writes wins), audited before/after', async () => {
      const patch = (body: object) => t.http().patch(`${api}/admin/config-lines/${lineId}`).set(bearer(admin)).send(body);
      const removed = await patch({ contentVersion: 1, options: { frontFinish: [options().frontFinish[0]], handle: options().handle } }).expect(422);
      expect(removed.body.details.issues).toEqual([{ path: 'frontFinish.white-matt', code: 'removed' }]);
      const edited = { ...options(), handle: [{ id: 'bar-steel', labelTr: 'Değişti', labelEn: 'Steel bar' }] };
      expect((await patch({ contentVersion: 1, options: edited }).expect(422)).body.details.issues).toEqual([{ path: 'handle.bar-steel', code: 'changed' }]);
      await patch({ contentVersion: 1 }).expect(400);
      const hidden = { ...options(), frontFinish: [{ ...options().frontFinish[0]!, hidden: true }, options().frontFinish[1]!, { id: 'walnut', labelTr: 'Ceviz', labelEn: 'Walnut' }] };
      const ok = await patch({ contentVersion: 1, options: hidden, status: 'ACTIVE' }).expect(200);
      expect(ok.body).toMatchObject({ contentVersion: 2, status: 'ACTIVE' });
      expect((await patch({ contentVersion: 1, name: 'Stale' }).expect(409)).body).toMatchObject({ code: 'CONFIG_LINE_VERSION_CONFLICT', details: { contentVersion: 2 } });
      expect(await race([patch({ contentVersion: 2, name: 'One' }), patch({ contentVersion: 2, name: 'Two' })])).toEqual([200, 409]);
      const audit = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'config.line.update', targetId: lineId, metadata: { path: ['contentVersion'], equals: 2 } } });
      expect(audit.metadata).toMatchObject({
        before: { status: 'DRAFT', options: { frontFinish: [{ id: 'oak' }, { id: 'white-matt' }] } },
        after: { status: 'ACTIVE', options: { frontFinish: [{ id: 'oak', hidden: true }, { id: 'white-matt' }, { id: 'walnut' }] } },
      });
    });

    it('validates a revision payload: schema, ranges and steps, slot categories, the default configuration, 32 kB', async () => {
      const create = (body: Record<string, unknown>) => t.http().post(`${api}/admin/config-lines/${lineId}/templates`).set(bearer(admin)).send(template(body));
      const issues = async (body: Record<string, unknown>) => {
        const res = await create(body).expect(422);
        expect(res.body.code).toBe('CONFIG_PAYLOAD_INVALID');
        return (res.body.details.issues as { path: string; code: string }[]).map((i) => `${i.path}:${i.code}`);
      };
      expect(await issues({ payload: { ...payload(), productId: 'x', rev: 1 } })).toEqual([':unrecognized_keys']);
      expect(await issues({ payload: { ...payload(), finishes: { frontFinish: ['oak'] } } })).toEqual([':unrecognized_keys']);
      expect(await issues({ payload: payload({ params: { ...payload().params, width: { min: 0.3, max: 1.2, step: 0.05, standard: [0.62, 1.5] } } }) })).toEqual([
        'params.width.standard[0]:standard-off-step', 'params.width.standard[1]:standard-outside',
      ]);
      expect(await issues({ payload: payload({ slots: [{ key: 'oven', kind: 'OVEN_UNDER', acceptsCategoryIds: [kitchenRootId, 'missing'] }] }) })).toEqual([
        `slots.oven.acceptsCategoryIds.${kitchenRootId}:category-unknown`, 'slots.oven.acceptsCategoryIds.missing:category-unknown',
      ]);
      expect(await issues({ payload: payload({ options: { hinge: { values: ['left', 'right'] } } }) })).toEqual(['default.options.hinge:missing-option']);
      expect(await issues({ width: 1.3 })).toEqual(['default.width:out-of-range']);
      expect(await issues({ payload: payload({ layout: { blob: 'x'.repeat(33 * 1024) } }) })).toEqual([':too-large']);
      expect(await t.prisma.product.count({ where: { vendorId: PLATFORM_LINE_OWNER.vendorId } })).toBe(0);
    });

    it('creates a template product moderated at write: price 0, platform owner, the leaf, anchor from the module type', async () => {
      const res = await t.http().post(`${api}/admin/config-lines/${lineId}/templates`).set(bearer(admin)).send(template({ moduleType: 'WALL' })).expect(201);
      expect(res.body).toMatchObject({ lineId, moduleType: 'WALL', currentRev: 1 });
      templateId = res.body.productId;
      templateSlug = res.body.slug;
      const product = await t.prisma.product.findUniqueOrThrow({ where: { id: templateId }, include: { configTemplate: true, configTemplateRevs: true } });
      templateName = product.name;
      expect(product).toMatchObject({
        vendorId: PLATFORM_LINE_OWNER.vendorId, categoryId: leafId, anchorType: 'WALL', status: 'ACTIVE', kind: 'OBJECT', width: 0.6, height: 0.72, depth: 0.56,
        configTemplate: { lineId, moduleType: 'WALL', currentRev: 1 },
      });
      expect(Number(product.price)).toBe(0);
      expect(product.configTemplateRevs).toEqual([expect.objectContaining({ rev: 1, payloadVersion: 1, payload: payload() })]);
      expect(product.moderatedVersion).toBe(product.contentVersion);
      const queue = await t.http().get(`${api}/admin/products/moderation`).query({ q: product.name }).set(bearer(admin)).expect(200);
      expect(queue.body.total).toBe(0);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'config.template.create', targetId: templateId } })).toBe(1);
      // Only platform lines are authored here, and the detail read lists the template with its current revision.
      const detail = await t.http().get(`${api}/admin/config-lines/${lineId}`).set(bearer(admin)).expect(200);
      expect(detail.body.templates).toEqual([expect.objectContaining({ productId: templateId, currentRev: 1, currentRevision: expect.objectContaining({ rev: 1, payload: payload() }) })]);
    });

    it('appends revisions from baseRev: one of two racing appends wins, a stale base is 409 with the current revision', async () => {
      const append = (baseRev: number, body = payload()) => t.http().post(`${api}/admin/config-templates/${templateId}/revisions`).set(bearer(admin)).send({ baseRev, payload: body });
      const before = await t.prisma.product.findUniqueOrThrow({ where: { id: templateId } });
      expect(await race([append(1), append(1)])).toEqual([201, 409]);
      const stale = await append(1).expect(409);
      expect(stale.body).toMatchObject({ code: 'REVISION_CONFLICT', details: { currentRev: 2 } });
      await append(2, payload({ options: { doors: { values: [1, 2, 3], default: 2 } } })).expect(201);
      const after = await t.prisma.product.findUniqueOrThrow({ where: { id: templateId }, include: { configTemplate: true } });
      expect(after.configTemplate!.currentRev).toBe(3);
      expect(after.contentVersion).toBe(before.contentVersion + 2);
      expect(after.moderatedVersion).toBe(after.contentVersion);
      const history = await t.http().get(`${api}/admin/config-templates/${templateId}/revisions`).set(bearer(admin)).expect(200);
      expect(history.body).toMatchObject({ currentRev: 3, items: [{ rev: 3 }, { rev: 2 }, { rev: 1 }] });
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'config.revision.create', targetId: templateId } })).toBe(2);
      // The DB keeps every revision immutable; direct deletes are refused while the product exists.
      await expect(t.prisma.productConfigTemplateRev.deleteMany({ where: { productId: templateId } })).rejects.toThrow();
    });
  });

  describe('platform owner hardening', () => {
    it('never signs in, resets its password or receives a reset link, whatever its password or user status say', async () => {
      await t.http().post(`${api}/auth/login`).send({ email: PLATFORM_LINE_OWNER.email, password: 'whatever-123' }).expect(401);
      await t.prisma.user.update({ where: { id: PLATFORM_LINE_OWNER.userId }, data: { passwordHash: await hashPassword('known-password-1'), status: 'ACTIVE' } });
      const login = await t.http().post(`${api}/auth/login`).send({ email: PLATFORM_LINE_OWNER.email, password: 'known-password-1' }).expect(401);
      expect(login.body.code).toBe('INVALID_CREDENTIALS');
      await t.http().post(`${api}/auth/forgot-password`).send({ email: PLATFORM_LINE_OWNER.email });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await t.prisma.userToken.count({ where: { userId: PLATFORM_LINE_OWNER.userId } })).toBe(0);
      const raw = randomBytes(32).toString('base64url');
      await t.prisma.userToken.create({ data: { userId: PLATFORM_LINE_OWNER.userId, type: 'PASSWORD_RESET', tokenHash: sha256Hex(raw), expiresAt: new Date(Date.now() + 3_600_000) } });
      // A valid, unused, unexpired reset token: only the platform binding refuses it, and it stays unclaimed.
      expect((await t.http().post(`${api}/auth/reset-password`).send({ token: raw, password: 'new-password-12' }).expect(400)).body.code).toBe('TOKEN_INVALID');
      expect(await t.prisma.userToken.findFirstOrThrow({ where: { userId: PLATFORM_LINE_OWNER.userId } })).toMatchObject({ usedAt: null });
    });

    it('refuses vendor status moves and product decisions for the platform owner; the vendor list labels it', async () => {
      for (const action of ['approve', 'reinstate', 'suspend', 'reject', 'reopen'])
        expect((await t.http().post(`${api}/admin/vendors/${PLATFORM_LINE_OWNER.vendorId}/${action}`).set(bearer(admin)).send({ reason: 'Test reason' }).expect(409)).body.code).toBe('PLATFORM_VENDOR_LOCKED');
      for (const action of ['request-changes', 'take-down'])
        expect((await t.http().post(`${api}/admin/products/${templateId}/${action}`).set(bearer(admin)).send({ reasonCode: 'MISLEADING', note: 'Test note' }).expect(409)).body.code).toBe('PLATFORM_PRODUCT_LOCKED');
      const list = await t.http().get(`${api}/admin/vendors`).query({ q: 'Renoda Standart Seri' }).set(bearer(admin)).expect(200);
      expect(list.body.items).toEqual([expect.objectContaining({ id: PLATFORM_LINE_OWNER.vendorId, isPlatform: true, status: 'SUSPENDED' })]);
      expect((await t.http().get(`${api}/admin/vendors/${PLATFORM_LINE_OWNER.vendorId}`).set(bearer(admin)).expect(200)).body.isPlatform).toBe(true);
      // The DB keeps it SUSPENDED whatever writes the status.
      await expect(t.prisma.vendorProfile.update({ where: { id: PLATFORM_LINE_OWNER.vendorId }, data: { status: 'APPROVED' } })).rejects.toThrow(/platform_vendor_suspended|SUSPENDED/);
      expect((await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: PLATFORM_LINE_OWNER.vendorId } })).status).toBe('SUSPENDED');
    });

    it('keeps the leaf exclusive: vendor API, CSV import and direct writes refuse an ordinary product there', async () => {
      const vendor = await approvedVendor('leaf');
      const body = { name: `Dolap ${stamp}`, categoryId: leafId, price: 100, width: 0.6, depth: 0.5, height: 0.7, anchorType: 'FLOOR' };
      expect((await t.http().post(`${api}/vendor/products`).set(bearer(vendor.token)).send(body).expect(400)).body.code).toBe('CATEGORY_RESERVED');
      const csv = ['Ürün adı;Ürün kodu (SKU);Fiyat;Stok;Kategori;Genişlik (cm);Derinlik (cm);Yükseklik (cm)', `Modül;CV3-LEAF-1;100;1;mutfak-modulu;60;50;70`, `Modül 2;CV3-LEAF-2;100;1;Mutfak Modülü;60;50;70`].join('\r\n');
      const up = await t.http().post(`${api}/vendor/imports`).set(bearer(vendor.token)).attach('file', Buffer.from(csv, 'utf8'), 'urunler.csv').expect(201);
      const validated = await t.http().post(`${api}/vendor/imports/${up.body.id}/validate`).set(bearer(vendor.token)).send({ mapping: up.body.suggestedMapping }).expect(201);
      const codes = Object.fromEntries(validated.body.problems.map((p: { sku: string; issues: { code: string }[] }) => [p.sku, p.issues[0]!.code]));
      expect(codes).toEqual({ 'CV3-LEAF-1': 'E_CATEGORY_UNKNOWN', 'CV3-LEAF-2': 'E_CATEGORY_UNKNOWN' });
      await expect(t.prisma.product.create({ data: { vendorId: vendor.id, categoryId: leafId, name: 'Direct', slug: `direct-${stamp}`, price: 1, width: 1, depth: 1, height: 1 } })).rejects.toThrow(/config_module_category_exclusive|template products only/);
      expect(await t.prisma.product.count({ where: { vendorId: vendor.id } })).toBe(0);
    });
  });

  describe('public-surface matrix with a platform product present (SUSPENDED owner hides it everywhere)', () => {
    it('search, detail, family, credits, categories, home, store page, map and the editor batch', async () => {
      const body = (res: { body: unknown }) => JSON.stringify(res.body);
      const search = await t.http().get(`${api}/products`).query({ q: templateName }).expect(200);
      expect(search.body.total).toBe(0);
      for (const query of [{ category: 'mutfak-modulu' }, { category: 'mutfak' }, { vendor: 'renoda-standart-seri' }, { pageSize: 100, sort: 'newest' }])
        expect(body(await t.http().get(`${api}/products`).query(query))).not.toContain(templateId);
      await t.http().get(`${api}/products/${templateSlug}`).expect(404);
      await t.http().get(`${api}/products/${templateSlug}/credits`).expect(404);
      expect(body(await t.http().get(`${api}/credits`).expect(200))).not.toContain(templateId);
      expect((await t.http().get(`${api}/products/${templateId}/family`).expect(200)).body).toBeNull();
      const categories = body(await t.http().get(`${api}/categories`).expect(200));
      expect(categories).not.toContain('mutfak-modulu');
      expect(categories).not.toContain(leafId);
      const home = body(await t.http().get(`${api}/home`).expect(200));
      expect(home).not.toContain(templateId);
      expect(home).not.toContain('renoda-standart-seri');
      await t.http().get(`${api}/vendors/renoda-standart-seri`).expect(404);
      await t.http().get(`${api}/vendors/renoda-standart-seri/reviews`).expect(404);
      expect(body(await t.http().get(`${api}/map/locations`).expect(200))).not.toContain(PLATFORM_LINE_OWNER.vendorId);
      // 01b-1 leaves the editor batch allow-list to 01b-2: the product is not available like any suspended vendor's.
      const batch = await t.http().get(`${api}/products/batch`).query({ ids: templateId }).expect(200);
      expect(batch.body).toEqual([expect.objectContaining({ id: templateId, available: false })]);
    });

    it('reviews, questions, favourites and inquiries refuse it; an existing favourite is not listed', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      expect((await t.http().get(`${api}/products/${templateId}/reviews`).expect(200)).body).toEqual([]);
      await t.http().post(`${api}/products/${templateId}/reviews`).set(as).send({ rating: 5, body: 'Harika bir modül' }).expect(404);
      await t.http().post(`${api}/vendors/renoda-standart-seri/reviews`).set(as).send({ rating: 5, body: 'Harika bir mağaza' }).expect(404);
      await t.http().post(`${api}/products/${templateId}/questions`).set(as).send({ body: 'Ölçüler değişiyor mu?' }).expect(404);
      await t.http().post(`${api}/favorites/${templateId}`).set(as).expect(404);
      const row = await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } });
      await t.prisma.favorite.create({ data: { userId: row.id, productId: templateId } });
      expect(JSON.stringify((await t.http().get(`${api}/favorites`).set(as).expect(200)).body)).not.toContain(templateId);
      await t.http().post(`${api}/inquiries`).set(as).send({ productId: templateId, body: 'Fiyat nedir?' }).expect(404);
      await t.http().post(`${api}/inquiries`).set(as).send({ vendorId: PLATFORM_LINE_OWNER.vendorId, body: 'Merhaba' }).expect(404);
    });

    it('a share of a design holding a plain template item shows neither the item nor a price or vendor for it', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      const room = await t.http().post(`${api}/rooms/rect`).set(as).send({ name: 'CV3 room', width: 5, depth: 4, ceilingHeight: 2.7, openings: [] }).expect(201);
      const design = await t.http().post(`${api}/designs`).set(as).send({ roomId: room.body.id, name: 'CV3 design' }).expect(201);
      // Written directly: saves refuse a plain template item (CONFIG_REQUIRED / FEATURE_DISABLED).
      const scene = SceneDocumentSchema.parse({
        ...emptyScene(room.body.id),
        items: [{ id: 'tpl', productId: templateId, assetVersion: 1, anchor: 'FLOOR', position: { x: 2, y: 0, z: 2 }, rotationY: 0 }],
      });
      await t.prisma.design.update({ where: { id: design.body.id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: 1 } });
      const own = await t.http().get(`${api}/designs/${design.body.id}`).set(as).expect(200);
      expect(own.body.cost).toMatchObject({ lines: [], vendors: [], unpriced: ['tpl'], total: 0 });
      const share = await t.http().post(`${api}/designs/${design.body.id}/shares`).set(as).send({}).expect(201);
      const pub = await t.http().get(`${api}/public/shares/${share.body.token}`).expect(200);
      expect(pub.body.design.scene.items).toEqual([]);
      expect(pub.body.products).toEqual([]);
      expect(pub.body.design.cost).toMatchObject({ lines: [], vendors: [], total: 0 });
      expect(JSON.stringify(pub.body)).not.toContain('renoda-standart-seri');
    });
  });

  describe('a stored design with a template product (§6.2 save path)', () => {
    it('flag off: a new plain template item is 422 FEATURE_DISABLED; the unchanged stored one autosaves', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      const room = await t.http().post(`${api}/rooms/rect`).set(as).send({ name: 'CV3 room 2', width: 5, depth: 4, ceilingHeight: 2.7, openings: [] }).expect(201);
      const design = await t.http().post(`${api}/designs`).set(as).send({ roomId: room.body.id, name: 'CV3 design 2' }).expect(201);
      const item = { id: 'tpl', productId: templateId, assetVersion: 1, anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1.4, z: 0.28 }, rotationY: 0 };
      const scene = { ...emptyScene(room.body.id), items: [item] };
      const put = (body: object, baseVersion: number) => t.http().put(`${api}/designs/${design.body.id}`).set(as).send({ scene: body, baseVersion });
      expect((await put(scene, 1).expect(422)).body.code).toBe('FEATURE_DISABLED');
      expect((await t.http().post(`${api}/designs/${design.body.id}/check`).set(as).send({ scene }).expect(422)).body.code).toBe('FEATURE_DISABLED');
      await t.prisma.design.update({ where: { id: design.body.id }, data: { scene: SceneDocumentSchema.parse(scene) as unknown as Prisma.InputJsonValue, itemCount: 1 } });
      const saved = await put(scene, 1).expect(200);
      expect(saved.body.cost).toMatchObject({ lines: [], vendors: [], unpriced: ['tpl'] });
      const copy = { ...scene, items: [item, { ...item, id: 'tpl-2', position: { x: 3, y: 1.4, z: 0.28 } }] };
      expect((await put(copy, 2).expect(422)).body.code).toBe('FEATURE_DISABLED');
    });
  });
});
