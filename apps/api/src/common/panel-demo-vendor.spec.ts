import { createHash } from 'node:crypto';
import { BadRequestException, NotFoundException, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard, PANEL_DEMO_IDS_NEGATIVE_TTL_MS, PANEL_DEMO_IDS_TTL_MS } from '../auth/guards/jwt-auth.guard';
import type { CreditsService } from '../billing/credits.service';
import type { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import type { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { Prisma, Role, VendorMemberRole } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { VendorMeController } from '../vendor/vendor-me.controller';
import { VendorPlanController } from '../vendor/vendor-plan.controller';
import { UpdateStoreProfileDto } from '../vendor/vendor-profile.controller';
import { PANEL_DEMO_VENDOR_SLUGS } from './demo-vendors';
import { STRICT_VALIDATION_OPTIONS } from './validation-options';

/** S4-01 (docs/tasks/S4-01-demo-vendor.md): the panel demo store's sign-in, request, plan and slug rules. */
const PANEL = PANEL_DEMO_VENDOR_SLUGS[0]!;
const OWNER = 'ornek-magaza@renoda.invalid';
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// ───────────────────────── AuthService: sign-in and refresh ─────────────────────────

type AuthHarness = ReturnType<typeof authHarness>;
function authHarness(vendor: { slug: string; user: { email: string } } = { slug: PANEL, user: { email: OWNER } }) {
  const prisma = {
    platformVendor: { count: vi.fn().mockResolvedValue(0) },
    vendorProfile: { findUnique: vi.fn().mockResolvedValue(vendor) },
    refreshToken: {
      create: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({
        email: OWNER, deletedAt: null, role: Role.VENDOR_USER, status: 'ACTIVE', suspendedUntil: null, adminMember: null, vendorMembership: { vendorId: 'vp' }, mfa: null,
      }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        id: 'u1',
        email: OWNER,
        role: Role.VENDOR_USER,
        vendorMembership: { role: VendorMemberRole.OWNER, vendor: { id: 'vp', status: 'APPROVED' } },
      }),
    },
  };
  Object.assign(prisma, { $transaction: vi.fn((run: (tx: typeof prisma) => unknown) => run(prisma)), $executeRaw: vi.fn().mockResolvedValue(1) });
  const service = Object.assign(Object.create(AuthService.prototype) as object, {
    prisma,
    jwt: {
      signAsync: vi.fn().mockResolvedValue('signed'),
      verifyAsync: vi.fn().mockResolvedValue({ sub: 'u1', jti: 'j1', typ: 'refresh', sid: 's1', amr: ['pwd'] }),
    },
    config: {
      jwt: { accessSecret: 'a', refreshSecret: 'r', accessTtl: '15m', refreshTtl: '30d' },
      surfaceRule: { mode: 'off' },
      appAdmin: { sessionTtl: undefined },
    },
    mfa: { gate: vi.fn().mockResolvedValue(undefined) },
    events: {
      enabled: false,
      signedIn: vi.fn(),
      record: vi.fn(),
      closeOverLimit: vi.fn().mockResolvedValue([]),
      recordLimit: vi.fn(),
    },
    devices: { checkRefresh: vi.fn().mockResolvedValue(undefined) },
    log: { warn: vi.fn(), log: vi.fn() },
  }) as unknown as AuthService;
  return { service, prisma };
}

const issue = (h: AuthHarness, strictSurface: string | null) =>
  (h.service as unknown as { issueTokens: (...a: unknown[]) => Promise<unknown> }).issueTokens(
    { id: 'u1', email: OWNER, role: Role.VENDOR_USER, vendorId: 'vp' },
    'ua',
    () => new UnauthorizedException({ code: 'INVALID_CREDENTIALS' }),
    { surface: strictSurface ?? 'all', strictSurface },
  );

const isBlocked = (h: AuthHarness, user: { email: string; vendorId?: string }, blocked: boolean, strictSurface?: string | null) =>
  (h.service as unknown as { isBlockedDemoAccount: (...a: unknown[]) => Promise<boolean> }).isBlockedDemoAccount(
    { id: 'u1', role: Role.VENDOR_USER, ...user },
    blocked,
    strictSurface,
  );

describe('S4-01 AuthService: the panel demo store gets tokens only on partner in production', () => {
  it('isBlockedDemoAccount with blocked injected: partner only, every other surface refused; nothing refused outside production', async () => {
    const h = authHarness();
    const owner = { email: OWNER, vendorId: 'vp' };
    expect(await isBlocked(h, owner, true, 'partner')).toBe(false);
    for (const s of ['all', 'consumer', 'app', 'admin', null, undefined]) expect(await isBlocked(h, owner, true, s), String(s)).toBe(true);
    expect(await isBlocked(h, { email: 'staff@renoda.app', vendorId: 'vp' }, true, 'partner')).toBe(false);
    expect(await isBlocked(h, { email: 'staff@renoda.app', vendorId: 'vp' }, true, 'all')).toBe(true);
    for (const s of ['all', null, 'partner']) expect(await isBlocked(h, owner, false, s)).toBe(false);
    // The sample customers never, on any surface, including partner.
    expect(await isBlocked(h, { email: 'ornek-musteri-1@ornek.renoda.invalid' }, true, 'partner')).toBe(true);
    expect(await isBlocked(h, { email: 'ornek-musteri-1@ornek.renoda.invalid' }, false, 'all')).toBe(false);
  });

  it('a seed demo vendor stays refused on partner', async () => {
    const h = authHarness({ slug: 'lal-ev', user: { email: 'lal-ev@vendor.keyif.local' } });
    expect(await isBlocked(h, { email: 'staff@example.com', vendorId: 'v1' }, true, 'partner')).toBe(true);
  });

  it('issueTokens (sign-in, invite, MFA, password change): minted on partner, refused on all/none in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const h = authHarness();
    await expect(issue(h, 'partner')).resolves.toMatchObject({ accessToken: 'signed', refreshToken: 'signed' });
    expect(h.prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    for (const s of ['all', 'consumer', null]) {
      await expect(issue(h, s)).rejects.toMatchObject({ response: { code: 'INVALID_CREDENTIALS' } });
    }
    expect(h.prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    vi.stubEnv('NODE_ENV', 'test');
    await expect(issue(h, 'all')).resolves.toMatchObject({ accessToken: 'signed' });
  });

  const refreshRow = () => ({
    id: 'j1',
    userId: 'u1',
    tokenHash: sha256('rt'),
    revokedAt: null,
    revokeReason: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    surface: 'partner',
    sessionId: 's1',
  });

  it('refresh off partner is refused before rotation: the token is neither consumed nor treated as reuse', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const strictSurface of ['all', 'consumer', null] as const) {
      const h = authHarness();
      h.prisma.refreshToken.findUnique.mockResolvedValue(refreshRow());
      await expect(h.service.refresh('rt', 'ua', { surface: strictSurface ?? 'all', strictSurface })).rejects.toMatchObject({
        response: { code: 'REFRESH_INVALID' },
      });
      expect(h.prisma.refreshToken.update).not.toHaveBeenCalled();
      expect(h.prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(h.prisma.refreshToken.create).not.toHaveBeenCalled();
    }
  });

  it('refresh on partner rotates and mints as before', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const h = authHarness();
    h.prisma.refreshToken.findUnique.mockResolvedValue(refreshRow());
    await expect(h.service.refresh('rt', 'ua', { surface: 'partner', strictSurface: 'partner' })).resolves.toMatchObject({ accessToken: 'signed' });
    expect(h.prisma.refreshToken.update).toHaveBeenCalledWith({ where: { id: 'j1' }, data: { revokedAt: expect.any(Date) } });
    expect(h.prisma.refreshToken.create).toHaveBeenCalledTimes(1);
  });

  it('refresh pre-rotation read: a vanished account (P2025 / 404) is REFRESH_INVALID, any other error propagates; never rotated', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const notFound = [
      new Prisma.PrismaClientKnownRequestError('No record was found', { code: 'P2025', clientVersion: 'x' }),
      new NotFoundException(),
    ];
    for (const err of notFound) {
      const h = authHarness();
      h.prisma.refreshToken.findUnique.mockResolvedValue(refreshRow());
      h.prisma.user.findUniqueOrThrow.mockRejectedValue(err);
      await expect(h.service.refresh('rt', 'ua', { surface: 'partner', strictSurface: 'partner' })).rejects.toMatchObject({
        response: { code: 'REFRESH_INVALID' },
      });
      expect(h.prisma.refreshToken.update).not.toHaveBeenCalled();
      expect(h.prisma.refreshToken.create).not.toHaveBeenCalled();
    }
    const down = new Error('connection refused');
    for (const err of [down, new Prisma.PrismaClientKnownRequestError('timeout', { code: 'P1008', clientVersion: 'x' })]) {
      const h = authHarness();
      h.prisma.refreshToken.findUnique.mockResolvedValue(refreshRow());
      h.prisma.user.findUniqueOrThrow.mockRejectedValue(err);
      await expect(h.service.refresh('rt', 'ua', { surface: 'partner', strictSurface: 'partner' })).rejects.toBe(err);
      expect(h.prisma.refreshToken.update).not.toHaveBeenCalled();
      expect(h.prisma.refreshToken.create).not.toHaveBeenCalled();
    }
  });

  it('refresh outside production is unchanged (no extra principal read before rotation)', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const h = authHarness();
    h.prisma.refreshToken.findUnique.mockResolvedValue(refreshRow());
    await expect(h.service.refresh('rt', 'ua', { surface: 'all', strictSurface: null })).resolves.toMatchObject({ accessToken: 'signed' });
    expect(h.prisma.user.findUniqueOrThrow).toHaveBeenCalledTimes(1);
  });
});

// ───────────────────────── JwtAuthGuard: every authenticated request ─────────────────────────

const PANEL_ROWS = [{ id: 'vp', userId: 'u-owner', members: [{ userId: 'u-owner' }, { userId: 'u-member' }] }];
const PANEL_QUERY = {
  where: { slug: { in: [...PANEL_DEMO_VENDOR_SLUGS] } },
  select: { id: true, userId: true, members: { select: { userId: true } } },
};

function jwtGuard(payload: Record<string, unknown>, rows: unknown[] = PANEL_ROWS) {
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue({ deletedAt: null, status: 'ACTIVE', suspendedUntil: null }) },
    vendorProfile: { findMany: vi.fn().mockResolvedValue(rows) },
  };
  const jwt = { verifyAsync: vi.fn().mockResolvedValue({ typ: 'access', sub: 'u1', email: OWNER, role: 'VENDOR_USER', ...payload }) };
  const config = { jwt: { accessSecret: 'a' }, surfaceRule: { mode: 'off' } };
  const events = { enabled: false };
  const guard = new JwtAuthGuard(new Reflector(), jwt as never, config as never, prisma as unknown as PrismaService, events as never);
  const run = async (surface: string | undefined, isPublic = false) => {
    vi.spyOn(Reflector.prototype, 'getAllAndOverride').mockReturnValue(isPublic);
    const req: Record<string, unknown> = {
      method: 'GET',
      path: '/api/v1/x',
      headers: { authorization: 'Bearer t', ...(surface ? { 'x-renoda-surface': surface } : {}) },
    };
    const context = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) };
    const ok = await guard.canActivate(context as never);
    return { ok, user: req.user as { vendorId?: string } | undefined };
  };
  return { run, prisma };
}

describe('S4-01 JwtAuthGuard: a panel demo store token works only on partner in production', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('partner passes (without reading the ids); every other surface is an ordinary 401 TOKEN_INVALID; ids are read once per TTL', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const g = jwtGuard({ vendorId: 'vp' });
    await expect(g.run('partner')).resolves.toMatchObject({ ok: true, user: { vendorId: 'vp' } });
    for (const s of ['all', 'consumer', 'app', 'admin', undefined]) {
      await expect(g.run(s), String(s)).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
    }
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(1);
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledWith(PANEL_QUERY);
  });

  it('a VENDOR_USER token without vendorId whose user is the store owner or a member is refused off partner too', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const sub of ['u-member', 'u-owner']) {
      const g = jwtGuard({ sub });
      await expect(g.run('partner'), sub).resolves.toMatchObject({ ok: true });
      for (const s of ['all', 'consumer', undefined]) {
        await expect(g.run(s), `${sub} ${String(s)}`).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
      }
      await expect(g.run('consumer', true)).resolves.toEqual({ ok: true, user: undefined });
      expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(1);
    }
    // Another vendor's user without vendorId is not affected.
    const other = jwtGuard({ sub: 'u-elsewhere' });
    await expect(other.run('all')).resolves.toMatchObject({ ok: true });
  });

  it('an empty lookup (no panel demo store yet) is cached for the negative TTL only, then read again', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.useFakeTimers({ toFake: ['Date'] });
    const g = jwtGuard({ vendorId: 'vp' }, []);
    await expect(g.run('all')).resolves.toMatchObject({ ok: true });
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(1);
    // The store is seeded now, but within the negative TTL the empty answer still stands: no second query.
    g.prisma.vendorProfile.findMany.mockResolvedValue(PANEL_ROWS);
    vi.setSystemTime(Date.now() + PANEL_DEMO_IDS_NEGATIVE_TTL_MS - 1);
    await expect(g.run('all')).resolves.toMatchObject({ ok: true });
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(1);
    // After it the store is read and seen, then kept for the full TTL.
    vi.setSystemTime(Date.now() + 2);
    await expect(g.run('all')).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
    await expect(g.run('all')).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + PANEL_DEMO_IDS_NEGATIVE_TTL_MS + 1);
    await expect(g.run('all')).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(2);
  });

  it('concurrent requests share one in-flight lookup; a failed lookup is not kept', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const g = jwtGuard({ vendorId: 'vp' });
    let release!: (rows: unknown[]) => void;
    g.prisma.vendorProfile.findMany.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const pending = [g.run('all'), g.run('all'), g.run('consumer')];
    await vi.waitFor(() => expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(1));
    release(PANEL_ROWS);
    for (const p of pending) await expect(p).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(1);

    const failing = jwtGuard({ vendorId: 'vp' });
    failing.prisma.vendorProfile.findMany.mockRejectedValueOnce(new Error('db down'));
    await expect(failing.run('all')).rejects.toThrow('db down');
    await expect(failing.run('all')).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
    expect(failing.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(2);
  });

  it('on a public route off partner the token holder is a guest', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const g = jwtGuard({ vendorId: 'vp' });
    await expect(g.run('consumer', true)).resolves.toEqual({ ok: true, user: undefined });
  });

  it('the cache expires after its TTL', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.useFakeTimers({ toFake: ['Date'] });
    const g = jwtGuard({ vendorId: 'vp' });
    await expect(g.run('all')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(g.run('all')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + PANEL_DEMO_IDS_TTL_MS + 1);
    await expect(g.run('all')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(g.prisma.vendorProfile.findMany).toHaveBeenCalledTimes(2);
  });

  it('other vendors, tokens without a vendor and every request outside production never read the ids', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const other = jwtGuard({ vendorId: 'v-other' });
    await expect(other.run('all')).resolves.toMatchObject({ ok: true, user: { vendorId: 'v-other' } });
    const customer = jwtGuard({ role: 'END_USER' });
    await expect(customer.run('consumer')).resolves.toMatchObject({ ok: true });
    expect(customer.prisma.vendorProfile.findMany).not.toHaveBeenCalled();
    vi.stubEnv('NODE_ENV', 'test');
    const dev = jwtGuard({ vendorId: 'vp' });
    await expect(dev.run('all')).resolves.toMatchObject({ ok: true, user: { vendorId: 'vp' } });
    expect(dev.prisma.vendorProfile.findMany).not.toHaveBeenCalled();
  });
});

// ───────────────────────── plan hidden (API) ─────────────────────────

const PRO_PLAN = {
  id: 'p-pro',
  code: 'vendor_pro_monthly',
  name: 'Satıcı Pro',
  period: 'MONTHLY',
  price: 999,
  currency: 'TRY',
  scanCreditsMonthly: 0,
  listingQuota: 200,
  modelQuota: 5,
  aiEnabled: true,
  aiAllowance: 30,
  visualSearchQuota: null,
  audience: 'VENDOR',
  isPublic: true,
};

describe('S4-01 planHidden: no plan name, no price, no plan change for the panel demo store', () => {
  const entitlements = (slug: string) => {
    const prisma = {
      vendorProfile: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'vp', slug, planId: PRO_PLAN.id, plan: PRO_PLAN, status: 'APPROVED' }),
        update: vi.fn(),
      },
      product: { count: vi.fn().mockResolvedValue(3) },
      planDefinition: { findUnique: vi.fn().mockResolvedValue({ ...PRO_PLAN, id: 'p-other', code: 'vendor_free', price: 0, priceUsdCents: null }) },
      $queryRaw: vi.fn(),
    };
    const db = { ...prisma, $transaction: (fn: (tx: typeof prisma) => unknown) => fn(prisma) };
    return { service: new EntitlementsService(db as unknown as PrismaService, {} as CreditsService), prisma };
  };

  it('EntitlementsService.forVendor flags the panel demo store (any environment) and nobody else', async () => {
    expect((await entitlements(PANEL).service.forVendor('vp')).planHidden).toBe(true);
    expect((await entitlements('shop').service.forVendor('vp')).planHidden).toBe(false);
  });

  it('POST /vendor/me/plan: 403 PLAN_CHANGE_NOT_ALLOWED before anything else, even for the current plan', async () => {
    for (const code of ['vendor_free', PRO_PLAN.code, 'no-such-plan']) {
      const { service, prisma } = entitlements(PANEL);
      await expect(service.switchVendorPlan('vp', code)).rejects.toMatchObject({ status: 403, response: { code: 'PLAN_CHANGE_NOT_ALLOWED' } });
      expect(prisma.planDefinition.findUnique).not.toHaveBeenCalled();
      expect(prisma.vendorProfile.update).not.toHaveBeenCalled();
    }
    const demo = entitlements(PANEL);
    await expect(demo.service.switchVendorPlan('vp', 'vendor_free', { by: 'admin' })).rejects.toMatchObject({
      status: 403,
      response: { code: 'PLAN_CHANGE_NOT_ALLOWED' },
    });
    expect(demo.prisma.vendorProfile.update).not.toHaveBeenCalled();
    const normal = entitlements('shop');
    await expect(normal.service.switchVendorPlan('vp', 'vendor_free')).resolves.toMatchObject({ planHidden: false });
    expect(normal.prisma.vendorProfile.update).toHaveBeenCalled();
  });

  const planController = (slug: string) => {
    const prisma = {
      vendorProfile: { findUniqueOrThrow: vi.fn().mockResolvedValue({ planId: PRO_PLAN.id, plan: PRO_PLAN, status: 'APPROVED', slug }) },
      planDefinition: { findMany: vi.fn().mockResolvedValue([PRO_PLAN]) },
      product: { count: vi.fn().mockResolvedValue(3) },
      vendorAiUsage: { count: vi.fn().mockResolvedValue(1) },
      modelRequest: { count: vi.fn().mockResolvedValue(0) },
      interactionEvent: { count: vi.fn().mockResolvedValue(0) },
    };
    const scan = { balance: vi.fn().mockResolvedValue({ balance: 10, monthly: 10, nextExpiry: null }) };
    return { controller: new VendorPlanController(prisma as unknown as PrismaService, scan as unknown as VendorScanCreditsService), prisma, scan };
  };

  it('GET /vendor/plan: plans [] and planHidden for the panel demo store; the usage lines stay', async () => {
    const { controller, prisma, scan } = planController(PANEL);
    const out = await controller.overview('vp');
    expect(out).toMatchObject({ planHidden: true, application: false, plans: [], scanCredits: null });
    expect(out.usage.map((u) => u.key)).toEqual(['products', 'ai', 'models', 'visualSearch']);
    expect(prisma.planDefinition.findMany).not.toHaveBeenCalled();
    expect(scan.balance).not.toHaveBeenCalled();
    expect(JSON.stringify(out)).not.toMatch(/Satıcı Pro|"price"|"name"/);

    const normal = await planController('shop').controller.overview('vp');
    expect(normal).toMatchObject({ planHidden: false, plans: [{ code: PRO_PLAN.code, name: 'Satıcı Pro', price: 999 }] });
  });

  it('GET /vendor/me carries entitlements.planHidden', async () => {
    const prisma = {
      vendorProfile: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'vp', companyName: 'Renoda Örnek Mağaza', slug: PANEL, status: 'APPROVED', decisionReason: null, decidedAt: null,
          locations: [], _count: { products: 15, inquiries: 3 },
        }),
      },
    };
    const ent = { forVendor: vi.fn().mockResolvedValue({ plan: { id: 'p', code: PRO_PLAN.code, name: PRO_PLAN.name, period: 'MONTHLY' }, planHidden: true, activeListings: { used: 15, limit: 200 } }) };
    const scan = { balance: vi.fn() };
    const controller = new VendorMeController(prisma as unknown as PrismaService, ent as unknown as EntitlementsService, scan as unknown as VendorScanCreditsService, { get: () => 'on' } as unknown as AppConfigService);
    const out = await controller.me('vp', VendorMemberRole.OWNER);
    expect(out.entitlements).toMatchObject({ planHidden: true, activeListings: { used: 15, limit: 200 }, scanCredits: null });
    expect(out.commerceAvailable).toBeUndefined();
    expect(scan.balance).not.toHaveBeenCalled();
  });
});

// ───────────────────────── amendment 5: the store slug is immutable ─────────────────────────

describe('S4-01 amendment 5: no vendor profile update accepts a slug', () => {
  const pipe = new ValidationPipe(STRICT_VALIDATION_OPTIONS);
  const body = (value: unknown) => pipe.transform(value, { type: 'body', metatype: UpdateStoreProfileDto });

  it('PATCH /vendor/profile refuses `slug` under the global strict pipe and has no such property', async () => {
    await expect(body({ slug: 'renoda-ornek-magaza' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(body({ companyName: 'Acme', slug: 'acme' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(body({ companyName: 'Acme' })).resolves.toMatchObject({ companyName: 'Acme' });
    expect(Object.keys(new UpdateStoreProfileDto())).not.toContain('slug');
  });
});
