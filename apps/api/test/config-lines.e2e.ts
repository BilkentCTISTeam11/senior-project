import { createHash, randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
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
  const categoryIds: string[] = [];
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
  let hiddenCategoryId: string;
  let editor: string;

  const api = '/api/v1';
  const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');
  const race = async (requests: PromiseLike<{ status: number }>[]) => (await Promise.all(requests)).map((r) => r.status).sort();
  const options = () => ({
    frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }, { id: 'white-matt', labelTr: 'Mat beyaz', labelEn: 'Matt white' }],
    handle: [{ id: 'bar-steel', labelTr: 'Çelik çubuk', labelEn: 'Steel bar' }],
  });
  const payload = (extra: Record<string, unknown> = {}) => ({
    params: { width: { min: 0.3, max: 1.2, step: 0.05, standard: [0.6, 0.9] }, height: { min: 0.72, max: 0.72 }, depth: { min: 0.35, max: 0.6, step: 0.01 } },
    // CV3-02a: a well-known option every module type here reads, and a HOB slot (plain base carcass; OVEN_UNDER would need
    // an oven niche the 0.72 m envelope does not have).
    options: { shelves: { values: [0, 1], default: 0 } },
    finishKinds: ['frontFinish', 'handle'],
    slots: [{ key: 'oven', kind: 'HOB', acceptsCategoryIds: [ovenLeafId] }],
    ...extra,
  });
  /** CV3-02a §4: a line leaves DRAFT only with all six carcass keys. */
  const carcassDefaults = { panelT: 0.018, backT: 0.008, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 };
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

  /** Renames the leaf's display name and back (allowed: only slug, parent, status and the rule are fixed). */
  async function c0(token: string, name: string) {
    await t.http().patch(`${api}/admin/categories/${leafId}`).set(bearer(token)).send({ name: `Mutfak Modülü ${stamp}` }).expect(200);
    await t.http().patch(`${api}/admin/categories/${leafId}`).set(bearer(token)).send({ name }).expect(200);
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
    const hidden = await t.prisma.category.create({ data: { name: `Gizli ${stamp}`, slug: `gizli-${stamp}`, depth: 0, status: 'HIDDEN' } });
    categoryIds.push(hidden.id);
    hiddenCategoryId = hidden.id;
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await purgePlatformOwner();
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
      expect(await t.prisma.platformVendor.count()).toBe(0);
    } finally {
      await t.close();
    }
  });

  describe('admin authoring API', () => {
    it('is reserved to the catalogue area: CONTENT_EDITOR and end users 403, ANALYST read-only, MODERATOR and VENDOR_OPS write', async () => {
      editor = await staff('CONTENT_EDITOR');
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

    it('reserves the platform identity before it exists: no `.invalid` sign-up or invite, no reserved store slug (review S2)', async () => {
      const squat = await t.http().post(`${api}/auth/register`).send({ name: 'Squat', email: PLATFORM_LINE_OWNER.email, password: 'password123', privacyConsent: true }).expect(400);
      expect(squat.body.code).toBe('EMAIL_RESERVED');
      const v = { name: 'Squat', password: 'password123', taxId: '1234567890', privacyConsent: true, location: { name: 'Merkez', address: 'Moda Cad. 1', city: 'İstanbul', district: 'Kadıköy', latitude: 40.98, longitude: 29.03 } };
      expect((await t.http().post(`${api}/auth/register-vendor`).send({ ...v, email: `x-${stamp}@shop.invalid`, companyName: 'Squat Shop' }).expect(400)).body.code).toBe('EMAIL_RESERVED');
      // A store named like the platform owner gets another slug; the fixed one stays free for the owner.
      const email = `${stamp}-renoda@test.local`;
      emails.push(email);
      await t.http().post(`${api}/auth/register-vendor`).send({ ...v, email, companyName: 'Renoda Standart Seri' }).expect(201);
      const squatter = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email } } });
      expect(squatter.slug).not.toBe('renoda-standart-seri');
      expect(squatter.slug).toMatch(/^renoda-standart-seri-\d+$/);
      // The DB reserves the slug and the address for the fixed ids too.
      await expect(t.prisma.vendorProfile.update({ where: { id: squatter.id }, data: { slug: 'renoda-standart-seri' } })).rejects.toThrow(/vendor_profiles_platform_owner_slug_reserved|check constraint/i);
      await expect(t.prisma.user.update({ where: { email }, data: { email: PLATFORM_LINE_OWNER.email } })).rejects.toThrow(/users_platform_owner_email_reserved|check constraint/i);
      // Team invites refuse `.invalid` addresses (admin team and vendor team).
      expect((await t.http().post(`${api}/admin/admins/invites`).set(bearer(admin)).send({ email: `a-${stamp}@renoda.invalid`, name: 'Squat', role: 'ANALYST' }).expect(400)).body.code).toBe('EMAIL_RESERVED');
      const shop = await approvedVendor('team');
      expect((await t.http().post(`${api}/vendor/team/invites`).set(bearer(shop.token)).send({ email: `b-${stamp}@renoda.invalid`, name: 'Squat' }).expect(400)).body.code).toBe('EMAIL_RESERVED');
    });

    it('creates the platform owner lazily and once under two concurrent first requests (SUSPENDED, unusable login)', async () => {
      const moderator = await staff('MODERATOR');
      const vendorOps = await staff('VENDOR_OPS');
      const [a, b] = await Promise.all([
        t.http().post(`${api}/admin/config-lines`).set(bearer(moderator)).send({ slug: `renoda-mutfak-${stamp}`, name: 'Renoda Mutfak', kind: 'KITCHEN', options: options(), carcassDefaults }),
        t.http().post(`${api}/admin/config-lines`).set(bearer(vendorOps)).send({ slug: `renoda-depo-${stamp}`, name: 'Renoda Depolama', kind: 'STORAGE' }),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      lineId = a.body.id;
      otherLineId = b.body.id;
      expect(a.body).toMatchObject({ status: 'DRAFT', ownerKind: 'PLATFORM', ownerVendorId: PLATFORM_LINE_OWNER.vendorId, contentVersion: 1 });
      expect(b.body.options).toEqual({ frontFinish: [], handle: [], carcass: [], worktop: [] });
      expect(await t.prisma.platformVendor.findMany()).toEqual([expect.objectContaining({ vendorId: PLATFORM_LINE_OWNER.vendorId, purpose: 'CONFIG_LINE' })]);
      const vendor = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: PLATFORM_LINE_OWNER.vendorId }, include: { user: true, plan: true } });
      expect(vendor).toMatchObject({ status: 'SUSPENDED', slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri', contactPrefs: { inquiry: false }, plan: { audience: 'VENDOR', code: 'vendor_free', isDefault: false } });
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
      // Review: a body nested deeper than 64 levels is a 400 before the handler, never a 500.
      let deep: unknown = 1;
      for (let i = 0; i < 1000; i++) deep = { x: deep };
      expect((await send({ options: { handle: [], deep } }).expect(400)).body.code).toBe('PAYLOAD_TOO_DEEP');
      expect((await send({ carcassDefaults: { panelT: 18 } }).expect(422)).body.code).toBe('CONFIG_CARCASS_INVALID');
    });

    it('PATCH: add, hide or relabel only, compare-and-set on contentVersion (one of two racing writes wins), audited before/after', async () => {
      const patch = (body: object) => t.http().patch(`${api}/admin/config-lines/${lineId}`).set(bearer(admin)).send(body);
      const removed = await patch({ contentVersion: 1, options: { frontFinish: [options().frontFinish[0]], handle: options().handle } }).expect(422);
      expect(removed.body.details.issues).toEqual([{ path: 'frontFinish.white-matt', code: 'removed' }]);
      const edited = { ...options(), handle: [{ id: 'bar-steel', labelTr: 'Çelik çubuk', labelEn: 'Steel bar', colourHex: '#888888' }] };
      expect((await patch({ contentVersion: 1, options: edited }).expect(422)).body.details.issues).toEqual([{ path: 'handle.bar-steel', code: 'changed' }]);
      await patch({ contentVersion: 1 }).expect(400);
      const hidden = {
        frontFinish: [{ ...options().frontFinish[0]!, hidden: true }, options().frontFinish[1]!, { id: 'walnut', labelTr: 'Ceviz', labelEn: 'Walnut' }],
        handle: [{ id: 'bar-steel', labelTr: 'Çelik kulp', labelEn: 'Steel bar handle' }],
      };
      const ok = await patch({ contentVersion: 1, options: hidden, status: 'ACTIVE' }).expect(200);
      expect(ok.body).toMatchObject({ contentVersion: 2, status: 'ACTIVE' });
      expect((await patch({ contentVersion: 1, name: 'Stale' }).expect(409)).body).toMatchObject({ code: 'CONFIG_LINE_VERSION_CONFLICT', details: { contentVersion: 2 } });
      expect(await race([patch({ contentVersion: 2, name: 'One' }), patch({ contentVersion: 2, name: 'Two' })])).toEqual([200, 409]);
      const audit = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'config.line.update', targetId: lineId, metadata: { path: ['contentVersion'], equals: 2 } } });
      expect(audit.metadata).toMatchObject({
        before: { status: 'DRAFT', options: { frontFinish: [{ id: 'oak' }, { id: 'white-matt' }] } },
        after: { status: 'ACTIVE', options: { frontFinish: [{ id: 'oak', hidden: true }, { id: 'white-matt' }, { id: 'walnut' }], handle: [{ id: 'bar-steel', labelTr: 'Çelik kulp' }] } },
      });
      // Review C10: values equal to the stored ones change nothing (no version bump, no audit row).
      const current = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } });
      const audits = await t.prisma.adminAuditLog.count({ where: { action: 'config.line.update', targetId: lineId } });
      const same = await patch({ contentVersion: current.contentVersion, name: current.name, status: current.status, options: current.options, carcassDefaults: current.carcassDefaults }).expect(200);
      expect(same.body.contentVersion).toBe(current.contentVersion);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'config.line.update', targetId: lineId } })).toBe(audits);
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
      expect(await issues({ payload: payload({ slots: [{ key: 'oven', kind: 'HOB', acceptsCategoryIds: [kitchenRootId, 'missing'] }] }) })).toEqual([
        `slots.oven.acceptsCategoryIds.${kitchenRootId}:category-unknown`, 'slots.oven.acceptsCategoryIds.missing:category-unknown',
      ]);
      // CV3-02a: `hinge` is well known ('L' | 'R'), so its values are refused too.
      expect(await issues({ payload: payload({ options: { hinge: { values: ['left', 'right'] } } }) })).toEqual(['default.options.hinge:missing-option', 'options.hinge:option-value']);
      expect(await issues({ width: 1.3 })).toEqual(['default.width:out-of-range']);
      // Review C8: slots never accept the reserved leaf or a HIDDEN category.
      expect(await issues({ payload: payload({ slots: [{ key: 'oven', kind: 'HOB', acceptsCategoryIds: [leafId, hiddenCategoryId] }] }) })).toEqual([
        `slots.oven.acceptsCategoryIds.${leafId}:category-reserved`, `slots.oven.acceptsCategoryIds.${hiddenCategoryId}:category-hidden`,
      ]);
      // `layout` is refused until 02 defines it; the 32 kB cap still holds.
      expect(await issues({ payload: payload({ layout: { doors: [] } }) })).toEqual(['layout:invalid_type']);
      const big = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`o${i}`, { values: Array.from({ length: 32 }, (_, j) => `${'v'.repeat(30)}${j}`), default: `${'v'.repeat(30)}0` }]));
      expect(await issues({ payload: payload({ options: big }) })).toEqual([':too-large']);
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
      await append(2, payload({ options: { shelves: { values: [0, 1, 2], default: 2 } } })).expect(201);
      const after = await t.prisma.product.findUniqueOrThrow({ where: { id: templateId }, include: { configTemplate: true } });
      expect(after.configTemplate!.currentRev).toBe(3);
      expect(after.contentVersion).toBe(before.contentVersion + 2);
      expect(after.moderatedVersion).toBe(after.contentVersion);
      const history = await t.http().get(`${api}/admin/config-templates/${templateId}/revisions`).set(bearer(admin)).expect(200);
      expect(history.body).toMatchObject({ currentRev: 3, items: [{ rev: 3 }, { rev: 2 }, { rev: 1 }] });
      expect(history.body.items[0]).toEqual({ rev: 3, payloadVersion: 1, payload: expect.any(Object), createdById: expect.any(String), createdAt: expect.any(String) });
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'config.revision.create', targetId: templateId } })).toBe(2);
      // Review C6: a revision may move the default size; the product follows in the same transaction, still moderated.
      const narrower = payload({ params: { ...payload().params, width: { min: 0.3, max: 0.45, step: 0.05 } } });
      expect((await append(3, narrower).expect(422)).body.details.issues).toEqual([{ path: 'default.width', code: 'out-of-range' }]);
      const resized = await t.http().post(`${api}/admin/config-templates/${templateId}/revisions`).set(bearer(admin)).send({ baseRev: 3, payload: narrower, width: 0.45 }).expect(201);
      expect(resized.body).toEqual({ productId: templateId, currentRev: 4, width: 0.45, height: 0.72, depth: 0.56 });
      const moved = await t.prisma.product.findUniqueOrThrow({ where: { id: templateId } });
      expect(moved.width).toBe(0.45);
      expect(moved.moderatedVersion).toBe(moved.contentVersion);
      expect(await t.prisma.adminAuditLog.findFirst({ where: { action: 'config.revision.create', targetId: templateId, metadata: { path: ['rev'], equals: 4 } } })).toMatchObject({
        metadata: { before: { width: 0.6 }, after: { width: 0.45 } },
      });
      // The DB keeps every revision immutable; direct deletes are refused while the product exists.
      await expect(t.prisma.productConfigTemplateRev.deleteMany({ where: { productId: templateId } })).rejects.toThrow();
    });
  });

  describe('CV3-02a carcass: registry, feasibility, frozen defaults', () => {
    const six = { panelT: 0.018, backT: 0.008, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 };
    const base = (extra: Record<string, unknown> = {}) => ({
      params: { width: { min: 0.3, max: 1.2, step: 0.01, standard: [0.6, 0.9] }, height: { min: 0.86, max: 0.86 }, depth: { min: 0.6, max: 0.6 } },
      options: {},
      finishKinds: ['frontFinish'],
      ...extra,
    });

    it('a revision is refused with the first infeasible size × value combination, or a well-known key it may not declare (422)', async () => {
      const line = await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-govde-${stamp}`, name: 'Gövde', kind: 'KITCHEN', carcassDefaults: six }).expect(201);
      const create = (moduleType: string, payloadBody: object, extra: object = {}) =>
        t.http().post(`${api}/admin/config-lines/${line.body.id}/templates`).set(bearer(admin)).send({ name: `Gövde ${stamp}`, moduleType, width: 0.6, height: 0.86, depth: 0.6, payload: payloadBody, ...extra });
      const doors = (await create('BASE', base({ options: { doors: { values: [1, 2], default: 1 } } })).expect(422)).body;
      expect(doors).toMatchObject({ code: 'CONFIG_PAYLOAD_INVALID', details: { issues: [{ path: 'feasibility', code: 'door-width' }] } });
      expect(doors.details.infeasible).toEqual({ reason: 'door-width', part: 'door-1', combination: { width: 0.3, height: 0.86, depth: 0.6, options: { doors: 2 }, handle: 'bar' } });
      const registry = (await create('WALL', base({ options: { drawers: { values: [1], default: 1 }, glass: { values: ['yes'], default: 'yes' } } }), { height: 0.86 }).expect(422)).body;
      expect(registry.details.issues).toEqual([{ path: 'options.drawers', code: 'option-not-applicable' }, { path: 'options.glass', code: 'option-value' }]);
      expect((await create('TALL_APPLIANCE', base()).expect(422)).body.details.issues).toEqual([{ path: 'slots', code: 'carcass-unsupported' }]);
      // The same rules on the revision path; a feasible one is accepted.
      const ok = (await create('BASE', base({ options: { shelves: { values: [0, 1, 2], default: 1 } } })).expect(201)).body.productId as string;
      const append = (body: object) => t.http().post(`${api}/admin/config-templates/${ok}/revisions`).set(bearer(admin)).send({ baseRev: 1, payload: body });
      expect((await append(base({ options: { shelves: { values: [5], default: 5 } } })).expect(422)).body.details.issues).toEqual([{ path: 'feasibility', code: 'shelf-pitch' }]);
      await append(base({ options: { doors: { values: [2], default: 2 } }, params: { ...base().params, width: { min: 0.6, max: 1.2, step: 0.01 } } })).expect(201);
      expect(await t.prisma.productConfigTemplateRev.count({ where: { productId: ok } })).toBe(2);
      await t.prisma.product.delete({ where: { id: ok } });
    });

    it('carcass defaults: change while DRAFT (re-checked against the templates), all six to leave DRAFT, then frozen (service and trigger)', async () => {
      const created = await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-sabit-${stamp}`, name: 'Sabit', kind: 'KITCHEN', carcassDefaults: { panelT: 0.018 } }).expect(201);
      const id = created.body.id as string;
      const version = async () => (await t.prisma.configLine.findUniqueOrThrow({ where: { id } })).contentVersion;
      const patch = async (body: object, status: number) =>
        (await t.http().patch(`${api}/admin/config-lines/${id}`).set(bearer(admin)).send({ contentVersion: await version(), ...body }).expect(status)).body;
      await t.http().post(`${api}/admin/config-lines/${id}/templates`).set(bearer(admin)).send({ name: `Sabit alt ${stamp}`, moduleType: 'BASE', width: 0.6, height: 0.86, depth: 0.6, payload: base({ options: { shelves: { values: [2], default: 2 } } }) }).expect(201);
      // While DRAFT the defaults may change, but not so that a template stops being buildable (two shelves in a 0.21 m carcass).
      const tooHigh = (await patch({ carcassDefaults: { ...six, plinthH: 0.45, worktopT: 0.2 } }, 422));
      expect(tooHigh).toMatchObject({ code: 'CONFIG_CARCASS_INVALID', details: { issues: [{ path: expect.stringMatching(/^templates\./), code: 'shelf-pitch' }] } });
      await patch({ carcassDefaults: { panelT: 0.019 } }, 200);
      const incomplete = (await patch({ status: 'ACTIVE' }, 422));
      expect(incomplete).toMatchObject({ code: 'CONFIG_CARCASS_INVALID' });
      expect(incomplete.details.issues.map((i: { path: string }) => i.path)).toEqual(['backT', 'plinthH', 'worktopT', 'toeRecess', 'wallUnitBottom']);
      await patch({ carcassDefaults: six, status: 'ACTIVE' }, 200);
      expect((await t.http().get(`${api}/config-lines/${id}/options`).set(bearer(admin)).expect(200)).body.carcassDefaults).toEqual(six);
      expect((await patch({ carcassDefaults: { ...six, panelT: 0.019 } }, 409)).code).toBe('CONFIG_CARCASS_FROZEN');
      expect((await patch({ status: 'DRAFT' }, 409)).code).toBe('CONFIG_LINE_PUBLISHED');
      const same = await patch({ carcassDefaults: six, status: 'HIDDEN', name: 'Sabit 2' }, 200);
      expect(same).toMatchObject({ status: 'HIDDEN', carcassDefaults: six });
      // The trigger backs the service: a direct write is refused too.
      await expect(t.prisma.configLine.update({ where: { id }, data: { carcassDefaults: { ...six, backT: 0.01 } } })).rejects.toThrow(/23514.*frozen once it leaves DRAFT/s);
      await expect(t.prisma.configLine.update({ where: { id }, data: { status: 'DRAFT' } })).rejects.toThrow(/23514.*cannot return to it/s);
      expect((await t.prisma.configLine.findUniqueOrThrow({ where: { id } })).carcassDefaults).toEqual(six);
      // The leaf's product count stays as the later placement-overview check expects.
      await t.prisma.product.deleteMany({ where: { configTemplate: { lineId: id } } });
    });

    it('review 9: line values must be exact geometry and positive thicknesses (422; the toe-recess rule is engine-tested, the schema caps it below)', async () => {
      const create = (carcassDefaults: object) => t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `bad-${randomBytes(3).toString('hex')}`, name: 'Bad', kind: 'KITCHEN', carcassDefaults });
      expect((await create({ panelT: 0.0185 }).expect(422)).body).toMatchObject({ code: 'CONFIG_CARCASS_INVALID', details: { issues: [{ path: 'panelT', code: 'not-representable' }] } });
      expect((await create({ backT: 0 }).expect(422)).body.details.issues).toEqual([{ path: 'backT', code: 'too-small' }]);
      expect((await create({ ...six, wallUnitBottom: 1.4501 }).expect(422)).body.details.issues).toEqual([{ path: 'wallUnitBottom', code: 'not-representable' }]);
    });

    it('review 11: a soft-deleted template never blocks a DRAFT carcass change; a carcass change and a template write never both land inconsistently', async () => {
      const id = (await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-yaris-${stamp}`, name: 'Yarış', kind: 'KITCHEN', carcassDefaults: six }).expect(201)).body.id as string;
      const shelves = base({ options: { shelves: { values: [2], default: 2 } } });
      const template = () => t.http().post(`${api}/admin/config-lines/${id}/templates`).set(bearer(admin)).send({ name: `Yarış ${stamp}`, moduleType: 'BASE', width: 0.6, height: 0.86, depth: 0.6, payload: shelves });
      const version = async () => (await t.prisma.configLine.findUniqueOrThrow({ where: { id } })).contentVersion;
      const lift = async (plinthH: number) => t.http().patch(`${api}/admin/config-lines/${id}`).set(bearer(admin)).send({ contentVersion: await version(), carcassDefaults: { ...six, plinthH, worktopT: plinthH === 0.1 ? 0.04 : 0.2 } });
      const deleted = (await template().expect(201)).body.productId as string;
      await t.prisma.product.update({ where: { id: deleted }, data: { deletedAt: new Date() } });
      expect((await lift(0.45)).status).toBe(200);
      expect((await lift(0.1)).status).toBe(200);
      // Two shelves fit a 0.10 m plinth but not a 0.45 m one with a 0.20 m worktop: whichever lands first, the other is refused.
      for (let round = 0; round < 3; round++) {
        const [created, lifted] = await Promise.all([template(), lift(0.45)]);
        expect([created.status, lifted.status].sort(), `round ${round}`).not.toEqual([200, 201]);
        const live = await t.prisma.product.findMany({ where: { deletedAt: null, configTemplate: { lineId: id } }, select: { id: true } });
        const carcass = (await t.prisma.configLine.findUniqueOrThrow({ where: { id } })).carcassDefaults as { plinthH: number };
        if (live.length) expect(carcass.plinthH, `round ${round}`).toBe(0.1);
        await t.prisma.product.deleteMany({ where: { configTemplate: { lineId: id } } });
        if (carcass.plinthH !== 0.1) expect((await lift(0.1)).status).toBe(200);
      }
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

    it('a refresh token of the platform account never rotates into a session (review S3)', async () => {
      // Minted by hand: no API path issues one (issueTokens refuses the account).
      const jti = randomBytes(16).toString('hex');
      const token = await t.app.get(JwtService).signAsync({ sub: PLATFORM_LINE_OWNER.userId, jti, typ: 'refresh' }, { secret: process.env.JWT_REFRESH_SECRET!, expiresIn: 3600 });
      await t.prisma.refreshToken.create({ data: { id: jti, userId: PLATFORM_LINE_OWNER.userId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + 3_600_000) } });
      expect((await t.http().post(`${api}/auth/refresh`).send({ refreshToken: token }).expect(401)).body.code).toBe('REFRESH_INVALID');
      expect(await t.prisma.refreshToken.count({ where: { userId: PLATFORM_LINE_OWNER.userId, revokedAt: null } })).toBe(0);
    });

    it('the admin users API leaves the platform account alone (review S6)', async () => {
      const id = PLATFORM_LINE_OWNER.userId;
      for (const [action, body] of [['warn', { reasonCode: 'SPAM', note: 'Test note' }], ['suspend', { reasonCode: 'SPAM', note: 'Test note' }], ['unsuspend', { note: 'Test note' }]] as const)
        expect((await t.http().post(`${api}/admin/users/${id}/${action}`).set(bearer(admin)).send(body).expect(409)).body.code).toBe('PLATFORM_ACCOUNT_LOCKED');
    });

    it('refuses vendor status moves and product decisions for the platform owner; the vendor list labels it', async () => {
      for (const action of ['approve', 'reinstate', 'suspend', 'reject', 'reopen'])
        expect((await t.http().post(`${api}/admin/vendors/${PLATFORM_LINE_OWNER.vendorId}/${action}`).set(bearer(admin)).send({ reason: 'Test reason' }).expect(409)).body.code).toBe('PLATFORM_VENDOR_LOCKED');
      for (const action of ['request-changes', 'take-down'])
        expect((await t.http().post(`${api}/admin/products/${templateId}/${action}`).set(bearer(admin)).send({ reasonCode: 'MISLEADING', note: 'Test note' }).expect(409)).body.code).toBe('PLATFORM_PRODUCT_LOCKED');
      const list = await t.http().get(`${api}/admin/vendors`).query({ q: 'Renoda Standart Seri' }).set(bearer(admin)).expect(200);
      // The look-alike store registered in the S2 case is listed too, as an ordinary vendor.
      const rows = list.body.items as { id: string; isPlatform: boolean; status: string }[];
      expect(rows.filter((r) => r.isPlatform)).toEqual([expect.objectContaining({ id: PLATFORM_LINE_OWNER.vendorId, status: 'SUSPENDED' })]);
      expect((await t.http().get(`${api}/admin/vendors/${PLATFORM_LINE_OWNER.vendorId}`).set(bearer(admin)).expect(200)).body.isPlatform).toBe(true);
      // The DB keeps it SUSPENDED whatever writes the status.
      await expect(t.prisma.vendorProfile.update({ where: { id: PLATFORM_LINE_OWNER.vendorId }, data: { status: 'APPROVED' } })).rejects.toThrow(/platform_vendor_suspended|SUSPENDED/);
      expect((await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: PLATFORM_LINE_OWNER.vendorId } })).status).toBe('SUSPENDED');
    });

    it('keeps the reserved leaf and its rule fixed: admin category and placement routes answer 409 (review C1/S1)', async () => {
      const before = await t.prisma.category.findUniqueOrThrow({ where: { id: leafId }, include: { placementRule: true } });
      const cats = (token: string) => ({
        patch: (body: object) => t.http().patch(`${api}/admin/categories/${leafId}`).set(bearer(token)).send(body),
        create: (body: object) => t.http().post(`${api}/admin/categories`).set(bearer(token)).send(body),
        remove: () => t.http().delete(`${api}/admin/categories/${leafId}`).set(bearer(token)),
      });
      for (const token of [editor, admin]) {
        const c = cats(token);
        for (const body of [{ slug: `mutfak-modulu-${stamp}` }, { status: 'ACTIVE' }, { parentId: hiddenCategoryId }, { parentId: null }])
          expect((await c.patch(body).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await c.create({ name: `Alt ${stamp}`, parentId: leafId }).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await c.create({ name: `Kopya ${stamp}`, slug: 'mutfak-modulu' }).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await c.remove().expect(409)).body.code).toBe('CATEGORY_RESERVED');
      }
      // No other category may take the slug.
      expect((await t.http().patch(`${api}/admin/categories/${hiddenCategoryId}`).set(bearer(editor)).send({ slug: 'mutfak-modulu' }).expect(409)).body.code).toBe('CATEGORY_RESERVED');
      const rule = { defaultAnchor: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], carriesItems: true };
      expect((await t.http().put(`${api}/admin/placement/rules/${leafId}`).set(bearer(admin)).send(rule).expect(409)).body.code).toBe('CATEGORY_RESERVED');
      expect((await t.http().delete(`${api}/admin/placement/rules/${leafId}`).set(bearer(admin)).expect(409)).body.code).toBe('CATEGORY_RESERVED');
      // The DB refuses the same changes whatever writes them.
      await expect(t.prisma.category.update({ where: { id: leafId }, data: { slug: `x-${stamp}` } })).rejects.toThrow(/reserved for configurable modules/);
      await expect(t.prisma.categoryPlacementRule.delete({ where: { categoryId: leafId } })).rejects.toThrow(/reserved for configurable modules/);
      // A display rename stays allowed; then everything is as before.
      await c0(editor, before.name);
      expect(await t.prisma.category.findUniqueOrThrow({ where: { id: leafId }, include: { placementRule: true } })).toEqual(before);
      // The placement overview counts no template product as mismatched (empty rule = the product decides; review C2).
      const overview = await t.http().get(`${api}/admin/placement`).set(bearer(admin)).expect(200);
      expect(overview.body.rules.find((r: { categoryId: string }) => r.categoryId === leafId)).toMatchObject({ products: 1, mismatched: 0 });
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
      for (const query of [{ category: 'mutfak-modulu' }, { category: 'mutfak' }, { vendor: 'renoda-standart-seri' }, { pageSize: 60, sort: 'newest' }])
        expect(body(await t.http().get(`${api}/products`).query(query).expect(200))).not.toContain(templateId);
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
      // 01b-2 allow-list (§3.3): the editor batch makes a platform product of an ACTIVE line available, with its template facts.
      const batch = await t.http().get(`${api}/products/batch`).query({ ids: templateId }).expect(200);
      expect(batch.body).toEqual([expect.objectContaining({ id: templateId, available: true, configTemplate: expect.objectContaining({ lineId, lineStatus: 'ACTIVE' }) })]);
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

    it('a share of a design holding a plain template item shows it (01b-2 allow-list) with neither a price nor a vendor subtotal', async () => {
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
      // 01b-2 (§3.3, third allow-list place): the share lets the ACTIVE line's platform product back in; it is never priced.
      expect(pub.body.design.scene.items.map((i: { id: string }) => i.id)).toEqual(['tpl']);
      expect(pub.body.products.map((p: { id: string }) => p.id)).toEqual([templateId]);
      expect(pub.body.design.cost).toMatchObject({ lines: [], vendors: [], configuredLines: [], unpriced: ['tpl'], total: 0 });
      expect(JSON.stringify(pub.body.design.cost)).not.toContain('renoda-standart-seri');
      // Review S7: with the flag off a copy of it is refused (a template product is custom furniture even as a plain item).
      const invite = await t.http().post(`${api}/designs/${design.body.id}/copy-invites`).set(as).expect(201);
      const other = await registerUser(t);
      emails.push(other.email);
      expect((await t.http().post(`${api}/copy-invites/${invite.body.code}/accept`).set(bearer(other.accessToken)).expect(422)).body.code).toBe('FEATURE_DISABLED');
    });
  });

  describe('JSON nesting depth (review)', () => {
    it('PATCH /users/me with a deeply nested body is 400 PAYLOAD_TOO_DEEP, not 500', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      let deep: unknown = 'x';
      for (let i = 0; i < 1000; i++) deep = [deep];
      expect((await t.http().patch(`${api}/users/me`).set(bearer(user.accessToken)).send({ name: 'Deep', extra: deep }).expect(400)).body.code).toBe('PAYLOAD_TOO_DEEP');
      // 64 levels still parse and reach the pipe (which refuses the unknown property as an ordinary 400).
      let ok: unknown = 'x';
      for (let i = 0; i < 62; i++) ok = [ok];
      expect((await t.http().patch(`${api}/users/me`).set(bearer(user.accessToken)).send({ extra: ok }).expect(400)).body.code).not.toBe('PAYLOAD_TOO_DEEP');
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
