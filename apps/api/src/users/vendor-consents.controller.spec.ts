import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/auth.types';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import type { PrismaService } from '../prisma/prisma.service';
import { TenantGuard } from '../tenancy/tenant.guard';
import { ConsentsController } from './consents.controller';
import type { ConsentsService } from './consents.service';
import { VendorConsentsController } from './vendor-consents.controller';

/** OC-08 part 4: the vendor's OBJECT_CAPTURE routes and their guards, as the app runs them (RolesGuard, then TenantGuard). */
const handlers = { grant: VendorConsentsController.prototype.grant, withdraw: VendorConsentsController.prototype.withdraw };

function context(handler: keyof typeof handlers, user: { id: string; role: string }) {
  const request = { user, method: 'POST' } as unknown as Request;
  return { getHandler: () => handlers[handler], getClass: () => VendorConsentsController, switchToHttp: () => ({ getRequest: () => request }) };
}

async function guards(handler: keyof typeof handlers, user: { id: string; role: string }, membership: { status: string } | null) {
  const prisma = { vendorMember: { findUnique: vi.fn(async () => (membership ? { vendorId: 'vendor-a', role: 'OWNER', vendor: { status: membership.status } } : null)) } };
  const ctx = context(handler, user) as never;
  // P0 merge: main's RolesGuard also takes the config (read for admins only; these users are vendors).
  await new RolesGuard(new Reflector(), prisma as unknown as PrismaService, { mfa: { admin: 'off' }, appAdmin: { areas: [] } } as never).canActivate(ctx);
  const passed = await new TenantGuard(new Reflector(), prisma as unknown as PrismaService).canActivate(ctx);
  return { passed, membershipRead: prisma.vendorMember.findUnique.mock.calls.length > 0 };
}

const vendor = { id: 'user-a', role: 'VENDOR_USER' };

describe('OC-08 part 4: vendor/consents/object-capture guards', () => {
  it('the route is for vendor users only', async () => {
    expect(Reflect.getMetadata(ROLES_KEY, VendorConsentsController)).toEqual(['VENDOR_USER']);
    for (const role of ['END_USER', 'ADMIN']) {
      for (const handler of ['grant', 'withdraw'] as const) {
        await expect(guards(handler, { id: 'x', role }, { status: 'APPROVED' })).rejects.toMatchObject({ status: 403, response: { code: 'ROLE_FORBIDDEN' } });
      }
    }
  });

  it('grant passes for an approved vendor', async () => {
    await expect(guards('grant', vendor, { status: 'APPROVED' })).resolves.toEqual({ passed: true, membershipRead: true });
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('grant is refused for a %s vendor (403 VENDOR_NOT_APPROVED)', async (status) => {
    await expect(guards('grant', vendor, { status })).rejects.toMatchObject({ status: 403, response: { code: 'VENDOR_NOT_APPROVED' } });
  });

  it('grant is refused for a person removed from the team (403 VENDOR_MEMBERSHIP_ENDED)', async () => {
    await expect(guards('grant', vendor, null)).rejects.toMatchObject({ status: 403, response: { code: 'VENDOR_MEMBERSHIP_ENDED' } });
  });

  it.each(['APPROVED', 'PENDING', 'REJECTED', 'SUSPENDED'])('withdraw needs the role alone: a %s vendor can withdraw', async (status) => {
    await expect(guards('withdraw', vendor, { status })).resolves.toEqual({ passed: true, membershipRead: false });
  });

  it('withdraw works even for a person no longer in a vendor team (the consent is the person\'s)', async () => {
    await expect(guards('withdraw', vendor, null)).resolves.toEqual({ passed: true, membershipRead: false });
  });
});

describe('OC-08 part 4: vendor/consents/object-capture handlers', () => {
  const user = { id: 'user-a', role: 'VENDOR_USER' } as AuthUser;

  it('grant passes OBJECT_CAPTURE and the body to ConsentsService.grant; withdraw calls the OBJECT_CAPTURE withdrawal', async () => {
    const consents = {
      grant: vi.fn(async () => ({ type: 'OBJECT_CAPTURE', textVersion: 1, grantedAt: 'x', created: true })),
      withdrawObjectCapture: vi.fn(async () => ({ withdrawn: true, expiredSets: 1 })),
      withdraw: vi.fn(),
    };
    const controller = new VendorConsentsController(consents as unknown as ConsentsService);
    const body = { textVersion: 1, textSha256: 'a'.repeat(64), locale: 'tr' as const, client: 'mobile' as const };
    await expect(controller.grant(user, body)).resolves.toMatchObject({ type: 'OBJECT_CAPTURE' });
    expect(consents.grant).toHaveBeenCalledWith('user-a', 'OBJECT_CAPTURE', body);
    await expect(controller.withdraw(user)).resolves.toEqual({ withdrawn: true, expiredSets: 1 });
    expect(consents.withdrawObjectCapture).toHaveBeenCalledWith('user-a');
    expect(consents.withdraw).not.toHaveBeenCalled();
  });

  it('the customer `:type` routes do not know OBJECT_CAPTURE (400 VALIDATION_FAILED): its only write path is the vendor route', () => {
    const consents = { grant: vi.fn(), withdraw: vi.fn() };
    const customer = new ConsentsController(consents as unknown as ConsentsService);
    const body = { textVersion: 1, textSha256: 'a'.repeat(64), locale: 'tr' as const };
    for (const type of ['object_capture', 'OBJECT_CAPTURE', 'object-capture']) {
      expect(() => customer.grant(user, type, body)).toThrow(expect.objectContaining({ status: 400, response: expect.objectContaining({ code: 'VALIDATION_FAILED' }) }));
      expect(() => customer.withdraw(user, type)).toThrow(expect.objectContaining({ status: 400 }));
    }
    expect(consents.grant).not.toHaveBeenCalled();
    expect(consents.withdraw).not.toHaveBeenCalled();
  });
});
