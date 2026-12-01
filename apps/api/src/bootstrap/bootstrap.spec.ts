import { describe, expect, it } from 'vitest';
import { PlanAudience } from '../generated/prisma/client';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  adminFromEnv,
  assertAdminAcceptable,
  ensureAdmin,
  isKnownDevPassword,
  KNOWN_DEV_PASSWORD_SHA256,
} from './admin';
import { preflight, preflightInputs } from './bootstrap';
import { describeError, Refusal } from './refusal';
import { parseArgs } from './cli';
import {
  assertOneDefaultPerAudience,
  planDefinitionProblems,
  planDefinitions,
  seedPlans,
} from './plans';
import { findRoomTemplatesDir } from './roomTemplates';

type Row = Record<string, unknown> & { code: string };
function fakePlanClient(initial: Row[] = []) {
  const rows = new Map(initial.map((r) => [r.code, { ...r }]));
  const client = {
    planDefinition: {
      findUnique: async ({ where }: { where: { code: string } }) =>
        rows.has(where.code) ? { id: where.code } : null,
      create: async ({ data }: { data: Row }) => void rows.set(data.code, { ...data }),
      updateMany: async () => undefined,
      update: async ({ where, data }: { where: { code: string }; data: Row }) =>
        void rows.set(where.code, { ...data }),
    },
  };
  return { client: client as never, rows };
}

describe('plan definitions', () => {
  it('has the seven plans, exactly one default per audience, and vendor_free', () => {
    const plans = planDefinitions({});
    expect(plans.map((p) => p.code)).toEqual([
      'user_free',
      'user_premium_monthly',
      'user_premium_annual',
      'vendor_application',
      'vendor_free',
      'vendor_pro_monthly',
      'vendor_pro_annual',
    ]);
    expect(planDefinitionProblems(plans)).toEqual([]);
    expect(
      plans
        .filter((p) => p.isDefault)
        .map((p) => p.audience)
        .sort(),
    ).toEqual([PlanAudience.END_USER, PlanAudience.VENDOR]);
    expect(plans.find((p) => p.code === 'user_free')).toMatchObject({
      roomQuota: 3,
      designQuota: 3,
      placementQuota: 100,
      captureEnabled: true,
      aiEnabled: true,
      // AI-12 F5 (owner 2026-11-02): per UTC month, per-plan daily attempts and US-cent cost cap.
      aiAllowance: 10,
      aiDailyAttempts: 10,
      aiMonthlyCostCapCents: 50,
    });
    expect(plans.find((p) => p.code === 'user_premium_monthly')).toMatchObject({ aiEnabled: true, aiAllowance: 300, aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 });
    expect(plans.find((p) => p.code === 'user_premium_annual')).toMatchObject({ aiEnabled: true, aiAllowance: 300, aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 });
    expect(plans.find((p) => p.code === 'vendor_free')).toMatchObject({
      listingQuota: 10,
      modelQuota: 1,
    });
  });

  it('P7 (D3): a vendor sign-up gets the hidden zero-listing application plan; vendor_free is hidden and not default', () => {
    const plans = planDefinitions({ PLAN_FREE_VENDOR_LISTINGS: '50' });
    const vendorDefaults = plans.filter((p) => p.audience === PlanAudience.VENDOR && p.isDefault);
    expect(vendorDefaults.map((p) => p.code)).toEqual(['vendor_application']);
    // Explicit zeros: null would mean unlimited. The listing override applies to vendor_free only.
    expect(vendorDefaults[0]).toMatchObject({
      listingQuota: 0,
      modelQuota: 0,
      visualSearchQuota: 0,
      aiEnabled: false,
      aiAllowance: 0,
      price: 0,
      isPublic: false,
    });
    expect(plans.find((p) => p.code === 'vendor_free')).toMatchObject({ isDefault: false, isPublic: false, listingQuota: 50 });
    // Every END_USER plan and the paid vendor plans stay public (the column default).
    for (const p of plans.filter((x) => !['vendor_application', 'vendor_free'].includes(x.code)))
      expect(p.isPublic ?? true).toBe(true);
  });

  it('P7: the migration inserts the application plan with the same values as the code list', () => {
    const sql = readFileSync(
      join(__dirname, '../../prisma/migrations/20261201180000_vendor_application_plan/migration.sql'),
      'utf8',
    );
    const insert = /SELECT gen_random_uuid\(\)::text, (.+?)\n\s+WHERE EXISTS/s.exec(sql)![1]!;
    const values = insert.split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
    const p = planDefinitions({}).find((x) => x.code === 'vendor_application')!;
    expect(values).toEqual([
      p.audience, p.code, p.name, p.period, String(p.price), 'TRY',
      String(p.listingQuota), String(p.modelQuota), String(p.aiEnabled), String(p.aiAllowance), String(p.visualSearchQuota),
      String(p.isDefault), String(p.isPublic), String(p.sortOrder),
    ]);
  });

  it('P7: a list whose VENDOR default is vendor_free (the old catalogue) is refused', () => {
    const plans = planDefinitions({}).map((p) =>
      p.code === 'vendor_free' ? { ...p, isDefault: true } : p.code === 'vendor_application' ? { ...p, isDefault: false } : p,
    );
    expect(planDefinitionProblems(plans)).toEqual(
      expect.arrayContaining(['the VENDOR default must be vendor_application, found vendor_free']),
    );
  });

  it('reads the PLAN_FREE_* overrides and ignores blank or non-numeric values', () => {
    const plans = planDefinitions({
      PLAN_FREE_USER_ROOMS: '3',
      PLAN_FREE_VENDOR_LISTINGS: '',
      PLAN_FREE_USER_DESIGNS: 'x',
    });
    expect(plans.find((p) => p.code === 'user_free')).toMatchObject({
      roomQuota: 3,
      designQuota: 3,
    });
    expect(plans.find((p) => p.code === 'vendor_free')).toMatchObject({ listingQuota: 10 });
  });

  it('reports a broken plan list', () => {
    const plans = planDefinitions({});
    expect(planDefinitionProblems(plans.filter((p) => p.code !== 'vendor_free'))).toEqual([
      expect.stringContaining('vendor_free is missing'),
    ]);
    expect(planDefinitionProblems(plans.filter((p) => p.code !== 'vendor_application'))).toEqual([
      'VENDOR needs exactly one default plan, found 0',
    ]);
    expect(planDefinitionProblems([...plans, plans[0]!])).toEqual(
      expect.arrayContaining(['duplicate code user_free']),
    );
  });

  it('create-only inserts the missing codes and keeps existing rows; a second run changes nothing', async () => {
    const { client, rows } = fakePlanClient([{ code: 'user_free', roomQuota: 99 }]);
    const first = await seedPlans(client, 'create-only', {});
    expect(first.kept).toEqual(['user_free']);
    expect(first.created).toHaveLength(6);
    expect(rows.get('user_free')).toMatchObject({ roomQuota: 99 });
    const second = await seedPlans(client, 'create-only', {});
    expect(second).toEqual({
      created: [],
      updated: [],
      kept: planDefinitions({}).map((p) => p.code),
    });
    expect(rows.size).toBe(7);
  });

  it('AI-25: fresh bootstrap creates the approved chat grants and keeps them on a create-only rerun', async () => {
    const { client, rows } = fakePlanClient();
    await seedPlans(client, 'create-only', {});
    expect(rows.get('user_free')).toMatchObject({ chatEnabled: true, chatTiers: ['fast', 'balanced'], chatMonthlyCredits: 300, chatDailyMessages: 30 });
    for (const code of ['user_premium_monthly', 'user_premium_annual']) {
      expect(rows.get(code)).toMatchObject({ chatEnabled: true, chatTiers: ['fast', 'balanced', 'strong'], chatMonthlyCredits: 3000, chatDailyMessages: 200 });
    }
    // No vendor chat fields are overwritten by either seed mode; fresh inserts use database defaults.
    for (const row of rows.values()) if (row.audience === PlanAudience.VENDOR) {
      expect(row.chatEnabled).toBeUndefined();
      expect(row.chatTiers).toBeUndefined();
      expect(row.chatMonthlyCredits).toBeUndefined();
      expect(row.chatDailyMessages).toBeUndefined();
    }
    const free = rows.get('user_free')!;
    free.chatMonthlyCredits = 123;
    free.chatTiers = ['fast'];
    await seedPlans(client, 'create-only', {});
    expect(rows.get('user_free')).toMatchObject({ chatMonthlyCredits: 123, chatTiers: ['fast'] });
  });

  it('sync overwrites an existing row', async () => {
    const { client, rows } = fakePlanClient([{ code: 'user_free', roomQuota: 99 }]);
    await seedPlans(client, 'sync', {});
    expect(rows.get('user_free')).toMatchObject({ roomQuota: 3 });
  });
});

describe('admin guard', () => {
  it('requires both variables (only read with --create-admin)', () => {
    expect(() => adminFromEnv({})).toThrow(/both/);
    expect(() => adminFromEnv({ ADMIN_EMAIL: 'a@b.co', ADMIN_PASSWORD: '  ' })).toThrow(/both/);
    expect(() => adminFromEnv({ ADMIN_EMAIL: 'a@b.co' })).toThrow(/both/);
    expect(() => adminFromEnv({ ADMIN_PASSWORD: 'x' })).toThrow(/both/);
    expect(adminFromEnv({ ADMIN_EMAIL: ' Boss@Renoda.App ', ADMIN_PASSWORD: 'secret' })).toEqual({
      email: 'boss@renoda.app',
      password: 'secret',
    });
  });

  it('refuses the default, short and placeholder passwords whatever NODE_ENV is', () => {
    const ok = { email: 'a@b.co', password: 'a-long-enough-password' };
    // The real former defaults are only kept as digests; a stand-in digest proves the same check (it runs before the
    // length rule, so a long value is refused too).
    const standIn = 'a-former-dev-default-stand-in';
    const digests = new Set([createHash('sha256').update(standIn).digest('hex')]);
    expect(() => assertAdminAcceptable({ ...ok, password: standIn }, digests)).toThrow(
      /default admin password/,
    );
    expect(isKnownDevPassword(standIn, digests)).toBe(true);
    expect(isKnownDevPassword(ok.password)).toBe(false);
    expect(KNOWN_DEV_PASSWORD_SHA256.size).toBe(2);
    for (const digest of KNOWN_DEV_PASSWORD_SHA256) expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(() => assertAdminAcceptable({ ...ok, password: 'short-one' })).toThrow(/at least 12/);
    expect(() => assertAdminAcceptable({ ...ok, email: 'nope' })).toThrow(/e-mail/);
    expect(() => assertAdminAcceptable({ ...ok, password: '<random, 16+ characters>' })).toThrow(
      /placeholder/,
    );
    expect(() => assertAdminAcceptable(ok)).not.toThrow();
  });

  it('refuses to promote an existing non-admin account and never touches an existing admin', async () => {
    const calls: string[] = [];
    const fake = (role: string | null) =>
      ({
        user: {
          findUnique: async () => (role ? { id: 'u1', role } : null),
          create: async () => (calls.push('create'), { id: 'u1' }),
        },
        adminMember: { upsert: async () => void calls.push('member') },
      }) as never;
    await expect(ensureAdmin(fake('END_USER'), { email: 'a@b.co', password: 'x' })).rejects.toThrow(
      /non-admin/,
    );
    expect(calls).toEqual([]);
    expect(await ensureAdmin(fake('ADMIN'), { email: 'a@b.co', password: 'x' })).toBe('existing');
    expect(calls).toEqual(['member']);
  });
});

describe('default plans in the database', () => {
  const clientWith = (defaults: Record<string, string[]>) =>
    ({
      planDefinition: {
        findMany: async ({ where }: { where: { audience: string } }) =>
          (defaults[where.audience] ?? []).map((code) => ({ code })),
      },
    }) as never;

  it('passes with exactly one default per audience', async () => {
    await expect(
      assertOneDefaultPerAudience(clientWith({ END_USER: ['user_free'], VENDOR: ['vendor_free'] })),
    ).resolves.toBeUndefined();
  });

  it('fails on zero or two defaults and names them', async () => {
    await expect(
      assertOneDefaultPerAudience(clientWith({ END_USER: [], VENDOR: ['vendor_free'] })),
    ).rejects.toThrow(/END_USER: 0 default/);
    await expect(
      assertOneDefaultPerAudience(
        clientWith({ END_USER: ['user_free', 'custom'], VENDOR: ['vendor_free'] }),
      ),
    ).rejects.toThrow(/END_USER: 2 default plans \[user_free, custom\]/);
  });

  it('sync demotes other defaults of the audience', async () => {
    const demoted: unknown[] = [];
    const client = {
      planDefinition: {
        findUnique: async () => ({ id: 'x' }),
        update: async () => undefined,
        updateMany: async (args: unknown) => void demoted.push(args),
      },
    } as never;
    await seedPlans(client, 'sync', {});
    expect(demoted).toHaveLength(2);
    expect(demoted[0]).toMatchObject({
      where: { audience: 'END_USER', isDefault: true, code: { not: 'user_free' } },
      data: { isDefault: false },
    });
  });
});

describe('bootstrap preflight and CLI', () => {
  it('ignores ADMIN_* unless --create-admin, and then requires an acceptable pair', () => {
    const placeholder = {
      ADMIN_EMAIL: 'info@renoda.app',
      ADMIN_PASSWORD: '<random, 16+ characters>',
    };
    expect(preflightInputs(placeholder, {}).admin).toBeNull();
    expect(preflightInputs({ ADMIN_EMAIL: 'info@renoda.app' }, {}).admin).toBeNull();
    expect(() => preflightInputs(placeholder, { createAdmin: true })).toThrow(/placeholder/);
    expect(() => preflightInputs({}, { createAdmin: true })).toThrow(/both/);
    expect(() =>
      preflightInputs(
        { ADMIN_EMAIL: 'a@b.co', ADMIN_PASSWORD: 'short-pw' },
        { createAdmin: true },
      ),
    ).toThrow(/at least 12/);
  });

  it('finds the repository room templates and refuses a missing directory unless --no-rooms', () => {
    // Either separator: the path is native (backslashes on Windows).
    expect(findRoomTemplatesDir()).toMatch(/apps[\\/]api[\\/]assets[\\/]rooms$/);
    expect(preflightInputs({}, {}).roomsDir).toMatch(/apps[\\/]api[\\/]assets[\\/]rooms$/);
    expect(findRoomTemplatesDir('/')).toBeNull();
    expect(() => preflightInputs({}, { roomsDir: '' })).toThrow(/Room templates not found/);
    expect(preflightInputs({}, { rooms: false }).roomsDir).toBeNull();
  });

  it('refuses the wrong database and a non-admin target before any write', async () => {
    const client = (db: string, role: string | null) =>
      ({
        $queryRaw: async () => [{ db }],
        user: { findUnique: async () => (role ? { role } : null) },
      }) as never;
    await expect(
      preflight(client('keyif_dev', null), {}, { expectDatabase: 'keyif' }),
    ).rejects.toThrow(/expected "keyif"/);
    await expect(
      preflight(client('keyif', null), {}, { expectDatabase: 'keyif' }),
    ).resolves.toMatchObject({ database: 'keyif' });
    const env = { ADMIN_EMAIL: 'a@b.co', ADMIN_PASSWORD: 'a-long-enough-password' };
    await expect(
      preflight(client('keyif', 'END_USER'), env, { createAdmin: true }),
    ).rejects.toThrow(/non-admin/);
    await expect(
      preflight(client('keyif', 'ADMIN'), env, { createAdmin: true }),
    ).resolves.toMatchObject({ database: 'keyif' });
  });

  it('prints own refusals but only name and code of anything else', () => {
    expect(describeError(new Refusal('nope'))).toBe('nope');
    const prismaLike = Object.assign(
      new Error('Invalid `prisma.user.create()` data: passwordHash $argon2id$secret'),
      { code: 'P2002' },
    );
    expect(describeError(prismaLike)).toMatch(/^Error P2002/);
    expect(describeError(prismaLike)).not.toMatch(/argon2id/);
  });

  it('parses its flags and rejects anything else', () => {
    expect(parseArgs([])).toEqual({});
    expect(parseArgs(['--sync-plans', '--no-rooms', '--create-admin'])).toEqual({
      syncPlans: true,
      rooms: false,
      createAdmin: true,
    });
    expect(parseArgs(['--expect-database', 'keyif'])).toEqual({ expectDatabase: 'keyif' });
    expect(parseArgs(['--expect-database=keyif'])).toEqual({ expectDatabase: 'keyif' });
    expect(() => parseArgs(['--expect-database'])).toThrow(/needs a database name/);
    expect(() => parseArgs(['--expect-database', '--create-admin'])).toThrow(
      /needs a database name/,
    );
    expect(() => parseArgs(['--all'])).toThrow(/Unknown argument/);
  });
});
