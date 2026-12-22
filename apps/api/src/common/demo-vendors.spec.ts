import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../auth/auth.service';
import { publicProductInput, publicVendorInput, publicWhere } from '../catalog/public-where';
import { Role, VendorMemberRole, VendorStatus } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { TenantGuard, VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import {
  DEMO_VENDOR_EMAIL_SUFFIX,
  DEMO_VENDOR_SLUGS,
  demoVendorsBlocked,
  isDemoVendorEmail,
  isHiddenDemoVendorSlug,
  isPanelDemoCustomerEmail,
  isPanelDemoVendorSlug,
  mayUseDemoGatedAccount,
  notDemoVendorInput,
  notDemoVendorSql,
  PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX,
  PANEL_DEMO_VENDOR_SLUGS,
} from './demo-vendors';
import { RESERVED_VENDOR_SLUGS } from './reserved-identity';
import { SURFACES, type Surface } from './surface';

const catalog = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../seed/catalog.json'), 'utf8')) as {
  vendors: { email: string; slug: string }[];
};

describe('demo vendors (owner decision 2026-11-30: off in production)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is blocked only when NODE_ENV=production', () => {
    expect(demoVendorsBlocked('production')).toBe(true);
    for (const env of ['development', 'test', undefined]) expect(demoVendorsBlocked(env)).toBe(false);
  });

  it('catches every vendor of seed/catalog.json, by e-mail and by slug, and never the default admin', () => {
    expect(catalog.vendors.length).toBeGreaterThan(0);
    for (const v of catalog.vendors) {
      expect(isDemoVendorEmail(v.email), v.email).toBe(true);
      expect(DEMO_VENDOR_SLUGS, v.slug).toContain(v.slug);
      expect(mayUseDemoGatedAccount({ email: v.email }, true)).toBe(false);
      expect(mayUseDemoGatedAccount({ email: 'staff@example.com', vendorSlug: v.slug }, true)).toBe(false);
      expect(mayUseDemoGatedAccount({ email: v.email }, false)).toBe(true);
    }
    expect(isDemoVendorEmail('admin@keyif.local')).toBe(false);
    expect(isDemoVendorEmail('someone@vendor.keyif.local.example.com')).toBe(false);
    expect(mayUseDemoGatedAccount({ email: 'admin@keyif.local' }, true)).toBe(true);
    expect(mayUseDemoGatedAccount({ email: 'owner@shop.com', vendorSlug: 'renoda-studyo', vendorOwnerEmail: 'owner@shop.com' }, true)).toBe(true);
    expect(mayUseDemoGatedAccount({ email: 'staff@shop.com', vendorOwnerEmail: `x${DEMO_VENDOR_EMAIL_SUFFIX}` }, true)).toBe(false);
  });

  it('public catalogue predicates exclude demo vendors in production only', () => {
    expect(notDemoVendorInput(false)).toEqual({});
    expect(publicVendorInput(false)).toEqual({ status: 'APPROVED', isTest: false });
    expect(publicProductInput(false)).toEqual({
      status: 'ACTIVE',
      deletedAt: null,
      takenDownAt: null,
      isTestListing: false,
      vendor: { status: 'APPROVED', isTest: false },
    });
    const prod = publicVendorInput(true);
    expect(prod).toEqual({
      status: 'APPROVED',
      isTest: false,
      NOT: [{ slug: { in: [...DEMO_VENDOR_SLUGS, ...PANEL_DEMO_VENDOR_SLUGS] } }, { user: { email: { endsWith: DEMO_VENDOR_EMAIL_SUFFIX } } }],
    });
    expect(publicProductInput(true).vendor).toEqual(prod);

    expect(notDemoVendorSql('v', false).sql).toBe('');
    expect(publicWhere('p', 'v', false).sql).not.toContain('slug');
    const sql = publicWhere('p2', 'v2', true);
    expect(sql.sql).toContain("v2.status = 'APPROVED' AND p2.is_test_listing = false AND v2.is_test = false AND v2.slug <> ALL(");
    expect(sql.sql).toContain('du.id = v2.user_id AND lower(du.email) LIKE');
    expect(sql.values).toEqual([[...DEMO_VENDOR_SLUGS, ...PANEL_DEMO_VENDOR_SLUGS], `%${DEMO_VENDOR_EMAIL_SUFFIX}`]);
  });

  describe('sign-in (token minting)', () => {
    const check = (user: { id: string; email: string; role: Role; vendorId?: string }, blocked: boolean, vendor: unknown) => {
      const prisma = { vendorProfile: { findUnique: vi.fn().mockResolvedValue(vendor) } };
      const fn = (AuthService.prototype as unknown as Record<string, (...a: unknown[]) => Promise<boolean>>)['isBlockedDemoAccount']!;
      return fn.call({ prisma }, user, blocked);
    };

    it('refuses a demo vendor account in production, by e-mail or by its store', async () => {
      const owner = { id: 'u1', email: 'lal-ev@vendor.keyif.local', role: Role.VENDOR_USER, vendorId: 'v1' };
      expect(await check(owner, true, null)).toBe(true);
      const staff = { id: 'u2', email: 'staff@example.com', role: Role.VENDOR_USER, vendorId: 'v1' };
      expect(await check(staff, true, { slug: 'mera-form', user: { email: 'mera-form@vendor.keyif.local' } })).toBe(true);
    });

    it('lets everyone else and every account outside production through', async () => {
      const real = { id: 'u3', email: 'owner@shop.com', role: Role.VENDOR_USER, vendorId: 'v2' };
      expect(await check(real, true, { slug: 'shop', user: { email: 'owner@shop.com' } })).toBe(false);
      expect(await check({ id: 'u4', email: 'admin@keyif.local', role: Role.ADMIN }, true, null)).toBe(false);
      const demo = { id: 'u1', email: 'lal-ev@vendor.keyif.local', role: Role.VENDOR_USER, vendorId: 'v1' };
      expect(await check(demo, false, null)).toBe(false);
    });
  });

  describe('vendor panel (TenantGuard)', () => {
    const run = (email: string, vendor: { slug: string; owner: string }, surface?: string) => {
      const prisma = {
        vendorMember: {
          findUnique: vi.fn().mockResolvedValue({
            vendorId: 'v1',
            role: VendorMemberRole.OWNER,
            vendor: { status: VendorStatus.APPROVED, slug: vendor.slug, user: { email: vendor.owner } },
          }),
        },
      };
      const reflector = new Reflector();
      vi.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => (key === VENDOR_SCOPED_KEY ? {} : undefined));
      const req = { method: 'GET', headers: surface ? { 'x-renoda-surface': surface } : {}, user: { id: 'u1', email, role: Role.VENDOR_USER } };
      const context = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) };
      return new TenantGuard(reflector, prisma as unknown as PrismaService).canActivate(context as never);
    };

    it('closes the panel of a demo vendor in production, and only there', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      await expect(run('odak-nesne@vendor.keyif.local', { slug: 'odak-nesne', owner: 'odak-nesne@vendor.keyif.local' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(run('staff@example.com', { slug: 'lal-ev', owner: 'lal-ev@vendor.keyif.local' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(run('owner@shop.com', { slug: 'shop', owner: 'owner@shop.com' })).resolves.toBe(true);
      vi.stubEnv('NODE_ENV', 'test');
      await expect(run('odak-nesne@vendor.keyif.local', { slug: 'odak-nesne', owner: 'odak-nesne@vendor.keyif.local' })).resolves.toBe(true);
    });

    it('S4-01: opens the panel demo store only on partner in production; the seed demo vendors stay closed on partner too', async () => {
      const panel = { slug: PANEL_DEMO_VENDOR_SLUGS[0]!, owner: 'ornek-magaza@renoda.invalid' };
      vi.stubEnv('NODE_ENV', 'production');
      await expect(run('ornek-magaza@renoda.invalid', panel, 'partner')).resolves.toBe(true);
      await expect(run('staff@renoda.app', panel, 'partner')).resolves.toBe(true);
      for (const surface of [undefined, 'all', 'consumer', 'app', 'admin', 'PARTNER-ish']) {
        await expect(run('ornek-magaza@renoda.invalid', panel, surface), String(surface)).rejects.toMatchObject({
          response: { code: 'VENDOR_NOT_APPROVED' },
        });
      }
      await expect(run('lal-ev@vendor.keyif.local', { slug: 'lal-ev', owner: 'lal-ev@vendor.keyif.local' }, 'partner')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(run('owner@shop.com', { slug: 'shop', owner: 'owner@shop.com' }, 'all')).resolves.toBe(true);
      vi.stubEnv('NODE_ENV', 'test');
      for (const surface of [undefined, 'all', 'consumer']) await expect(run('ornek-magaza@renoda.invalid', panel, surface)).resolves.toBe(true);
    });
  });

  describe('S4-01 panel demo store: the full sign-in matrix', () => {
    const PANEL = PANEL_DEMO_VENDOR_SLUGS[0]!;
    const SEED = DEMO_VENDOR_SLUGS[0]!;
    /** Account class → the input `mayUseDemoGatedAccount` gets, and whether only `partner` (in production) lets it in. */
    const accounts: { name: string; account: Parameters<typeof mayUseDemoGatedAccount>[0]; production: 'yes' | 'no' | 'partner' }[] = [
      { name: 'normal vendor', account: { email: 'owner@shop.com', vendorSlug: 'shop', vendorOwnerEmail: 'owner@shop.com' }, production: 'yes' },
      { name: 'normal customer', account: { email: 'ada@example.com' }, production: 'yes' },
      { name: 'seed demo e-mail', account: { email: `lal-ev${DEMO_VENDOR_EMAIL_SUFFIX}` }, production: 'no' },
      { name: 'seed demo slug (team member)', account: { email: 'staff@example.com', vendorSlug: SEED, vendorOwnerEmail: 'owner@example.com' }, production: 'no' },
      { name: 'seed demo owner e-mail', account: { email: 'staff@example.com', vendorSlug: 'x', vendorOwnerEmail: `x${DEMO_VENDOR_EMAIL_SUFFIX}` }, production: 'no' },
      { name: 'panel demo vendor owner', account: { email: 'ornek-magaza@renoda.invalid', vendorSlug: PANEL, vendorOwnerEmail: 'ornek-magaza@renoda.invalid' }, production: 'partner' },
      { name: 'panel demo team member', account: { email: 'staff@renoda.app', vendorSlug: PANEL, vendorOwnerEmail: 'ornek-magaza@renoda.invalid' }, production: 'partner' },
      { name: 'panel demo customer', account: { email: `ornek-musteri-1${PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX}` }, production: 'no' },
      { name: 'panel demo customer (upper case)', account: { email: `  ORNEK-MUSTERI-2${PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX.toUpperCase()} ` }, production: 'no' },
    ];
    const surfaces: (Surface | null)[] = [...SURFACES, null];

    it('covers every surface the strict header reading can produce', () => {
      expect([...SURFACES].sort()).toEqual(['admin', 'all', 'app', 'consumer', 'partner']);
    });

    for (const { name, account, production } of accounts) {
      for (const surface of surfaces) {
        it(`${name} on ${surface ?? 'no header'}`, () => {
          const expected = production === 'yes' || (production === 'partner' && surface === 'partner');
          expect(mayUseDemoGatedAccount(account, true, surface)).toBe(expected);
          expect(mayUseDemoGatedAccount(account, false, surface)).toBe(true);
        });
      }
    }

    it('defaults to no surface: the panel demo store is refused when the caller passes none', () => {
      expect(mayUseDemoGatedAccount({ email: 'staff@renoda.app', vendorSlug: PANEL }, true)).toBe(false);
    });

    it('slug and e-mail predicates', () => {
      expect(isPanelDemoVendorSlug(PANEL)).toBe(true);
      expect(isPanelDemoVendorSlug(SEED)).toBe(false);
      expect(isHiddenDemoVendorSlug(PANEL)).toBe(true);
      expect(isHiddenDemoVendorSlug(SEED)).toBe(true);
      expect(isHiddenDemoVendorSlug('shop')).toBe(false);
      expect(isPanelDemoCustomerEmail('ornek-musteri-3@ornek.renoda.invalid')).toBe(true);
      expect(isPanelDemoCustomerEmail('ornek-musteri-3@ornek.renoda.invalid.example.com')).toBe(false);
      expect(isPanelDemoCustomerEmail('ornek-magaza@renoda.invalid')).toBe(false);
    });

    it('the hiding predicates carry the panel slug only in production', () => {
      expect(notDemoVendorInput(false)).toEqual({});
      expect(JSON.stringify(notDemoVendorInput(true))).toContain(PANEL);
      expect(notDemoVendorSql('v', false).values).toEqual([]);
      expect(notDemoVendorSql('v', true).values[0]).toContain(PANEL);
      expect(publicWhere('p', 'v', false).values).not.toContainEqual(expect.arrayContaining([PANEL]));
    });

    it('amendment 4: the panel demo slug is reserved for registration', () => {
      for (const slug of PANEL_DEMO_VENDOR_SLUGS) expect(RESERVED_VENDOR_SLUGS.has(slug)).toBe(true);
    });
  });
});
