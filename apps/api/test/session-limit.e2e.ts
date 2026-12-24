import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeviceService } from '../src/auth/device/device.service';
import { AuthEventsService } from '../src/auth/events/auth-events.service';
import { bearer, createTestApp, registerUser, type TestApp, unique } from './helpers/app';

// GENEL-12 (z8tj1j5qz6): the default limit (10) is what is tested, so AUTH_MAX_SESSIONS is not set here.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.AUTH_EVENTS = 'on';
  process.env.AUTH_NEW_DEVICE_MAIL = 'off';
  process.env.LOGIN_BACKOFF = 'off';
  delete process.env.AUTH_MAX_SESSIONS;
});

interface Pair {
  accessToken: string;
  refreshToken: string;
}
interface Listed {
  id: string;
  current: boolean;
  signedInAt: string;
}
const APP = 'app';
const WEB = 'consumer';
const MINUTE = 60_000;
const sid = (pair: Pair) => (JSON.parse(Buffer.from(pair.accessToken.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;

describe('GENEL-12 at most ten open sessions per account', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const signIn = async (email: string, surface = WEB) =>
    (await t.http().post('/api/v1/auth/login').set('x-renoda-surface', surface).send({ email, password: 'password123' }).expect(200)).body as Pair;
  const refresh = (pair: Pair, surface = WEB) => t.http().post('/api/v1/auth/refresh').set('x-renoda-surface', surface).send({ refreshToken: pair.refreshToken });
  const listed = async (pair: Pair) => (await t.http().get('/api/v1/auth/sessions').set(bearer(pair.accessToken)).expect(200)).body.sessions as Listed[];
  const live = (userId: string) => t.prisma.refreshToken.findMany({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } } });
  const eventsOf = (userId: string, type: 'SESSION_CLOSED' | 'TOKEN_REUSE') => t.prisma.authEvent.findMany({ where: { userId, type } });
  /** Tests that sign in several times a second say who came when; not used since then. */
  const signedInAt = (pair: Pair, at: number) =>
    t.prisma.refreshToken.updateMany({ where: { sessionId: sid(pair) }, data: { signedInAt: new Date(at), createdAt: new Date(at) } });

  /** An account with `count` web sessions, the first one (the registration) the oldest, all signed in one minute apart in the past. */
  async function account(count: number) {
    const first = await registerUser(t);
    const userId = (await t.prisma.user.findUniqueOrThrow({ where: { email: first.email } })).id;
    const sessions: Pair[] = [first];
    while (sessions.length < count) sessions.push(await signIn(first.email));
    const start = Date.now() - 60 * MINUTE;
    for (const [i, s] of sessions.entries()) await signedInAt(s, start + i * MINUTE);
    return { email: first.email, userId, sessions };
  }

  it('keeps ten; the eleventh sign-in closes only the longest unused and records it', async () => {
    const { email, userId, sessions } = await account(10);
    expect(await live(userId)).toHaveLength(10);
    expect(await eventsOf(userId, 'SESSION_CLOSED')).toHaveLength(0);

    const newest = await signIn(email);
    expect((await listed(newest)).map((s) => s.id)).toEqual([sid(newest), ...sessions.slice(1).map(sid).reverse()]);
    await vi.waitFor(async () => {
      expect(await eventsOf(userId, 'SESSION_CLOSED')).toEqual([expect.objectContaining({ reason: 'session_limit', sessionId: sid(sessions[0]!), actorId: null })]);
    });
  });

  it('answers the closed session like any ended one, without the theft alarm', async () => {
    const { email, userId, sessions } = await account(10);
    const newest = await signIn(email);
    expect((await t.http().get('/api/v1/users/me').set(bearer(sessions[0]!.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');
    for (let i = 0; i < 2; i++) expect((await refresh(sessions[0]!).expect(401)).body.code).toBe('REFRESH_INVALID');
    expect(await live(userId)).toHaveLength(10);
    await refresh(newest).expect(200);
    await refresh(sessions[1]!).expect(200);
    expect(await eventsOf(userId, 'TOKEN_REUSE')).toHaveLength(0);
  });

  it('a refresh is not a sign-in: it closes nothing, but it is a use, so the computer in daily use stays open', async () => {
    const { email, userId, sessions } = await account(10);
    let oldest = sessions[0]!;
    for (let i = 0; i < 3; i++) oldest = (await refresh(oldest).expect(200)).body as Pair;
    expect(sid(oldest)).toBe(sid(sessions[0]!));
    expect(await live(userId)).toHaveLength(10);
    expect(await eventsOf(userId, 'SESSION_CLOSED')).toHaveLength(0);

    // Still the oldest sign-in by far, used a moment ago.
    await t.prisma.refreshToken.updateMany({ where: { sessionId: sid(oldest) }, data: { signedInAt: new Date(Date.now() - 600 * MINUTE) } });
    await signIn(email);
    expect((await live(userId)).map((r) => r.sessionId)).not.toContain(sid(sessions[1]!));
    await refresh(oldest).expect(200);
    expect(await live(userId)).toHaveLength(10);
  });

  it('counts the phone app and the web separately', async () => {
    const { email, userId, sessions } = await account(10);
    const phones: Pair[] = [];
    for (let i = 0; i < 10; i++) phones.push(await signIn(email, APP));
    expect(await live(userId)).toHaveLength(20);
    for (const [i, p] of phones.entries()) await signedInAt(p, Date.now() - (30 - i) * MINUTE);

    await signIn(email, APP);
    expect(await live(userId)).toHaveLength(20);
    expect((await refresh(phones[0]!, APP).expect(401)).body.code).toBe('REFRESH_INVALID');
    await refresh(sessions[0]!).expect(200); // the oldest of all, but a web session
  });

  it('fifteen sign-ins at the same moment leave ten sessions, and each closed one is recorded once', async () => {
    const { email, userId } = await account(1);
    await Promise.all(Array.from({ length: 15 }, () => signIn(email)));
    expect(await live(userId)).toHaveLength(10);
    await vi.waitFor(async () => {
      const closed = await eventsOf(userId, 'SESSION_CLOSED');
      expect(closed).toHaveLength(6);
      expect(new Set(closed.map((e) => e.sessionId)).size).toBe(6);
    });
  });

  it('an account that already has more is brought down to ten by its next sign-in', async () => {
    const { email, userId } = await account(1);
    await t.prisma.refreshToken.createMany({
      data: Array.from({ length: 14 }, (_, i) => ({
        userId,
        tokenHash: unique(`old-${i}`),
        expiresAt: new Date(Date.now() + 60 * MINUTE),
        createdAt: new Date(Date.now() - (200 + i) * MINUTE),
        // Rows from before M3 have no session id and no sign-in time.
        ...(i % 2 ? { sessionId: unique('sid'), signedInAt: new Date(Date.now() - (200 + i) * MINUTE) } : {}),
      })),
    });
    await signIn(email);
    expect(await live(userId)).toHaveLength(10);
  });

  it('expired, closed and signed-out sessions do not count', async () => {
    const { email, userId, sessions } = await account(10);
    await t.prisma.refreshToken.updateMany({ where: { sessionId: sid(sessions[3]!) }, data: { expiresAt: new Date(Date.now() - MINUTE) } });
    await t.http().post(`/api/v1/auth/sessions/${sid(sessions[4]!)}/close`).set(bearer(sessions[9]!.accessToken)).expect(200);
    await t.http().post('/api/v1/auth/logout').send({ refreshToken: sessions[5]!.refreshToken }).expect(204);
    for (let i = 0; i < 3; i++) await signIn(email);
    expect(await live(userId)).toHaveLength(10);
    await refresh(sessions[0]!).expect(200);
  });

  it('lists a session once, newest sign-in first, without expired and closed ones, and marks this one', async () => {
    const { sessions } = await account(5);
    const me = sessions[2]!;
    await t.prisma.refreshToken.updateMany({ where: { sessionId: sid(sessions[1]!) }, data: { expiresAt: new Date(Date.now() - MINUTE) } });
    await t.http().post(`/api/v1/auth/sessions/${sid(sessions[3]!)}/close`).set(bearer(me.accessToken)).expect(200);
    // Two tabs that refresh together leave two live rows of one session.
    const row = await t.prisma.refreshToken.findFirstOrThrow({ where: { sessionId: sid(sessions[0]!) } });
    await t.prisma.refreshToken.create({ data: { userId: row.userId, sessionId: row.sessionId, signedInAt: row.signedInAt, expiresAt: row.expiresAt, tokenHash: unique('twin') } });

    const list = await listed(me);
    expect(list.map((s) => s.id)).toEqual([sid(sessions[4]!), sid(me), sid(sessions[0]!)]);
    expect(list.filter((s) => s.current).map((s) => s.id)).toEqual([sid(me)]);
  });

  it('a session closed while it is being refreshed stays closed', async () => {
    const { userId, sessions } = await account(2);
    const [victim, other] = sessions as [Pair, Pair];
    // Between reading the token and rotating it.
    vi.spyOn(t.app.get(DeviceService), 'checkRefresh').mockImplementationOnce(async () => {
      await t.app.get(AuthEventsService).close(userId, { sessionId: sid(victim) });
    });
    expect((await refresh(victim).expect(401)).body.code).toBe('REFRESH_INVALID');
    expect((await live(userId)).map((r) => r.sessionId)).toEqual([sid(other)]);
    expect((await refresh(victim).expect(401)).body.code).toBe('REFRESH_INVALID');
    await refresh(other).expect(200);
  });

  it('an older token of a closed session, kept because an answer got lost, is no theft either', async () => {
    const { userId, sessions } = await account(2);
    const [victim, other] = sessions as [Pair, Pair];
    await refresh(victim).expect(200); // the device never got this answer
    await t.http().post(`/api/v1/auth/sessions/${sid(victim)}/close`).set(bearer(other.accessToken)).expect(200);
    expect((await refresh(victim).expect(401)).body.code).toBe('REFRESH_INVALID');
    expect(await eventsOf(userId, 'TOKEN_REUSE')).toHaveLength(0);
    await refresh(other).expect(200);
  });

  it('a rotated token of an open session still sets off the theft alarm', async () => {
    const { userId, sessions } = await account(2);
    await refresh(sessions[0]!).expect(200);
    await refresh(sessions[0]!).expect(401);
    expect(await live(userId)).toHaveLength(0);
    await vi.waitFor(async () => expect(await eventsOf(userId, 'TOKEN_REUSE')).toHaveLength(1));
  });

  it('a password change leaves only the session that made it', async () => {
    const { email, userId, sessions } = await account(10);
    const newest = await signIn(email);
    const changed = (
      await t.http().post('/api/v1/auth/change-password').set(bearer(newest.accessToken)).send({ currentPassword: 'password123', newPassword: 'password456' }).expect(200)
    ).body as Pair;
    expect(await live(userId)).toHaveLength(1);
    expect((await refresh(sessions[5]!).expect(401)).body.code).toBe('REFRESH_INVALID');
    await refresh(changed).expect(200);
  });
});
