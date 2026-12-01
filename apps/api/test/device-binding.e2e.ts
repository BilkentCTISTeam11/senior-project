import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bindMessage, refreshMessage } from '../src/auth/device/device-signature';
import { DEVICE_BIND_WINDOW_SECONDS, DEVICE_RETENTION_DAYS, DeviceService } from '../src/auth/device/device.service';
import { AuthEventsSweep } from '../src/auth/events/auth-events.sweep';
import { AppConfigService } from '../src/config/app-config.service';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// M5 (docs/architecture/mobile-admin-vendor-access.md O3). Set before AppModule is imported. DEVICE_BINDING itself is switched per
// test through the config getter (it is read on every request), so one app covers off, log and enforce.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.AUTH_EVENTS = 'on';
});

type Mode = 'off' | 'log' | 'enforce';
const PASSWORD = 'password123';
const APP = { 'x-renoda-surface': 'app' };

interface PhoneKey {
  privateKey: KeyObject;
  spki: string;
}
const newKey = (): PhoneKey => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { privateKey, spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
};
const signWith = (key: PhoneKey, message: string) =>
  sign('sha256', Buffer.from(message, 'utf8'), { key: key.privateKey, dsaEncoding: 'der' }).toString('base64');
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { sub: string; sid?: string };

/** Records are written next to the request, not inside it; wait for them. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 3000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v) || Date.now() > until) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('M5 device-bound sessions', () => {
  let t: TestApp;
  let devices: DeviceService;
  let mode: Mode = 'off';

  beforeAll(async () => {
    vi.spyOn(AppConfigService.prototype, 'deviceBinding', 'get').mockImplementation(() => mode);
    t = await createTestApp();
    devices = t.app.get(DeviceService);
  });

  afterEach(() => {
    devices.now = Date.now;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await t.close();
  });

  /** Signs in on the phone surface, as the app does. */
  const phoneLogin = async () => {
    const account = await registerUser(t);
    const res = await t.http().post('/api/v1/auth/login').set(APP).send({ email: account.email, password: PASSWORD }).expect(200);
    return { userId: claims(res.body.accessToken).sub, accessToken: res.body.accessToken as string, refreshToken: res.body.refreshToken as string };
  };
  const bind = (accessToken: string, key: PhoneKey, overrides: Partial<{ proof: string; publicKey: string }> = {}) =>
    t.http().post('/api/v1/auth/device').set(APP).set(bearer(accessToken)).send({
      publicKey: key.spki,
      proof: signWith(key, bindMessage(claims(accessToken).sid!, key.spki)),
      platform: 'ios',
      hardwareBacked: true,
      ...overrides,
    });
  const refresh = (refreshToken: string, deviceSignature?: string, headers: Record<string, string> = APP) =>
    t.http().post('/api/v1/auth/refresh').set(headers).send({ refreshToken, ...(deviceSignature !== undefined ? { deviceSignature } : {}) });
  const signed = (key: PhoneKey, refreshToken: string) => signWith(key, refreshMessage(refreshToken));
  const checkFailures = (userId: string) =>
    t.prisma.authEvent.findMany({ where: { userId, type: 'DEVICE_CHECK_FAILED' }, orderBy: { createdAt: 'asc' } });
  const boundPhone = async () => {
    const session = await phoneLogin();
    const key = newKey();
    await bind(session.accessToken, key).expect(200);
    return { ...session, key };
  };

  it('off (default): /auth/device answers 404 and refresh is unchanged, whatever is sent', async () => {
    mode = 'off';
    const s = await phoneLogin();
    const key = newKey();
    const res = await bind(s.accessToken, key).expect(404);
    expect(res.body.code).toBe('DEVICE_BINDING_OFF');
    expect(await t.prisma.device.count({ where: { userId: s.userId } })).toBe(0);
    const a = await refresh(s.refreshToken).expect(200);
    const b = await refresh(a.body.refreshToken, 'AAAA').expect(200);
    await refresh(b.body.refreshToken, signed(newKey(), b.body.refreshToken)).expect(200);
    expect(await checkFailures(s.userId)).toHaveLength(0);
  });

  describe('binding', () => {
    it('binds right after sign-in, records it, and is idempotent for the same key', async () => {
      mode = 'log';
      const s = await phoneLogin();
      const key = newKey();
      const first = await bind(s.accessToken, key).expect(200);
      expect(first.body.deviceId).toEqual(expect.any(String));
      const row = await t.prisma.device.findUniqueOrThrow({ where: { sessionId: claims(s.accessToken).sid! } });
      expect(row).toMatchObject({ userId: s.userId, publicKey: key.spki, platform: 'ios', hardwareBacked: true });
      const again = await bind(s.accessToken, key).expect(200);
      expect(again.body.deviceId).toBe(first.body.deviceId);
      const events = await eventually(
        () => t.prisma.authEvent.findMany({ where: { userId: s.userId, type: 'DEVICE_BOUND' } }),
        (v) => v.length > 0,
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ method: 'ios', reason: 'hardware', sessionId: claims(s.accessToken).sid, surface: 'app' });
    });

    it('refuses a second key, a wrong proof, a bad key and a late bind', async () => {
      mode = 'enforce';
      const s = await phoneLogin();
      const key = newKey();
      expect((await bind(s.accessToken, key, { proof: signWith(newKey(), bindMessage(claims(s.accessToken).sid!, key.spki)) }).expect(400)).body.code)
        .toBe('DEVICE_PROOF_INVALID');
      // Only P-256: a P-384 key (any other curve or type alike) is refused.
      const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
      expect((await bind(s.accessToken, key, { publicKey: p384 }).expect(400)).body.code).toBe('DEVICE_KEY_INVALID');
      await bind(s.accessToken, key).expect(200);
      expect((await bind(s.accessToken, newKey()).expect(409)).body.code).toBe('DEVICE_ALREADY_BOUND');

      const late = await phoneLogin();
      devices.now = () => Date.now() + (DEVICE_BIND_WINDOW_SECONDS + 60) * 1000;
      expect((await bind(late.accessToken, newKey()).expect(409)).body.code).toBe('DEVICE_BIND_TOO_LATE');
      expect(await t.prisma.device.count({ where: { userId: late.userId } })).toBe(0);
    });

    it('needs a signed-in session', async () => {
      mode = 'log';
      await t.http().post('/api/v1/auth/device').send({ publicKey: newKey().spki, proof: 'AAAA', platform: 'ios', hardwareBacked: true }).expect(401);
    });
  });

  describe('log: checks and records, never refuses', () => {
    it('a bound session refreshes without, with a wrong and with the right signature; the failures are recorded', async () => {
      mode = 'log';
      const s = await boundPhone();
      const none = await refresh(s.refreshToken).expect(200);
      const wrong = await refresh(none.body.refreshToken, signed(newKey(), none.body.refreshToken)).expect(200);
      await refresh(wrong.body.refreshToken, signed(s.key, wrong.body.refreshToken)).expect(200);
      const failures = await eventually(() => checkFailures(s.userId), (v) => v.length >= 2);
      expect(failures.map((e) => e.reason)).toEqual(['missing', 'invalid']);
      expect(failures[0]).toMatchObject({ sessionId: claims(s.accessToken).sid, surface: 'app' });
    });

    it('an old (unbound) session on the phone keeps working and is recorded as unbound', async () => {
      mode = 'log';
      const s = await phoneLogin();
      const next = await refresh(s.refreshToken).expect(200);
      await refresh(next.body.refreshToken, 'AAAA').expect(200);
      const failures = await eventually(() => checkFailures(s.userId), (v) => v.length >= 2);
      expect(failures.map((e) => e.reason)).toEqual(['unbound', 'unbound']);
    });

    it('records nothing for a web session (cookie refresh, no surface header)', async () => {
      mode = 'log';
      const account = await registerUser(t);
      const login = await t.http().post('/api/v1/auth/login').send({ email: account.email, password: PASSWORD }).expect(200);
      const cookie = login.headers['set-cookie'] as unknown as string[];
      await t.http().post('/api/v1/auth/refresh').set('Cookie', cookie).send({}).expect(200);
      await new Promise((r) => setTimeout(r, 200));
      expect(await checkFailures(claims(login.body.accessToken).sub)).toHaveLength(0);
    });
  });

  describe('enforce', () => {
    it('refuses a bound session without a signature, and the refused token stays usable', async () => {
      mode = 'enforce';
      const s = await boundPhone();
      expect((await refresh(s.refreshToken).expect(401)).body.code).toBe('DEVICE_SIGNATURE_REQUIRED');
      // Not consumed and no theft alarm: the phone can still refresh with the same token.
      const ok = await refresh(s.refreshToken, signed(s.key, s.refreshToken)).expect(200);
      expect(claims(ok.body.accessToken).sid).toBe(claims(s.accessToken).sid);
      expect((await eventually(() => checkFailures(s.userId), (v) => v.length > 0))[0]?.reason).toBe('missing');
    });

    it('refuses a wrong signature (another key, or a signature over another token)', async () => {
      mode = 'enforce';
      const s = await boundPhone();
      expect((await refresh(s.refreshToken, signed(newKey(), s.refreshToken)).expect(401)).body.code).toBe('DEVICE_SIGNATURE_INVALID');
      expect((await refresh(s.refreshToken, signWith(s.key, refreshMessage('another.token.value'))).expect(401)).body.code).toBe('DEVICE_SIGNATURE_INVALID');
      // A bind proof is never a refresh signature.
      expect((await refresh(s.refreshToken, signWith(s.key, bindMessage(claims(s.accessToken).sid!, s.key.spki))).expect(401)).body.code)
        .toBe('DEVICE_SIGNATURE_INVALID');
      expect((await refresh(s.refreshToken, 'not base64 !').expect(401)).body.code).toBe('DEVICE_SIGNATURE_INVALID');
    });

    it('accepts the right signature through several rotations, and a replayed token with its signature is refused', async () => {
      mode = 'enforce';
      const s = await boundPhone();
      const first = await refresh(s.refreshToken, signed(s.key, s.refreshToken)).expect(200);
      const second = await refresh(first.body.refreshToken, signed(s.key, first.body.refreshToken)).expect(200);
      expect(claims(second.body.accessToken).sid).toBe(claims(s.accessToken).sid);
      // Replay of an already rotated token with its valid signature: the token is single-use (reuse alarm closes the family).
      expect((await refresh(s.refreshToken, signed(s.key, s.refreshToken)).expect(401)).body.code).toBe('REFRESH_INVALID');
      await refresh(second.body.refreshToken, signed(s.key, second.body.refreshToken)).expect(401);
      const row = await t.prisma.device.findUniqueOrThrow({ where: { sessionId: claims(s.accessToken).sid! } });
      expect(row.lastUsedAt.getTime()).toBeGreaterThanOrEqual(row.createdAt.getTime());
    });

    it('refuses an unbound session on the phone, but not a web cookie session', async () => {
      mode = 'enforce';
      const s = await phoneLogin();
      expect((await refresh(s.refreshToken).expect(401)).body.code).toBe('DEVICE_BINDING_REQUIRED');
      expect((await refresh(s.refreshToken, signed(newKey(), s.refreshToken)).expect(401)).body.code).toBe('DEVICE_BINDING_REQUIRED');

      const account = await registerUser(t);
      const login = await t.http().post('/api/v1/auth/login').send({ email: account.email, password: PASSWORD }).expect(200);
      const cookie = login.headers['set-cookie'] as unknown as string[];
      await t.http().post('/api/v1/auth/refresh').set('Cookie', cookie).send({}).expect(200);
      await refresh(login.body.refreshToken, undefined, {}).expect(401); // rotated by the cookie refresh above
    });

    it('an unbound phone session cannot be redeemed through a web host either', async () => {
      mode = 'enforce';
      const s = await phoneLogin();
      expect((await refresh(s.refreshToken, undefined, {}).expect(401)).body.code).toBe('DEVICE_BINDING_REQUIRED');
    });

    it('a session bound on the phone must sign on every surface', async () => {
      mode = 'enforce';
      const s = await boundPhone();
      expect((await refresh(s.refreshToken, undefined, {}).expect(401)).body.code).toBe('DEVICE_SIGNATURE_REQUIRED');
      await refresh(s.refreshToken, signed(s.key, s.refreshToken), {}).expect(200);
    });
  });

  it('sign-out removes the key of that session; the sweep removes keys unused for 90 days', async () => {
    mode = 'log';
    const s = await boundPhone();
    const sid = claims(s.accessToken).sid!;
    await t.http().post('/api/v1/auth/logout').send({ refreshToken: s.refreshToken }).expect(204);
    expect(await t.prisma.device.findUnique({ where: { sessionId: sid } })).toBeNull();

    const old = await boundPhone();
    const oldSid = claims(old.accessToken).sid!;
    await t.prisma.device.update({ where: { sessionId: oldSid }, data: { lastUsedAt: new Date(Date.now() - (DEVICE_RETENTION_DAYS + 1) * 86_400_000) } });
    const fresh = await boundPhone();
    await t.app.get(AuthEventsSweep).runOnce();
    expect(await t.prisma.device.findUnique({ where: { sessionId: oldSid } })).toBeNull();
    expect(await t.prisma.device.findUnique({ where: { sessionId: claims(fresh.accessToken).sid! } })).not.toBeNull();
  });

  it('deleting the account deletes its keys', async () => {
    mode = 'log';
    const s = await boundPhone();
    await t.prisma.user.delete({ where: { id: s.userId } });
    expect(await t.prisma.device.count({ where: { userId: s.userId } })).toBe(0);
  });
});
