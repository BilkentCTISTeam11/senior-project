import { CreditsService } from '../src/billing/credits.service';
import { EntitlementsService } from '../src/entitlements/entitlements.service';
import { hashPassword } from '../src/auth/password';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import { type AdminRole } from '../src/generated/prisma/client';
import { SESSION_ZONES, sessionZone } from './helpers/session-zone';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const DAY = 86_400_000;

/** Faz 6 — overview (A09), analytics (A16), plans and limits (A19), costs and infrastructure (A26). */
describe.each(SESSION_ZONES)('admin insights (%s session)', (zone) => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('ins');
  const emails: string[] = [];
  const categoryIds: string[] = [];
  const planIds: string[] = [];
  let planBackup: { id: string; listingQuota: number | null; modelQuota: number | null } | null = null;

  const race = async (requests: Promise<{ status: number }>[]) => (await Promise.all(requests)).map((r) => r.status).sort();

  async function vendor(label: string, approve = true) {
    const v = await registerVendor(t, `Insights ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    if (approve) await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return me.body.id as string;
  }

  async function staff(role: AdminRole) {
    const email = `${unique(`ins-${role.toLowerCase()}`)}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({ data: { email, name: `Ins ${role}`, role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword('password123') } });
    await t.prisma.adminMember.create({ data: { userId: user.id, role } });
    return loginAs(t, email, 'password123');
  }

  beforeAll(async () => {
    t = await createTestApp([sessionZone(zone)]);
    admin = await adminToken(t);
  });

  it('runs in the session zone under test', async () => {
    expect(await t.prisma.$queryRaw`SELECT current_setting('TimeZone') AS zone`).toEqual([{ zone }]);
  });

  afterAll(async () => {
    if (planBackup) await t.prisma.planDefinition.update({ where: { id: planBackup.id }, data: { listingQuota: planBackup.listingQuota, modelQuota: planBackup.modelQuota } });
    await t.prisma.systemSetting.deleteMany({ where: { key: { in: ['cost.modelJob', 'cost.visualSearchPer1000'] } } });
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email = ANY(${emails}))`,
    ]);
    await t.prisma.product.deleteMany({ where: { categoryId: { in: categoryIds } } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.userSubscription.deleteMany({ where: { planId: { in: planIds } } });
    await t.prisma.planDefinition.deleteMany({ where: { id: { in: planIds } } });
    for (const id of [...categoryIds].reverse()) await t.prisma.category.deleteMany({ where: { id } });
    await t.close();
  });

  it('routes are admin-only; overview and analytics are open to every role, plans and costs are not', async () => {
    const user = await registerUser(t);
    emails.push(user.email);
    for (const path of ['/api/v1/admin/overview', '/api/v1/admin/analytics', '/api/v1/admin/plans', '/api/v1/admin/costs']) {
      await t.http().get(path).expect(401);
      await t.http().get(path).set(bearer(user.accessToken)).expect(403);
    }
    const editor = await staff('CONTENT_EDITOR');
    await t.http().get('/api/v1/admin/overview').set(bearer(editor)).expect(200);
    await t.http().get('/api/v1/admin/analytics').set(bearer(editor)).expect(200);
    await t.http().get('/api/v1/admin/plans').set(bearer(editor)).expect(403);
    await t.http().get('/api/v1/admin/costs').set(bearer(editor)).expect(403);
    const analyst = await staff('ANALYST');
    await t.http().get('/api/v1/admin/plans').set(bearer(analyst)).expect(200);
    const plan = (await t.http().get('/api/v1/admin/plans').set(bearer(analyst)).expect(200)).body.plans[0];
    await t.http().patch(`/api/v1/admin/plans/${plan.id}`).set(bearer(analyst)).send({ limits: {}, expected: {}, note: 'deneme' }).expect(403);
  });

  it('overview counts pending work and compares response times with the A18 targets', async () => {
    const before = (await t.http().get('/api/v1/admin/overview').set(bearer(admin)).expect(200)).body;
    await vendor('pending', false);
    const after = (await t.http().get('/api/v1/admin/overview').set(bearer(admin)).expect(200)).body;
    expect(after.cards.pendingVendors.count).toBe(before.cards.pendingVendors.count + 1);
    expect(after.queues.map((q: { key: string }) => q.key)).toEqual(['vendors', 'products', 'reports', 'appeals']);
    expect(after.responseTimes.target).toEqual({ vendor: 48, product: 24, report: 24 });
    expect(after.health.liveProducts).toBeGreaterThanOrEqual(0);
    const csv = await t.http().get('/api/v1/admin/overview/export.csv').set(bearer(admin)).expect(200);
    expect(csv.text).toContain('Bekleyen vendor');
  });

  it('analytics counts real events in the period against the previous one, by vendor and category', async () => {
    const vendorId = await vendor('analytics');
    const root = await t.prisma.category.create({ data: { name: `Ins Root ${stamp}`, slug: `ins-root-${stamp}`, depth: 0 } });
    const leaf = await t.prisma.category.create({ data: { name: `Ins Leaf ${stamp}`, slug: `ins-leaf-${stamp}`, depth: 1, parentId: root.id } });
    categoryIds.push(root.id, leaf.id);
    const mk = (n: number, complete: boolean) =>
      t.prisma.product.create({
        data: {
          vendorId,
          categoryId: leaf.id,
          name: `Ins ${n} ${stamp}`,
          slug: `ins-${n}-${stamp}`,
          price: 100,
          width: 1,
          depth: 1,
          height: 1,
          status: 'ACTIVE',
          description: complete ? 'x'.repeat(130) : '',
          materials: complete ? ['Meşe'] : [],
          images: complete ? { create: [0, 1, 2].map((i) => ({ objectKey: `test/${stamp}-${n}-${i}.jpg`, url: `https://example.test/${stamp}-${n}-${i}.jpg`, sortOrder: i })) } : undefined,
        },
      });
    const good = await mk(1, true);
    const poor = await mk(2, false);
    const now = Date.now();
    const event = (productId: string, type: 'VIEW' | 'PLACE', ago: number) => ({ productId, type, createdAt: new Date(now - ago) });
    await t.prisma.interactionEvent.createMany({
      data: [
        ...[1, 2, 3, 4].map(() => event(good.id, 'VIEW', DAY)),
        event(poor.id, 'VIEW', 2 * DAY),
        event(good.id, 'PLACE', DAY),
        // The previous 7-day period.
        event(good.id, 'VIEW', 9 * DAY),
        event(good.id, 'VIEW', 10 * DAY),
      ],
    });

    const a = (await t.http().get('/api/v1/admin/analytics').query({ days: '7', vendorId }).set(bearer(admin)).expect(200)).body;
    expect(a.cards.views).toEqual({ value: 5, change: 150 });
    expect(a.cards.places.value).toBe(1);
    expect(a.cards.activeVendors.value).toBe(1);
    expect(a.trend.reduce((n: number, r: { views: number }) => n + r.views, 0)).toBe(5);
    expect(a.categories[0]).toMatchObject({ id: root.id, views: 5 });
    expect(a.quality.groups.complete).toMatchObject({ products: 1, views: 4 });
    expect(a.quality.groups.incomplete).toMatchObject({ products: 1, views: 1 });
    expect(a.quality.completeLift).toBe(300);

    const byCategory = (await t.http().get('/api/v1/admin/analytics').query({ days: '7', categoryId: root.id }).set(bearer(admin)).expect(200)).body;
    expect(byCategory.cards.views.value).toBe(5);
    await t.http().get('/api/v1/admin/analytics').query({ days: '14' }).set(bearer(admin)).expect(400);
    const csv = await t.http().get('/api/v1/admin/analytics/export.csv').query({ days: '7', vendorId }).set(bearer(admin)).expect(200);
    expect(csv.text).toContain('Ürün görüntüleme,5');
  });

  it('plans: preview shows who would be over a limit; edits are compare-and-set, noted and audited', async () => {
    const vendorId = await vendor('plans');
    const v = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: vendorId }, include: { plan: true } });
    planBackup = { id: v.planId, listingQuota: v.plan.listingQuota, modelQuota: v.plan.modelQuota };
    const leaf = await t.prisma.category.create({ data: { name: `Ins Plan ${stamp}`, slug: `ins-plan-${stamp}`, depth: 0 } });
    categoryIds.push(leaf.id);
    for (const n of [1, 2, 3]) {
      await t.prisma.product.create({ data: { vendorId, categoryId: leaf.id, name: `Plan ${n} ${stamp}`, slug: `plan-${n}-${stamp}`, price: 1, width: 1, depth: 1, height: 1, status: 'ACTIVE' } });
    }

    const list = (await t.http().get('/api/v1/admin/plans').set(bearer(admin)).expect(200)).body;
    const row = list.plans.find((p: { id: string }) => p.id === v.planId);
    expect(row.members).toBeGreaterThanOrEqual(1);
    expect(row.usage.products).toBeGreaterThanOrEqual(3);
    expect(row.usage.ai).toBe(0);

    const preview = (await t.http().post(`/api/v1/admin/plans/${v.planId}/preview`).set(bearer(admin)).send({ limits: { listingQuota: 2 } }).expect(201)).body;
    expect(preview.overLimit.products).toBeGreaterThanOrEqual(1);
    expect((await t.http().post(`/api/v1/admin/plans/${v.planId}/preview`).set(bearer(admin)).send({ limits: { roomQuota: 2 } }).expect(400)).body.code).toBe('PLAN_FIELD');

    const current = v.plan.modelQuota;
    expect((await t.http().patch(`/api/v1/admin/plans/${v.planId}`).set(bearer(admin)).send({ limits: { modelQuota: 7 }, expected: { modelQuota: 999 }, note: 'Model kotası artışı' }).expect(409)).body.code).toBe('PLAN_CHANGED');
    const edit = () => t.http().patch(`/api/v1/admin/plans/${v.planId}`).set(bearer(admin)).send({ limits: { modelQuota: 7 }, expected: { modelQuota: current }, note: 'Model kotası artışı' });
    expect(await race([edit(), edit()])).toEqual([200, 409]);
    expect((await t.prisma.planDefinition.findUniqueOrThrow({ where: { id: v.planId } })).modelQuota).toBe(7);
    const audit = await t.prisma.adminAuditLog.findFirst({ where: { action: 'plan.update', targetId: v.planId }, orderBy: { createdAt: 'desc' } });
    expect(audit?.note).toBe('Model kotası artışı');
    expect(audit?.metadata).toMatchObject({ modelQuota: { from: current, to: 7 } });
  });

  it('AI-12 F5 + S6: end-user plans carry non-nullable AI limits; a monthly credits or modes edit applies at once', async () => {
    // A dedicated END_USER plan, so the shared user_free/premium rows other suites read are never edited here.
    const plan = await t.prisma.planDefinition.create({
      data: { code: `ins-ai-${stamp}`, audience: 'END_USER', name: `Ins AI ${stamp}`, isPublic: false, aiEnabled: true, monthlyCredits: 5, modes: ['fast', 'auto'] },
    });
    planIds.push(plan.id);
    const u = await registerUser(t);
    emails.push(u.email);
    const userId = (await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } })).id;
    await t.prisma.userSubscription.updateMany({ where: { userId, status: 'ACTIVE' }, data: { status: 'CANCELLED' } });
    await t.prisma.userSubscription.create({ data: { userId, planId: plan.id } });

    const row = (await t.http().get('/api/v1/admin/plans').set(bearer(admin)).expect(200)).body.plans.find((p: { id: string }) => p.id === plan.id);
    expect(row.limits).toMatchObject({ monthlyCredits: 5, modes: ['fast', 'auto'], aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 });
    // S6: the END_USER allowance and chat credits are not plan limits any more.
    expect(row.limits).not.toHaveProperty('aiAllowance');
    expect(row.limits).not.toHaveProperty('chatMonthlyCredits');

    const patch = (limits: Record<string, unknown>, expected: Record<string, unknown>) =>
      t.http().patch(`/api/v1/admin/plans/${plan.id}`).set(bearer(admin)).send({ limits, expected, note: 'AI limitleri' });
    for (const bad of [0, null, -1, 1.5]) {
      await patch({ aiDailyAttempts: bad }, { aiDailyAttempts: 10 }).expect(400);
      await patch({ aiMonthlyCostCapCents: bad }, { aiMonthlyCostCapCents: 50 }).expect(400);
    }
    // Modes must be a non-empty subset of the AI modes that keeps the default mode (auto).
    for (const bad of [[], ['turbo'], null, ['fast'], ['fast', 'balanced', 'strong']]) await patch({ modes: bad }, { modes: ['fast', 'auto'] }).expect(400);
    expect((await patch({ aiAllowance: 8 }, { aiAllowance: 0 }).expect(400)).body.code).toBe('PLAN_FIELD');
    await patch({ chatMonthlyCredits: 8 }, { chatMonthlyCredits: 0 }).expect(400);
    // A vendor plan does not take them.
    const vendorPlan = await t.prisma.planDefinition.findUniqueOrThrow({ where: { code: 'vendor_free' } });
    expect((await t.http().post(`/api/v1/admin/plans/${vendorPlan.id}/preview`).set(bearer(admin)).send({ limits: { aiDailyAttempts: 5 } }).expect(400)).body.code).toBe('PLAN_FIELD');
    expect((await t.http().post(`/api/v1/admin/plans/${vendorPlan.id}/preview`).set(bearer(admin)).send({ limits: { monthlyCredits: 5 } }).expect(400)).body.code).toBe('PLAN_FIELD');

    const changed = (await patch({ aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 }, { aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 }).expect(200)).body;
    expect(changed.limits).toMatchObject({ aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 });
    const audit = await t.prisma.adminAuditLog.findFirst({ where: { action: 'plan.update', targetId: plan.id }, orderBy: { createdAt: 'desc' } });
    expect(audit?.metadata).toMatchObject({ aiDailyAttempts: { from: 10, to: 30 }, aiMonthlyCostCapCents: { from: 50, to: 200 } });
    const me = (await t.http().get('/api/v1/users/me').set(bearer(u.accessToken)).expect(200)).body;
    expect(me.entitlements).toMatchObject({ credits: { total: 5 }, modes: ['fast', 'auto'] });
    // The hidden safety limits are read live server-side and never shown to the client.
    expect(me.entitlements).not.toHaveProperty('aiDailyAttempts');
    expect(me.entitlements).not.toHaveProperty('aiMonthlyCostCapCents');
    expect(await t.app.get(EntitlementsService).forUser(userId)).toMatchObject({ aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 });

    // S6: monthly credits and modes are read live from the plan row on every balance read (nothing to reset).
    const credits = t.app.get(CreditsService);
    await credits.spend(userId, { job: 'room_design', mode: 'auto', operationKey: `ins:${stamp}` });
    const preview = (await t.http().post(`/api/v1/admin/plans/${plan.id}/preview`).set(bearer(admin)).send({ limits: { monthlyCredits: 2 } }).expect(201)).body;
    expect(preview).toMatchObject({ members: 1, overLimit: { credits: 1 } });
    await patch({ monthlyCredits: 8, modes: ['fast', 'auto', 'strong'] }, { monthlyCredits: 5, modes: ['fast', 'auto'] }).expect(200);
    const after = (await t.http().get('/api/v1/users/me').set(bearer(u.accessToken)).expect(200)).body;
    expect(after.entitlements).toMatchObject({ credits: { total: 6, plan: { limit: 8, used: 2 } }, modes: ['fast', 'auto', 'strong'] });
  });

  it('costs: real counts, estimates only with unit prices, failed 3D jobs can be retried once', async () => {
    const empty = (await t.http().get('/api/v1/admin/costs').set(bearer(admin)).expect(200)).body;
    expect(empty.estimate).toEqual({ visualSearch: null, ai: null, models: null });
    expect(empty.trend).toHaveLength(6);
    expect(empty.usage.vendorAi).toBe(0);

    await t.http().put('/api/v1/admin/settings').set(bearer(admin)).send({ 'cost.modelJob': 10 }).expect(200);
    const priced = (await t.http().get('/api/v1/admin/costs').set(bearer(admin)).expect(200)).body;
    expect(priced.estimate.models).toBe(priced.usage.modelJobs * 10);

    const vendorId = await vendor('costs');
    const cat = await t.prisma.category.create({ data: { name: `Ins Cost ${stamp}`, slug: `ins-cost-${stamp}`, depth: 0 } });
    categoryIds.push(cat.id);
    const product = await t.prisma.product.create({ data: { vendorId, categoryId: cat.id, name: `Cost ${stamp}`, slug: `cost-${stamp}`, price: 1, width: 1, depth: 1, height: 1 } });
    const asset = await t.prisma.asset3D.create({
      data: { productId: product.id, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'FAILED', rawObjectKey: `missing/${stamp}.glb`, rejectionReason: 'Texture timeout' },
    });
    const listed = (await t.http().get('/api/v1/admin/costs').set(bearer(admin)).expect(200)).body;
    expect(listed.failed.find((f: { id: string }) => f.id === asset.id)).toMatchObject({ retryable: true, rejectionReason: 'Texture timeout' });

    const retry = () => t.http().post(`/api/v1/admin/costs/assets/${asset.id}/retry`).set(bearer(admin));
    expect(await race([retry(), retry()])).toEqual([200, 409]);
    expect(await t.prisma.adminAuditLog.count({ where: { action: 'asset.retry', targetId: asset.id } })).toBe(1);

    // The queue refuses the job: the asset goes back to FAILED with its reason, so it can be retried again later.
    const stuck = await t.prisma.asset3D.create({
      data: { productId: product.id, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'FAILED', rawObjectKey: `missing/${stamp}-2.glb`, rejectionReason: 'Texture timeout', version: 2 },
    });
    const add = vi.spyOn(Queue.prototype, 'add').mockRejectedValueOnce(new Error('queue down'));
    const refused = await t.http().post(`/api/v1/admin/costs/assets/${stuck.id}/retry`).set(bearer(admin)).expect(503);
    add.mockRestore();
    expect(refused.body.code).toBe('QUEUE_UNAVAILABLE');
    expect(await t.prisma.asset3D.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ status: 'FAILED', rejectionReason: 'Texture timeout' });
    expect(await t.prisma.adminAuditLog.count({ where: { action: 'asset.retry_failed', targetId: stuck.id } })).toBe(1);
    await t.http().get('/api/v1/admin/costs').query({ month: '2026-13' }).set(bearer(admin)).expect(400);
  });
});
