import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../src/auth/auth.service';
import { AuthEventsService } from '../src/auth/events/auth-events.service';
import { MfaService } from '../src/auth/mfa/mfa.service';
import { base32Decode, hotp, totpStep } from '../src/auth/mfa/totp';
import { hashPassword } from '../src/auth/password';
import { AppConfigService } from '../src/config/app-config.service';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { E2E_ADMIN_EMAIL } from './helpers/e2e-admin';

// GENEL-20 (z8tj1j2xb0). Set before AppModule is imported; what a test varies is switched through the config getters.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.AUTH_EVENTS = 'on';
  process.env.AUTH_NEW_DEVICE_MAIL = 'off';
  process.env.LOGIN_BACKOFF = 'off';
  process.env.STEP_UP = 'off';
  process.env.MFA_ADMIN = 'optional';
  process.env.MFA_VENDOR = 'optional';
  process.env.MFA_ENCRYPTION_KEY = `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
});

interface Pair {
  accessToken: string;
  refreshToken: string;
}
interface Account {
  id: string;
  email: string;
  first: Pair;
}
/** One way of ending sessions, on an account of its own. */
interface Way {
  account: Account;
  /** The session that has to end. */
  victim: Pair;
  /** Ends it; the tokens of the session that stays (or follows), if there is one. */
  act: () => Promise<Pair | void>;
  /** Signs in anew afterwards, when the account may. */
  again?: () => Promise<Pair>;
  /** The victim's token raises the theft alarm when it comes back (it was signed out, or the alarm itself closed it). */
  alarm?: boolean;
}

const PASSWORD = 'password123';
const NEW_PASSWORD = 'new-password-456';
const CONSOLE = { 'x-renoda-surface': 'admin' };
const sid = (pair: Pair) => (JSON.parse(Buffer.from(pair.accessToken.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;
const codeOf = (secret: string, offset = 0) => hotp(base32Decode(secret), totpStep(Date.now()) + offset);

describe('GENEL-20: every way of ending sessions really ends them', () => {
  let t: TestApp;
  let superAdmin: string;
  let maxSessions = 10;
  let eventsOn = true;
  let adminMfa: 'optional' | 'required' = 'optional';
  const emails: string[] = [];
  const importIds: string[] = [];
  const batchId = randomUUID();

  const post = (path: string, token?: string, body: object = {}, headers: Record<string, string> = {}) =>
    t.http().post(`/api/v1/${path}`).set({ ...headers, ...(token ? bearer(token) : {}) }).send(body);
  const login = (email: string, password = PASSWORD, headers: Record<string, string> = {}) => post('auth/login', undefined, { email, password }, headers);
  const signIn = async (email: string, password = PASSWORD) => (await login(email, password).expect(200)).body as Pair;
  const refresh = (pair: Pair) => post('auth/refresh', undefined, { refreshToken: pair.refreshToken });
  const live = async (userId: string) => (await t.prisma.refreshToken.findMany({ where: { userId, revokedAt: null } })).map((r) => r.sessionId);
  /** Counted once every sign-in record that was started is written: they are written beside the answer, but started before it. */
  const alarms = async (userId: string) => {
    await Promise.all(vi.mocked(t.app.get(AuthEventsService).record).mock.results.map((r) => r.value as Promise<void>));
    return t.prisma.authEvent.count({ where: { userId, type: 'TOKEN_REUSE' } });
  };
  const resetByMail = async (userId: string, password = NEW_PASSWORD) => {
    const raw = await t.prisma.$transaction((tx) => t.app.get(AuthService).issuePasswordResetToken(tx, userId));
    await post('auth/reset-password', undefined, { token: raw, password }).expect(204);
  };
  const setUps = (userId: string) => t.prisma.userMfa.count({ where: { userId } });
  const startSetUp = (pair: Pair, password = PASSWORD) => post('auth/mfa/enroll/start', pair.accessToken, { password });
  const changePassword = (pair: Pair) => post('auth/change-password', pair.accessToken, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

  async function setUp(pair: Pair): Promise<Pair & { secret: string }> {
    const start = await startSetUp(pair).expect(200);
    const secret = start.body.secret as string;
    return { secret, ...((await post('auth/mfa/enroll/confirm', pair.accessToken, { code: codeOf(secret) }).expect(200)).body as Pair) };
  }

  const idOf = async (email: string) => (await t.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id;
  async function customer(): Promise<Account> {
    const u = await registerUser(t);
    emails.push(u.email);
    return { id: await idOf(u.email), email: u.email, first: u };
  }
  /** A session from before M3: neither the token nor its row has a session id. */
  async function legacySession(account: Account): Promise<Pair & { jti: string }> {
    const jti = randomBytes(16).toString('hex');
    const refreshToken = await t.app.get(JwtService).signAsync({ sub: account.id, jti, typ: 'refresh' }, { secret: t.app.get(AppConfigService).jwt.refreshSecret, expiresIn: 3600 });
    await t.prisma.refreshToken.create({ data: { id: jti, userId: account.id, tokenHash: createHash('sha256').update(refreshToken).digest('hex'), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { accessToken: '', refreshToken, jti };
  }
  async function store(): Promise<Account & { vendorId: string }> {
    const v = await registerVendor(t);
    emails.push(v.email);
    const id = await idOf(v.email);
    return { id, email: v.email, first: v, vendorId: (await t.prisma.vendorProfile.findFirstOrThrow({ where: { userId: id } })).id };
  }
  async function person(role: 'ADMIN' | 'VENDOR_USER', rest: object): Promise<Account> {
    const email = `${unique('g20')}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({ data: { email, name: 'G20', role, emailVerified: true, passwordHash: await hashPassword(PASSWORD), ...rest } });
    return { id: user.id, email, first: await signIn(email) };
  }
  const admin = () => person('ADMIN', { adminMember: { create: { role: 'MODERATOR' } } });
  async function member() {
    const owner = await store();
    const m = await person('VENDOR_USER', { vendorMembership: { create: { vendorId: owner.vendorId, role: 'MEMBER' } } });
    const row = await t.prisma.vendorMember.findUniqueOrThrow({ where: { userId: m.id } });
    return { owner, member: m, remove: () => t.http().delete(`/api/v1/vendor/team/members/${row.id}`).set(bearer(owner.first.accessToken)) };
  }

  const MODERATION = { reasonCode: 'OTHER', note: 'GENEL-20 deneme' };
  const ways: Record<string, () => Promise<Way>> = {
    'the session list closes this one': async () => {
      const account = await customer();
      const victim = await signIn(account.email);
      return { account, victim, act: async () => (await post(`auth/sessions/${sid(victim)}/close`, account.first.accessToken).expect(200), account.first) };
    },
    'the session list closes the others': async () => {
      const account = await customer();
      const victim = await signIn(account.email);
      return { account, victim, act: async () => (await post('auth/sessions/others/close', account.first.accessToken).expect(200), account.first) };
    },
    'an admin closes all sessions of an account': async () => {
      const account = await customer();
      return { account, victim: account.first, act: async () => void (await post(`admin/accounts/${account.id}/sessions/close`, superAdmin).expect(200)), again: () => signIn(account.email) };
    },
    'the session limit': async () => {
      const account = await customer();
      return {
        account,
        victim: account.first,
        act: async () => {
          maxSessions = 1;
          return signIn(account.email);
        },
      };
    },
    'a password change in another session': async () => {
      const account = await customer();
      const victim = await signIn(account.email);
      return { account, victim, act: async () => (await changePassword(account.first).expect(200)).body as Pair };
    },
    'a new password from the mail link': async () => {
      const account = await customer();
      return { account, victim: account.first, act: () => resetByMail(account.id), again: () => signIn(account.email, NEW_PASSWORD) };
    },
    'a sign-in code set up in another session': async () => {
      const account = await store();
      const victim = await signIn(account.email);
      return { account, victim, act: () => setUp(account.first) };
    },
    'an admin resets the sign-in code of a vendor': async () => {
      const account = await store();
      const victim = await setUp(account.first);
      return {
        account,
        victim,
        act: async () => void (await post(`admin/vendors/${account.vendorId}/members/${account.id}/mfa/reset`, superAdmin, { reason: 'GENEL-20 deneme' }).expect(200)),
        again: () => signIn(account.email),
      };
    },
    'bind-owner gives the store another owner address': async () => {
      const account = await store();
      const email = `${unique('g20-bound')}@test.local`;
      emails.push(email);
      // Bound once before, never completed: the address may change again.
      await t.prisma.user.update({ where: { id: account.id }, data: { emailVerified: false } });
      await t.prisma.adminAuditLog.create({
        data: { actorId: await idOf(E2E_ADMIN_EMAIL), action: 'vendor.bind_owner', targetType: 'vendor', targetId: account.vendorId, targetLabel: 'G20' },
      });
      const id = randomUUID();
      importIds.push(id);
      await t.prisma.$executeRaw`INSERT INTO catalog_import_vendors (id, batch_id, slug, user_id, vendor_profile_id)
        VALUES (${id}, ${batchId}, ${unique('g20')}, ${account.id}, ${account.vendorId})`;
      return {
        account,
        victim: account.first,
        act: async () => void (await post(`admin/vendors/${account.vendorId}/bind-owner`, superAdmin, { email }).expect(200)),
        again: () => signIn(email),
      };
    },
    'the owner removes a member from the store': async () => {
      const m = await member();
      return { account: m.member, victim: m.member.first, act: async () => void (await m.remove().expect(204)), again: () => signIn(m.member.email) };
    },
    'an admin suspends a customer': async () => {
      const account = await customer();
      return {
        account,
        victim: account.first,
        act: async () => void (await post(`admin/users/${account.id}/suspend`, superAdmin, MODERATION).expect(201)),
        again: async () => {
          await post(`admin/users/${account.id}/unsuspend`, superAdmin, { note: 'GENEL-20 deneme' }).expect(201);
          return signIn(account.email);
        },
      };
    },
    'a super admin disables an admin': async () => {
      const account = await admin();
      return {
        account,
        victim: account.first,
        act: async () => void (await post(`admin/admins/${account.id}/disable`, superAdmin, MODERATION).expect(201)),
        again: async () => {
          await post(`admin/admins/${account.id}/enable`, superAdmin, { note: 'GENEL-20 deneme' }).expect(201);
          return signIn(account.email);
        },
      };
    },
    'a super admin closes the sessions of an admin': async () => {
      const account = await admin();
      return { account, victim: account.first, act: async () => void (await post(`admin/admins/${account.id}/sessions/revoke`, superAdmin).expect(200)), again: () => signIn(account.email) };
    },
    'the person deletes the account': async () => {
      const account = await customer();
      const victim = await signIn(account.email);
      return { account, victim, act: async () => void (await post('users/me/delete', account.first.accessToken, { password: PASSWORD }).expect(202)) };
    },
    'signing out': async () => {
      const account = await customer();
      return { account, victim: account.first, act: async () => void (await post('auth/logout', undefined, { refreshToken: account.first.refreshToken }).expect(204)), alarm: true };
    },
    'the theft alarm': async () => {
      const account = await customer();
      const other = await signIn(account.email);
      await refresh(other).expect(200);
      return { account, victim: account.first, act: async () => void (await refresh(other).expect(401)), alarm: true };
    },
  };
  /** The ways that take something from the account, so a sign-in that was allowed before them may not finish. */
  const TAKES = [
    'a password change in another session',
    'a new password from the mail link',
    'a sign-in code set up in another session',
    'bind-owner gives the store another owner address',
    'the owner removes a member from the store',
    'an admin suspends a customer',
    'a super admin disables an admin',
    'the person deletes the account',
  ];

  /** Runs `during` once, in the middle of a refresh or a sign-in: `gate` is the last step before the tokens are written. */
  function between(during: () => Promise<unknown>, method: 'gate' | 'enrolled' | 'verify' = 'gate') {
    const target = t.app.get(MfaService);
    const real = target[method].bind(target) as (...a: unknown[]) => Promise<unknown>;
    return vi.spyOn(target as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, method).mockImplementationOnce(async (...args) => {
      const out = await real(...args);
      await during();
      return out;
    });
  }

  beforeAll(async () => {
    const mfa = Object.getOwnPropertyDescriptor(AppConfigService.prototype, 'mfa')!.get!;
    vi.spyOn(AppConfigService.prototype, 'mfa', 'get').mockImplementation(function (this: AppConfigService) {
      return { ...(mfa.call(this) as AppConfigService['mfa']), admin: adminMfa };
    });
    const events = Object.getOwnPropertyDescriptor(AppConfigService.prototype, 'authEvents')!.get!;
    vi.spyOn(AppConfigService.prototype, 'authEvents', 'get').mockImplementation(function (this: AppConfigService) {
      return { ...(events.call(this) as AppConfigService['authEvents']), maxSessions, enabled: eventsOn };
    });
    t = await createTestApp();
    vi.spyOn(t.app.get(AuthEventsService), 'record');
    superAdmin = await adminToken(t);
    const sha = 'a'.repeat(64);
    await t.prisma.$executeRaw`INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256,
        manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts)
      VALUES (${batchId}, 'SEED', 'APPLIED', 'e2e-session-closing', 'e2e', ${sha}, ${sha}, ${sha}, ${sha}, ${sha}, ${sha}, '{}'::jsonb)`;
  });
  beforeEach(() => {
    vi.mocked(t.app.get(AuthEventsService).record).mockClear();
    maxSessions = 10;
    eventsOn = true;
    adminMfa = 'optional';
  });
  afterEach(() => {
    for (const m of ['gate', 'enrolled', 'verify'] as const) vi.mocked(t.app.get(MfaService)[m]).mockRestore?.();
  });
  afterAll(async () => {
    await t.prisma.$executeRaw`DELETE FROM catalog_import_vendors WHERE id = ANY(${importIds}::text[])`;
    await t.prisma.$executeRaw`DELETE FROM catalog_import_batches WHERE id = ${batchId}`;
    const ids = (await t.prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } })).map((u) => u.id);
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.adminAuditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { targetId: { in: ids } }] } }),
    ]);
    await t.prisma.user.deleteMany({ where: { id: { in: ids } } });
    vi.restoreAllMocks();
    await t.close();
  });

  describe.each(Object.entries(ways))('%s', (name, make) => {
    it('a refresh in the middle leaves no session; the one that stays goes on', async () => {
      const way = await make();
      let stays: Pair | void = undefined;
      const spy = between(async () => {
        stays = await way.act();
      });
      expect([401, 403]).toContain((await refresh(way.victim)).status);
      expect(spy).toHaveBeenCalled();
      const kept = stays as Pair | undefined;
      expect(await live(way.account.id)).toEqual(kept ? [sid(kept)] : []);
      if (kept) await refresh(kept).expect(200);
    });

    it('the old device comes back: refused, and only real reuse raises the alarm', async () => {
      const way = await make();
      const before = await alarms(way.account.id);
      const kept = (await way.act()) ?? (await way.again?.());
      const raised = await alarms(way.account.id);
      expect(raised).toBe(name === 'the theft alarm' ? before + 1 : 0);
      await refresh(way.victim).expect(401);
      expect(await alarms(way.account.id)).toBe(raised + (way.alarm ? 1 : 0));
      if (kept) await refresh(kept).expect(200);
      else expect(await live(way.account.id)).toEqual([]);
    });
  });

  it.each(TAKES)('a sign-in in the middle opens no session: %s', async (name) => {
    const way = await ways[name]!();
    let stays: Pair | void = undefined;
    const spy = between(async () => {
      stays = await way.act();
    });
    const res = await login(way.account.email);
    expect([401, 403]).toContain(res.status);
    expect(spy).toHaveBeenCalled();
    const kept = stays as Pair | undefined;
    expect(await live(way.account.id)).toEqual(kept ? [sid(kept)] : []);
  });

  it('a session from before the session ids is closed in the middle of its refresh too', async () => {
    const account = await customer();
    const old = await legacySession(account);
    between(() => post(`auth/sessions/${old.jti}/close`, account.first.accessToken).expect(200));
    await refresh(old).expect(401);
    expect(await live(account.id)).toEqual([sid(account.first)]);
  });

  describe('the theft alarm stays', () => {
    it('a used-up token of the session that closed the others still closes everything', async () => {
      const account = await customer();
      const next = (await refresh(account.first).expect(200)).body as Pair;
      await post('auth/sessions/others/close', next.accessToken).expect(200);
      await refresh(account.first).expect(401);
      expect(await live(account.id)).toEqual([]);
      expect(await alarms(account.id)).toBe(1);
    });

    // The thief used a copy of the token first; the holder comes back with the one that is used up.
    it.each([
      ['closes the others', 'a session', async (thief: Pair) => (await post('auth/sessions/others/close', thief.accessToken).expect(200), thief)],
      ['sets a code up', 'a session', (thief: Pair) => setUp(thief)],
      ['closes the others', 'a session from before the session ids', async (thief: Pair) => (await post('auth/sessions/others/close', thief.accessToken).expect(200), thief)],
      ['sets a code up', 'a session from before the session ids', (thief: Pair) => setUp(thief)],
    ])('a thief who %s in %s does not silence it', async (_what, kind, act) => {
      const v = await store();
      const holder = kind === 'a session' ? v.first : await legacySession(v);
      const thief = (await refresh(holder).expect(200)).body as Pair;
      const now = await act(thief);
      await refresh(holder).expect(401);
      expect(await alarms(v.id)).toBe(1);
      expect(await live(v.id)).toEqual([]);
      await refresh(now).expect(401);
    });

    it('a used-up token of a session opened after a closing too', async () => {
      const account = await customer();
      await post(`admin/accounts/${account.id}/sessions/close`, superAdmin).expect(200);
      const now = await signIn(account.email);
      await refresh(now).expect(200);
      await refresh(now).expect(401);
      expect(await live(account.id)).toEqual([]);
      expect(await alarms(account.id)).toBe(1);
    });
  });

  describe('signing out', () => {
    it('ends the session when a refresh has just replaced the token that is sent, and no other one', async () => {
      const account = await customer();
      const other = await signIn(account.email);
      await refresh(account.first).expect(200);
      await post('auth/logout', undefined, { refreshToken: account.first.refreshToken }).expect(204);
      expect(await live(account.id)).toEqual([sid(other)]);
    });

    it('waits for the lock as patiently as a refresh, and so does the theft alarm', async () => {
      const [out, reused] = [await customer(), await customer()];
      await refresh(reused.first).expect(200);
      const holder = new Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      try {
        await holder.query('BEGIN');
        for (const { id } of [out, reused]) await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`auth-sessions:${id}`]);
        const answers = Promise.all([post('auth/logout', undefined, { refreshToken: out.first.refreshToken }), refresh(reused.first)]);
        await new Promise((r) => setTimeout(r, 6500)); // longer than a transaction may last by default (5 s)
        await holder.query('COMMIT');
        expect((await answers).map((r) => r.status)).toEqual([204, 401]);
      } finally {
        await holder.end();
      }
      expect(await live(out.id)).toEqual([]);
      expect(await live(reused.id)).toEqual([]);
      expect(await alarms(reused.id)).toBe(1);
    }, 30_000);

    it('that fails is in the log, without the token or an address; a token that is none is not', async () => {
      const account = await customer();
      const warn = vi.spyOn(Logger.prototype, 'warn');
      const lines = () => warn.mock.calls.map((c) => JSON.stringify(c)).filter((l) => l.includes('sign-out'));
      let broken: { mockRestore(): void } | undefined;
      try {
        await post('auth/logout', undefined, { refreshToken: 'x.y.z' }).expect(204);
        expect(lines()).toEqual([]);
        broken = vi.spyOn(t.prisma, '$transaction').mockRejectedValueOnce(new Error(`no answer for ${account.email} ${account.first.refreshToken}`));
        await post('auth/logout', undefined, { refreshToken: account.first.refreshToken }).expect(204);
        expect(lines()).toHaveLength(1);
        for (const secret of [account.first.refreshToken, account.email, '127.0.0.1']) expect(lines()[0]).not.toContain(secret);
      } finally {
        broken?.mockRestore();
        warn.mockRestore();
      }
    });

    it('with a token from before a password change ends nothing', async () => {
      const account = await customer();
      const changed = (await changePassword(account.first).expect(200)).body as Pair;
      await post('auth/logout', undefined, { refreshToken: account.first.refreshToken }).expect(204);
      await refresh(changed).expect(200);
    });
  });

  describe('the person who changes the password', () => {
    it('keeps this session: a refresh beside it works, its older tokens are refused without an alarm', async () => {
      const account = await customer();
      const current = (await refresh(account.first).expect(200)).body as Pair;
      let changed!: Pair;
      between(async () => {
        changed = (await changePassword(current).expect(200)).body as Pair;
      });
      const beside = (await refresh(current).expect(200)).body as Pair;
      expect(sid(changed)).toBe(sid(current));
      expect(await live(account.id)).toEqual([sid(current), sid(current)]);
      for (const old of [account.first, current]) await refresh(old).expect(401);
      await refresh(changed).expect(200);
      await refresh(beside).expect(200);
      expect(await alarms(account.id)).toBe(0);
    });

    it('may still do it on the page that is open when the theft alarm closed the session, and gets a new one', async () => {
      const account = await customer();
      const current = (await refresh(account.first).expect(200)).body as Pair;
      await refresh(account.first).expect(401);
      const changed = (await changePassword(current).expect(200)).body as Pair;
      expect(sid(changed)).not.toBe(sid(current));
      expect(await live(account.id)).toEqual([sid(changed)]);
      await refresh(changed).expect(200);
    });

    it('two changes at once: one wins, the other is told that the password is not right', async () => {
      const account = await customer();
      const other = await signIn(account.email);
      const answers = await Promise.all([changePassword(account.first), changePassword(other)]);
      const won = answers.filter((a) => a.status === 200);
      expect(won).toHaveLength(1);
      expect([400, 401]).toContain(answers.find((a) => a.status !== 200)!.status);
      expect(await live(account.id)).toEqual([sid(won[0]!.body as Pair)]);
    });

    it('from a session that an admin closes at that moment: no session, and the password is unchanged', async () => {
      const account = await customer();
      between(() => post(`admin/accounts/${account.id}/sessions/close`, superAdmin).expect(200));
      await changePassword(account.first).expect(401);
      expect(await live(account.id)).toEqual([]);
      await signIn(account.email);
    });
  });

  describe('a sign-in that waits for its code', () => {
    const verify = (ticket: string, code: string) => post('auth/mfa/verify', undefined, { ticket, code });
    const ticketOf = async (email: string, password = PASSWORD, headers = {}) => (await login(email, password, headers).expect(401)).body.details.ticket as string;

    it('works as before when nothing changed', async () => {
      const v = await store();
      const { secret } = await setUp(v.first);
      await verify(await ticketOf(v.email), codeOf(secret, 1)).expect(200);
    });

    it.each([
      ['a password change', (_id: string, pair: Pair) => changePassword(pair).expect(200)],
      ['a new password from the mail link', (id: string) => resetByMail(id)],
    ])('is refused like an expired one after %s; the new password works', async (_name, change) => {
      const v = await store();
      const on = await setUp(v.first);
      const old = await ticketOf(v.email);
      await change(v.id, on);
      expect((await verify(old, codeOf(on.secret, 1)).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
      await verify(await ticketOf(v.email, NEW_PASSWORD), codeOf(on.secret, 1)).expect(200);
    });

    it('is refused after a code reset, also when a new code is set up in time', async () => {
      const v = await store();
      const on = await setUp(v.first);
      const old = await ticketOf(v.email);
      await post(`admin/vendors/${v.vendorId}/members/${v.id}/mfa/reset`, superAdmin, { reason: 'GENEL-20 deneme' }).expect(200);
      expect((await verify(old, codeOf(on.secret, 1)).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
      const again = await setUp(await signIn(v.email));
      expect((await verify(old, codeOf(again.secret, 1)).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
    });

    it('a new password while the ticket is being made, or while the code is checked, counts too', async () => {
      const v = await store();
      const on = await setUp(v.first);
      between(() => resetByMail(v.id), 'enrolled');
      expect((await verify(await ticketOf(v.email), codeOf(on.secret, 1)).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
      const ticket = await ticketOf(v.email, NEW_PASSWORD);
      between(() => resetByMail(v.id, PASSWORD), 'verify');
      expect((await verify(ticket, codeOf(on.secret, 1)).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
      expect(await live(v.id)).toEqual([]);
    });

    it('a ticket for setting a code up is refused after a new password and after a code reset', async () => {
      const a = await admin();
      adminMfa = 'required';
      const start = (ticket: string) => post('auth/mfa/enroll/start', undefined, { ticket }, CONSOLE);
      const old = await ticketOf(a.email, PASSWORD, CONSOLE);
      const secret = (await start(old).expect(200)).body.secret as string;
      await resetByMail(a.id);
      expect((await start(old).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
      expect((await post('auth/mfa/enroll/confirm', undefined, { ticket: old, code: codeOf(secret) }, CONSOLE).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
      expect(await t.prisma.userMfa.count({ where: { userId: a.id, enabledAt: { not: null } } })).toBe(0);

      const next = await ticketOf(a.email, NEW_PASSWORD, CONSOLE);
      await start(next).expect(200);
      adminMfa = 'optional'; // the super admin of the suite has no code
      await post(`admin/admins/${a.id}/mfa/reset`, superAdmin, {}, CONSOLE).expect(200);
      adminMfa = 'required';
      expect((await start(next).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
      await start(await ticketOf(a.email, NEW_PASSWORD, CONSOLE)).expect(200);
    });
  });

  describe('a code set-up that was started with the old password', () => {
    const confirm = (pair: Pair, secret: string) => post('auth/mfa/enroll/confirm', pair.accessToken, { code: codeOf(secret) });
    const codesOn = (userId: string) => t.prisma.userMfa.count({ where: { userId, enabledAt: { not: null } } });

    it('is gone after a password change in the same session: neither the old nor the new token confirms it', async () => {
      const v = await store();
      const secret = (await startSetUp(v.first).expect(200)).body.secret as string;
      const changed = (await changePassword(v.first).expect(200)).body as Pair;
      expect(sid(changed)).toBe(sid(v.first));
      for (const pair of [v.first, changed]) expect((await confirm(pair, secret).expect(409)).body.code).toBe('MFA_ENROLL_NOT_STARTED');
      expect(await setUps(v.id)).toBe(0);
      await refresh(changed).expect(200);
    });

    it('is gone after a new password from the mail link', async () => {
      const v = await store();
      const secret = (await startSetUp(v.first).expect(200)).body.secret as string;
      await resetByMail(v.id);
      expect((await confirm(await signIn(v.email, NEW_PASSWORD), secret).expect(409)).body.code).toBe('MFA_ENROLL_NOT_STARTED');
      expect(await setUps(v.id)).toBe(0);
    });

    it.each([
      ['a password change in the same session', async (v: Account) => void (await changePassword(v.first).expect(200))],
      ['a new password from the mail link', (v: Account) => resetByMail(v.id)],
    ])('is not written back when it starts beside %s', async (_name, change) => {
      const v = await store();
      const target = t.app.get(MfaService);
      const real = target.startEnrollment.bind(target);
      // The old password was found right; now the new one is set, and only then the set-up is written.
      const spy = vi.spyOn(target, 'startEnrollment').mockImplementationOnce(async (...args) => {
        await change(v);
        return real(...args);
      });
      try {
        expect((await startSetUp(v.first).expect(400)).body.code).toBe('PASSWORD_INCORRECT');
        expect(spy).toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
      expect(await setUps(v.id)).toBe(0);
    });

    it('leaves a code that is switched on alone', async () => {
      const v = await store();
      await changePassword(await setUp(v.first)).expect(200);
      expect(await codesOn(v.id)).toBe(1);
      await resetByMail(v.id, PASSWORD);
      expect(await codesOn(v.id)).toBe(1);
    });
  });

  it.each([
    ['a new password', 409, 'MFA_ENROLL_NOT_STARTED', (v: Account) => resetByMail(v.id)],
    ['its session was closed', 401, 'SESSION_CLOSED', async (v: Account) => void (await post(`admin/accounts/${v.id}/sessions/close`, superAdmin).expect(200))],
  ])('a set-up cannot be confirmed after %s, whatever AUTH_EVENTS says', async (_name, status, code, act) => {
    const v = await store();
    const secret = (await startSetUp(v.first).expect(200)).body.secret as string;
    await act(v);
    eventsOn = false; // the access token of the closed session lives out its minutes
    expect((await post('auth/mfa/enroll/confirm', v.first.accessToken, { code: codeOf(secret) }).expect(status)).body.code).toBe(code);
    expect(await t.prisma.userMfa.count({ where: { userId: v.id, enabledAt: { not: null } } })).toBe(0);
    expect(await live(v.id)).toEqual([]);
  });

  /** The real answer of whichever step was refused. */
  async function trySetUp(pair: Pair) {
    const start = await startSetUp(pair);
    return start.status === 200 ? post('auth/mfa/enroll/confirm', pair.accessToken, { code: codeOf(start.body.secret as string) }) : start;
  }

  it('every way at once on one account: no deadlock, no server error, no session left', async () => {
    for (let i = 0; i < 4; i += 1) {
      const c = await customer();
      const second = await signIn(c.email);
      const forCustomer = [
        refresh(c.first), refresh(second), login(c.email), login(c.email), changePassword(second), post('users/me/delete', second.accessToken, { password: PASSWORD }),
        post('auth/sessions/others/close', c.first.accessToken), post(`admin/accounts/${c.id}/sessions/close`, superAdmin),
        post('auth/logout', undefined, { refreshToken: c.first.refreshToken }), post(`admin/users/${c.id}/suspend`, superAdmin, MODERATION),
      ];
      const m = await member();
      const third = await signIn(m.member.email);
      const forMember = [
        refresh(m.member.first), refresh(third), login(m.member.email), login(m.member.email), changePassword(third), trySetUp(m.member.first),
        post(`admin/vendors/${m.owner.vendorId}/members/${m.member.id}/mfa/reset`, superAdmin, { reason: 'GENEL-20 deneme' }), m.remove(),
      ];
      const statuses = (await Promise.all([...forCustomer, ...forMember])).map((r) => r.status);
      expect(statuses.filter((s) => s >= 500)).toEqual([]);
      expect(await live(c.id)).toEqual([]);
    }
  });
});
