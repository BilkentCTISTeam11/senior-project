import { CONFIG_PAYLOAD_VERSION } from '@keyif/scene-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { AppConfigService } from '../src/config/app-config.service';
import { ConfigLinesService } from '../src/config-lines/config-lines.service';
import { PLATFORM_LINE_OWNER } from '../src/config-lines/platform-owner';
import { Refusal } from '../src/bootstrap/refusal';
import { main, seedInContext } from '../src/config-lines/seed/cli';
import { loadRenodaStandardLine, type SeedLineData } from '../src/config-lines/seed/line-data';
import { runLineSeed, stableJson, type LineSeedOptions } from '../src/config-lines/seed/line-seed';
import { type AdminRole } from '../src/generated/prisma/client';
import { buildPerfKitchenScene, devKitchenServices, PERF_DESIGN_NAME, PERF_EMAIL, PERF_EXPECTED_ISSUES, PERF_LAMP_SLUG, PERF_PARTITION, PERF_ROOM, perfLamp, perfPartitionId, perfTemplates, perfWallIds, perfWorktopIds, seedPerfKitchen } from '../prisma/dev/perf-kitchen';
import { bearer, createTestApp, registerUser, type TestApp, unique } from './helpers/app';
import { E2E_ADMIN_EMAIL } from './helpers/e2e-admin';
import { cv3E2eDatabase } from './helpers/recess-fixture';

/**
 * CV3-02c: the Renoda standard line seed (`config-line:seed`) and the 02b performance design, on `keyif_cv3_e2e` only
 * (the suite refuses any other database). The seed runs in its own Nest application context, in process, as the e2e
 * super admin (its audit rows go with that account at teardown). The platform owner is a singleton, so the suite removes
 * the platform owner rows (and with them the seeded line) before and after it runs.
 */
describe('CV3-02c config-line seed', () => {
  // keyif_cv3_e2e locally; the throwaway `keyif` Postgres of GitHub Actions CI (see assertE2eDatabase).
  const DATABASE = cv3E2eDatabase();
  const api = '/api/v1';
  const CV3 = { 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2' };
  const emails: string[] = [];
  const data = loadRenodaStandardLine();
  let t: TestApp;
  let flagOn = false;

  const run = async (options: Partial<LineSeedOptions> = {}, lineData: SeedLineData = data) => {
    const lines: string[] = [];
    const result = await seedInContext({ actorEmail: E2E_ADMIN_EMAIL, expectDatabase: DATABASE, apply: false, activate: false, ...options }, (l) => lines.push(l), lineData);
    return { ...result, lines };
  };
  const ops = (writes: { op: string }[]) => writes.map((w) => w.op);

  async function purgePlatformOwner(): Promise<void> {
    const vendorIds = [...new Set([PLATFORM_LINE_OWNER.vendorId, ...(await t.prisma.platformVendor.findMany()).map((p) => p.vendorId)])];
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.configLine.deleteMany({ where: { ownerVendorId: { in: vendorIds } } });
    await t.prisma.platformVendor.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { OR: [{ id: PLATFORM_LINE_OWNER.userId }, { vendorProfile: { id: { in: vendorIds } } }] } });
  }

  /** Everything a seed run may write, as one comparable value. */
  async function snapshot() {
    const [lines, templates, revisions, owners, audit] = await Promise.all([
      t.prisma.configLine.findMany({ orderBy: { id: 'asc' }, select: { id: true, slug: true, status: true, contentVersion: true, options: true, carcassDefaults: true } }),
      t.prisma.productConfigTemplate.findMany({ orderBy: { productId: 'asc' }, select: { productId: true, seedKey: true, currentRev: true, product: { select: { width: true, contentVersion: true } } } }),
      t.prisma.productConfigTemplateRev.count(),
      t.prisma.platformVendor.count(),
      t.prisma.adminAuditLog.count({ where: { actorId: (await actor()).id } }),
    ]);
    return JSON.stringify({ lines, templates, revisions, owners, audit });
  }

  async function staff(role: AdminRole, extra: { memberStatus?: 'DISABLED'; suspended?: boolean } = {}) {
    const email = `${unique(`cv3c-${role.toLowerCase()}`)}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({
      data: { email, name: `CV3c ${role}`, role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword('password123'), ...(extra.suspended ? { status: 'SUSPENDED' } : {}) },
    });
    await t.prisma.adminMember.create({ data: { userId: user.id, role, ...(extra.memberStatus ? { status: extra.memberStatus, disabledAt: new Date() } : {}) } });
    return email;
  }

  const actor = async () => {
    const u = await t.prisma.user.findUniqueOrThrow({ where: { email: E2E_ADMIN_EMAIL } });
    return { id: u.id, email: u.email, role: u.role, adminRole: 'SUPER_ADMIN' as const };
  };

  beforeAll(async () => {
    t = await createTestApp();
    const db = (await t.prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`)[0]?.db;
    if (db !== DATABASE) throw new Error(`This suite runs on ${DATABASE} only (connected to ${db})`);
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key === 'CUSTOM_FURNITURE_ENABLED' ? flagOn : get(key))) as typeof config.get;
    await purgePlatformOwner();
    await t.prisma.user.deleteMany({ where: { email: PERF_EMAIL } });
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await purgePlatformOwner();
      await t.prisma.user.deleteMany({ where: { email: { in: [...emails, PERF_EMAIL] } } });
    } finally {
      await t.close();
    }
  });

  describe('refusals before any write', () => {
    it('refuses a database other than --expect-database, and the CLI needs both required flags', async () => {
      const before = await snapshot();
      await expect(run({ expectDatabase: 'keyif_cv3', apply: true })).rejects.toThrow(
        new RegExp(`^Connected to database "${DATABASE}" on (localhost|127\\.0\\.0\\.1):(5432|55432), expected "keyif_cv3"; nothing was written$`),
      );
      expect(await main(['--actor-email', E2E_ADMIN_EMAIL, '--expect-database', 'keyif_cv3', '--apply'])).toBe(1);
      expect(await main(['--actor-email', E2E_ADMIN_EMAIL, '--apply'])).toBe(2);
      expect(await snapshot()).toBe(before);
    });

    it('requires an active ADMIN that may author the catalogue', async () => {
      const before = await snapshot();
      const user = await registerUser(t);
      emails.push(user.email);
      const cases: [string, RegExp][] = [
        [`nobody-${unique('x')}@test.local`, /--actor-email is not an admin account/],
        [user.email, /--actor-email is not an admin account/],
        [await staff('SUPER_ADMIN', { memberStatus: 'DISABLED' }), /the admin membership is not active/],
        [await staff('SUPER_ADMIN', { suspended: true }), /the admin account is deleted or suspended/],
        [await staff('CONTENT_EDITOR'), /role CONTENT_EDITOR may not author the catalogue/],
        [await staff('ANALYST'), /role ANALYST may not author the catalogue/],
      ];
      for (const [actorEmail, message] of cases) await expect(run({ actorEmail, apply: true })).rejects.toThrow(message);
      // A catalogue role may (dry run: nothing written).
      expect((await run({ actorEmail: await staff('VENDOR_OPS') })).applied).toBe(false);
      expect(await snapshot()).toBe(before);
    });

    it('fails the preconditions when an appliance category is missing', async () => {
      const before = await snapshot();
      const missing = structuredClone(data);
      missing.templates[3]!.rawPayload.slots![0]!.acceptsCategorySlugs = ['cv3c-yok'];
      await expect(run({ apply: true }, missing)).rejects.toThrow(/Preconditions failed; nothing was written:\n {2}- category: appliance category "cv3c-yok" is missing/);
      expect(await snapshot()).toBe(before);
    });
  });

  describe('dry run, apply, re-run, payload change', () => {
    let lineId: string;

    it('a dry run plans one line and 18 templates and writes nothing', async () => {
      const before = await snapshot();
      const dry = await run({ activate: true });
      expect(dry.applied).toBe(false);
      expect(ops(dry.plan.writes)).toEqual(['line.create', ...Array(18).fill('template.create'), 'line.activate']);
      expect(dry.lines.at(-1)).toBe('dry run: 20 writes planned, nothing written (pass --apply)');
      expect(await snapshot()).toBe(before);
    });

    it('apply creates the line and its 18 templates once, through the service', async () => {
      // Other suites' audit rows of the same e2e admin stay until the global teardown: count only this run's.
      const since = new Date();
      const done = await run({ apply: true, activate: true });
      expect(done.applied).toBe(true);
      lineId = done.lineId!;
      const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId }, include: { templates: { include: { product: true, currentRevision: true } } } });
      expect(line).toMatchObject({ slug: 'renoda-standart', name: 'Renoda Standart', kind: 'KITCHEN', status: 'ACTIVE', ownerKind: 'PLATFORM', ownerVendorId: PLATFORM_LINE_OWNER.vendorId });
      expect(stableJson(line.carcassDefaults)).toBe(stableJson(data.line.carcassDefaults));
      expect(line.templates.map((tp) => tp.seedKey).sort()).toEqual(data.templates.map((tp) => tp.seedKey).sort());
      const firin = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'firin' } });
      for (const tp of line.templates) {
        const d = data.templates.find((x) => x.seedKey === tp.seedKey)!;
        expect(tp).toMatchObject({ moduleType: d.moduleType, currentRev: 1, currentRevision: { payloadVersion: CONFIG_PAYLOAD_VERSION } });
        expect(tp.product).toMatchObject({ name: d.name, width: d.width, height: d.height, depth: d.depth, sku: null, status: 'ACTIVE', price: expect.anything() });
        expect(tp.product.moderatedVersion).toBe(tp.product.contentVersion);
      }
      expect((line.templates.find((tp) => tp.seedKey === 'firin-alti')!.currentRevision.payload as { slots: unknown[] }).slots).toEqual([
        { key: 'firin', kind: 'OVEN_UNDER', acceptsCategoryIds: [firin.id] },
      ]);
      expect(await t.prisma.productConfigTemplateRev.count({ where: { product: { configTemplate: { lineId } } } })).toBe(18);
      const audit = await t.prisma.adminAuditLog.groupBy({ by: ['action'], where: { actorId: (await actor()).id, action: { startsWith: 'config.' }, createdAt: { gte: since } }, _count: true });
      expect(Object.fromEntries(audit.map((a) => [a.action, a._count]))).toEqual({
        'config.platform_owner.create': 1, 'config.line.create': 1, 'config.template.create': 18, 'config.line.update': 1,
      });
      // The editor's read serves the line with its carcass (flag-independent).
      const options = await t.http().get(`${api}/config-lines/${lineId}/options`).set(bearer((await registerUser(t)).accessToken)).expect(200);
      expect(options.body.carcassDefaults).toEqual(data.line.carcassDefaults);
    });

    it('a re-run is a no-op', async () => {
      const before = await snapshot();
      const again = await run({ apply: true, activate: true });
      expect(again.plan.writes).toEqual([]);
      expect(again.applied).toBe(false);
      expect(again.lines.at(-1)).toBe('nothing to do');
      expect(await snapshot()).toBe(before);
    });

    it('an admin-changed seed template is a note by default, and one revision back to the data with --revise-templates', async () => {
      const lines = t.app.get(ConfigLinesService);
      const alt = await t.prisma.productConfigTemplate.findUniqueOrThrow({ where: { lineId_seedKey: { lineId, seedKey: 'alt-dolap' } }, include: { currentRevision: true } });
      const original = alt.currentRevision.payload as { options: Record<string, unknown> };
      const edited = { ...original, options: { ...original.options, shelves: { values: [0, 1, 2], default: 2 } } };
      await lines.createRevision(alt.productId, { baseRev: 1, payload: edited, width: 0.8 }, await actor());
      const before = await snapshot();

      // Without the flag: reported, nothing written, even with --apply.
      const kept = await run({ apply: true, activate: true });
      expect(kept.plan.writes).toEqual([]);
      expect(kept.plan.notes).toEqual(['template alt-dolap: current revision 2 differs from the data (payload, size); kept (pass --revise-templates to revert it)']);
      expect(await snapshot()).toBe(before);

      const dry = await run({ reviseTemplates: true });
      expect(dry.plan.writes).toEqual([{ op: 'template.revise', seedKey: 'alt-dolap', productId: alt.productId, baseRev: 2, changes: ['payload', 'size'] }]);
      expect(await snapshot()).toBe(before);

      await run({ apply: true, reviseTemplates: true });
      const after = await t.prisma.productConfigTemplate.findUniqueOrThrow({ where: { productId: alt.productId }, include: { currentRevision: true, product: true } });
      expect(after.currentRev).toBe(3);
      expect(stableJson(after.currentRevision.payload)).toBe(stableJson(original));
      expect(after.product.width).toBe(0.6);
      expect(await t.prisma.productConfigTemplateRev.count({ where: { productId: alt.productId } })).toBe(3);
      expect(await t.prisma.productConfigTemplateRev.count({ where: { product: { configTemplate: { lineId } } } })).toBe(20);
      expect((await run({ apply: true, reviseTemplates: true })).plan.writes).toEqual([]);
    });

    it('keeps admin edits to the line: an extra option and edited labels are notes, never writes', async () => {
      const lines = t.app.get(ConfigLinesService);
      const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } });
      const options = structuredClone(line.options) as { frontFinish: { id: string; labelTr: string }[] };
      options.frontFinish[0]!.labelTr = 'Mat beyaz (admin)';
      options.frontFinish.push({ id: 'cv3c-extra', labelTr: 'Ek', labelEn: 'Extra' } as never);
      await lines.updateLine(lineId, { contentVersion: line.contentVersion, options }, await actor());
      const before = await snapshot();
      const again = await run({ apply: true, activate: true });
      expect(again.plan.writes).toEqual([]);
      expect(again.plan.notes).toEqual([
        "option frontFinish.white-matt: labels differ from the data; the line's labels kept",
        'option frontFinish.cv3c-extra: not in the data; kept',
      ]);
      expect(await snapshot()).toBe(before);
    });

    it('refuses frozen differences on the published line with nothing written', async () => {
      const before = await snapshot();
      const carcass = structuredClone(data);
      carcass.line.carcassDefaults.panelT = 0.019;
      const moduleType = structuredClone(data);
      moduleType.templates[0]!.moduleType = 'BASE_DRAWER';
      const option = structuredClone(data);
      option.line.options.frontFinish[1]!.colourHex = '#000000';
      const cases: [SeedLineData, RegExp][] = [
        [carcass, /line renoda-standart: carcass defaults differ from the data and are frozen \(status ACTIVE\); write a new line/],
        [moduleType, /template alt-dolap: module type BASE, the data says BASE_DRAWER \(immutable; write a new template\)/],
        [option, /option frontFinish\.white-gloss: changed in the data \(colour, material key and tier are frozen; write a new line\)/],
      ];
      for (const [lineData, message] of cases) {
        const refused = run({ apply: true, activate: true, reviseTemplates: true }, lineData);
        await expect(refused).rejects.toThrow(Refusal);
        await expect(run({ apply: true, activate: true, reviseTemplates: true }, lineData)).rejects.toThrow(message);
      }
      expect(await snapshot()).toBe(before);
    });

    it('leaves a soft-deleted seed template and a HIDDEN line alone', async () => {
      const lines = t.app.get(ConfigLinesService);
      const shelf = await t.prisma.productConfigTemplate.findUniqueOrThrow({ where: { lineId_seedKey: { lineId, seedKey: 'acik-raf' } } });
      await t.prisma.product.update({ where: { id: shelf.productId }, data: { deletedAt: new Date() } });
      const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } });
      await lines.updateLine(lineId, { contentVersion: line.contentVersion, status: 'HIDDEN' }, await actor());
      try {
        const before = await snapshot();
        const again = await run({ apply: true, activate: true, reviseTemplates: true });
        expect(again.plan.writes).toEqual([]);
        expect(again.plan.notes).toEqual(expect.arrayContaining([
          'template acik-raf: its product was deleted by an admin; left alone',
          'line: HIDDEN by an admin; --activate leaves it hidden',
        ]));
        expect(await snapshot()).toBe(before);
        expect((await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } })).status).toBe('HIDDEN');
      } finally {
        await t.prisma.product.update({ where: { id: shelf.productId }, data: { deletedAt: null } });
        const hidden = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } });
        await lines.updateLine(lineId, { contentVersion: hidden.contentVersion, status: 'ACTIVE' }, await actor());
      }
    });

    it('the plan is the contract: a line changed after the plan read stops the run (no further writes)', async () => {
      const real = t.app.get(ConfigLinesService);
      const admin = await actor();
      // An admin PATCH lands between the plan read and the seed's first line write.
      const racing = Object.create(real) as ConfigLinesService;
      racing.updateLine = async (id, dto, who) => {
        const now = await t.prisma.configLine.findUniqueOrThrow({ where: { id } });
        await real.updateLine(id, { contentVersion: now.contentVersion, name: 'Renoda Standart (admin)' }, admin);
        return real.updateLine(id, dto, who);
      };
      const added = structuredClone(data);
      added.line.options.frontFinish.push({ id: 'cv3c-new', labelTr: 'Yeni', labelEn: 'New' });
      const deps = { prisma: t.prisma, lines: racing, databaseUrl: process.env.DATABASE_URL! };
      const opts = { actorEmail: E2E_ADMIN_EMAIL, expectDatabase: DATABASE, apply: true, activate: true };
      await expect(runLineSeed(deps, added, opts)).rejects.toThrow(/^The line renoda-standart changed after the plan was read \(409 CONFIG_LINE_VERSION_CONFLICT\); nothing more was written/);
      const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } });
      expect(line.name).toBe('Renoda Standart (admin)');
      expect((line.options as { frontFinish: { id: string }[] }).frontFinish.map((o) => o.id)).not.toContain('cv3c-new');
      await real.updateLine(lineId, { contentVersion: line.contentVersion, name: 'Renoda Standart' }, admin);
    });

    it('runs through the hand-wired dev services the dev seed uses (dry run)', async () => {
      const before = await snapshot();
      const services = devKitchenServices();
      try {
        const dry = await runLineSeed(
          { prisma: services.prisma, lines: services.lines, databaseUrl: services.databaseUrl },
          data,
          { actorEmail: E2E_ADMIN_EMAIL, expectDatabase: DATABASE, apply: false, activate: true },
        );
        expect(dry.plan.line).toMatchObject({ id: lineId, status: 'ACTIVE' });
        expect(dry.plan.writes).toEqual([]);
      } finally {
        await services.prisma.$disconnect();
      }
      expect(await snapshot()).toBe(before);
    });
  });

  describe('failure, concurrency and the perf design', () => {
    it('a failure mid-apply leaves a DRAFT line, releases the lock, and the next run converges', async () => {
      await purgePlatformOwner();
      const broken = structuredClone(data);
      // The 10th template fails the service's write-time registry check (422) after nine were written.
      broken.templates[9]!.rawPayload.options = { shelves: { values: [99], default: 99 } };
      await expect(run({ apply: true, activate: true }, broken)).rejects.toMatchObject({ status: 422 });
      const line = await t.prisma.configLine.findUniqueOrThrow({ where: { slug: 'renoda-standart' }, include: { _count: { select: { templates: true } } } });
      expect(line.status).toBe('DRAFT');
      expect(line._count.templates).toBe(9);
      const held = await t.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
      expect(Number(held[0]!.n)).toBe(0);
      const next = await run({ apply: true, activate: true });
      expect(ops(next.plan.writes)).toEqual([...Array(9).fill('template.create'), 'line.activate']);
      expect(await t.prisma.configLine.findUniqueOrThrow({ where: { slug: 'renoda-standart' }, include: { _count: { select: { templates: true } } } })).toMatchObject({
        status: 'ACTIVE', _count: { templates: 18 },
      });
      expect((await run({ apply: true, activate: true })).plan.writes).toEqual([]);
    });

    it('two concurrent runs create the line and its templates exactly once', async () => {
      await purgePlatformOwner();
      const results = await Promise.all([run({ apply: true, activate: true }), run({ apply: true, activate: true })]);
      expect(results.map((r) => r.plan.writes.length).sort((a, b) => a - b)).toEqual([0, 20]);
      expect(new Set(results.map((r) => r.lineId)).size).toBe(1);
      expect(await t.prisma.configLine.count({ where: { slug: 'renoda-standart' } })).toBe(1);
      expect(await t.prisma.productConfigTemplate.count({ where: { line: { slug: 'renoda-standart' } } })).toBe(18);
      expect(await t.prisma.productConfigTemplateRev.count({ where: { product: { configTemplate: { line: { slug: 'renoda-standart' } } } } })).toBe(18);
    });

    it('the 25-module U kitchen plus the partition runs (03d) with its ceiling lamp passes the server check with CUSTOM_FURNITURE_ENABLED on', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      const roomId = (await t.http().post(`${api}/rooms/rect`).set(as).send(PERF_ROOM).expect(201)).body.id as string;
      const designId = (await t.http().post(`${api}/designs`).set(as).send({ roomId, name: PERF_DESIGN_NAME }).expect(201)).body.id as string;
      const lamp = await perfLamp(t.prisma);
      expect(lamp, `${PERF_LAMP_SLUG} seeded`).not.toBeNull();
      // CV3-03d: the partition, as the dev seed adds it with a room PATCH.
      await t.http().patch(`${api}/rooms/${roomId}`).set(as).send({ structures: [PERF_PARTITION] }).expect(200);
      const roomDocument = (await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document;
      const partitionId = perfPartitionId(roomDocument);
      expect(partitionId).not.toBeNull();
      const scene = buildPerfKitchenScene(roomId, await perfTemplates(t.prisma), lamp, perfWallIds(roomDocument), partitionId, await perfWorktopIds(t.prisma));
      // CV3-04 §10: a line without the worktop options is refused with a clear message.
      expect(() => buildPerfKitchenScene(roomId, new Map(), lamp, perfWallIds(roomDocument), partitionId, [])).toThrow(/no visible worktop option "oak"; run the config-line seed/);
      expect(scene.items).toHaveLength(30);
      expect(scene.items.filter((i) => i.anchor === 'CEILING').map((i) => i.productId)).toEqual([lamp!.productId]);
      expect(scene.items.filter((i) => i.config)).toHaveLength(29);
      expect(scene.items.filter((i) => i.anchor === 'WALL')).toHaveLength(10);
      // CV3-03 §7: six real runs (BASE and WALL on walls 3, 0 and 1), every module a member.
      expect(scene.kitchenRuns?.map((r) => [r.kind, r.fixedEnd, r.corners])).toEqual([
        ['BASE', 'END', { end: 'perf-run-b0' }],
        ['BASE', 'START', { start: 'perf-run-b3', end: 'perf-run-b1' }],
        ['BASE', 'START', { start: 'perf-run-b0' }],
        ['WALL', 'END', { end: 'perf-run-w0' }],
        ['WALL', 'START', { start: 'perf-run-w3', end: 'perf-run-w1' }],
        ['WALL', 'START', { start: 'perf-run-w0' }],
        ['BASE', 'START', undefined],
        ['WALL', 'START', undefined],
      ]);
      expect(scene.kitchenRuns!.slice(6).map((r) => r.wall)).toEqual([{ structureId: partitionId, side: 'B' }, { structureId: partitionId, side: 'B' }]);
      expect(scene.items.filter((i) => i.config).every((i) => i.runId !== undefined && i.runOffset !== undefined)).toBe(true);
      // The perf design uses the 17 v1 templates (D13's boy-dolgu is not in it).
      expect(new Set(scene.items.filter((i) => i.config).map((i) => i.productId)).size).toBe(17);

      flagOn = false;
      expect((await t.http().post(`${api}/designs/${designId}/check`).set(as).set(CV3).send({ scene }).expect(422)).body.code).toBe('FEATURE_DISABLED');
      flagOn = true;
      try {
        const checked = await t.http().post(`${api}/designs/${designId}/check`).set(as).set(CV3).send({ scene });
        expect(checked.status, JSON.stringify(checked.body)).toBe(201);
        // No BLOCK, and exactly the expected WARNING: the blind corner pulled 5 mm more than the minimum.
        expect(checked.body.validation.issues.map((i: { code: string; severity: string; itemIds: string[] }) => `${i.code}:${i.severity}:${i.itemIds.join(',')}`))
          .toEqual([...PERF_EXPECTED_ISSUES]);
        expect(checked.body.validation.ok).toBe(true);
        // CV3-04b §10: worktops and plinths on the four base runs, cornices on the four wall runs (quantities only).
        const runLines = checked.body.cost.runLines as { runId: string; kind: string; worktop?: { finish: string; slabs: number }; plinth?: { finish: string }; cornice?: { finish: string } }[];
        expect(runLines.filter((l) => l.kind === 'BASE').map((l) => [l.runId, l.worktop?.finish, l.plinth?.finish])).toEqual([
          ['perf-run-b3', 'oak', 'anthracite-matt'], ['perf-run-b0', 'oak', 'anthracite-matt'], ['perf-run-b1', 'oak', 'anthracite-matt'], ['perf-run-pb', 'white-quartz', 'anthracite-matt'],
        ]);
        expect(runLines.filter((l) => l.kind === 'WALL').map((l) => l.cornice?.finish)).toEqual(['white-matt', 'white-matt', 'white-matt', 'white-matt']);
        // Run lines add nothing to the total: it is exactly the priced items and surfaces (04b review mn-5).
        const priced = (checked.body.cost.lines as { unitPrice: number }[]).reduce((n, l) => n + l.unitPrice, 0)
          + (checked.body.cost.surfaceLines as { total: number }[]).reduce((n, l) => n + l.total, 0);
        expect(checked.body.cost.total).toBeCloseTo(priced, 6);
        expect(runLines.length).toBeGreaterThan(0);
        // §11 03b: the seeded runs scene saves, stored with derived poses (wall units top-aligned at 1.45 + 0.72).
        const saved = await t.http().put(`${api}/designs/${designId}`).set(as).set(CV3).send({ scene, baseVersion: 1 });
        expect(saved.status, JSON.stringify(saved.body).slice(0, 400)).toBe(200);
        const hung = (saved.body.scene.items as { anchor: string; position: { y: number }; config?: { height: number } }[]).filter((i) => i.anchor === 'WALL');
        for (const i of hung) expect(i.position.y + i.config!.height).toBeCloseTo(2.17, 9);
        // The partition runs stand on face B (z = 1.95), facing the kitchen, with no wall index.
        const p1 = (saved.body.scene.items as { id: string; position: { x: number; z: number }; wallIndex?: number }[]).find((i) => i.id === 'perf-p1')!;
        expect(p1.position.x).toBeCloseTo(1.5, 9);
        expect(p1.position.z).toBeCloseTo(1.95 - 0.3, 9);
        expect(p1.wallIndex).toBeUndefined();
      } finally {
        flagOn = false;
      }
    });

    it('the dev seed creates the perf design once and finds it again by name', async () => {
      const services = devKitchenServices();
      try {
        const log: string[] = [];
        const first = await seedPerfKitchen(services, 'perf-e2e-password', (l) => log.push(l));
        const second = await seedPerfKitchen(services, 'perf-e2e-password', (l) => log.push(l));
        expect(second.designId).toBe(first.designId);
        const line = 'perf design check: ok=true, 1 issues (0 BLOCK): CORNER_GAP:WARNING';
        expect(log.filter((l) => l.startsWith('perf design check:'))).toEqual([line, line]);
        expect(log.at(-1)).toMatch(/^perf design: .+ unchanged \(version 2\)$/);
        const design = await t.prisma.design.findUniqueOrThrow({ where: { id: first.designId }, include: { user: true } });
        expect(design).toMatchObject({ name: PERF_DESIGN_NAME, itemCount: 30, user: { email: PERF_EMAIL, role: 'END_USER' } });
        expect(log.filter((l) => l.endsWith('partition added'))).toHaveLength(1);
        expect(await t.prisma.design.count({ where: { user: { email: PERF_EMAIL } } })).toBe(1);
      } finally {
        await services.prisma.$disconnect();
      }
    });
  });
});
