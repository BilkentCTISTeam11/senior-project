import { OPTIONAL_DEPS_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { CAPTURE_SUBMISSION_PURGE } from '../product-capture/capture-submission.service';
import { describe, expect, it, vi } from 'vitest';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import type { AuthUser } from '../auth/auth.types';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { AccountDeletionService } from './account-deletion.service';
import { DEFAULT_CONSENT_POLICY } from './consent';
import { ConsentsService } from './consents.service';
import { UsersController } from './users.controller';

/** OC-08 part 4: `GET /users/me` carries `objectCaptureConsent` from ConsentsService and leaves `consentRequirements` as it was. */
describe('GET /users/me objectCaptureConsent', () => {
  const approved = { vendor: { id: 'vendor-a', status: 'APPROVED', companyName: 'A', slug: 'a' } };
  function controller(
    locale: string,
    status: { required: number; latest: number; enabled: boolean; grantable: boolean },
    person: { role?: string; vendorMembership?: unknown } = {},
  ) {
    const row = {
      id: 'user-a', email: 'a@test.local', name: 'A', role: person.role ?? 'VENDOR_USER', emailVerified: true, onboardingSeen: false, onboardingSeenMobile: false,
      locale, createdAt: new Date(0), features: [], vendorMembership: 'vendorMembership' in person ? person.vendorMembership : approved, consents: [],
    };
    const prisma = { user: { findUniqueOrThrow: vi.fn(async () => row) } };
    const entitlements = { forUser: vi.fn(async () => ({})) };
    const consents = { objectCaptureStatus: vi.fn(() => status) };
    const users = new UsersController(prisma as unknown as PrismaService, entitlements as unknown as EntitlementsService, 2, DEFAULT_CONSENT_POLICY, {} as AccountDeletionService, consents as unknown as ConsentsService, { isVerified: vi.fn(async () => false) } as never);
    return { users, consents };
  }

  it('reports the status for the person\'s locale, with `enabled` and `grantable`', async () => {
    const status = { required: 1, latest: 1, enabled: false, grantable: true };
    const { users, consents } = controller('en', status);
    const me = await users.me({ id: 'user-a' } as AuthUser);
    expect(me.objectCaptureConsent).toEqual(status);
    // C2: with the person's consent rows, from which the state per purpose is computed.
    expect(consents.objectCaptureStatus).toHaveBeenCalledWith('en', []);
  });

  it.each([
    ['a member of a pending vendor', { vendorMembership: { vendor: { ...approved.vendor, status: 'PENDING' } } }],
    ['a member of a suspended vendor', { vendorMembership: { vendor: { ...approved.vendor, status: 'SUSPENDED' } } }],
    ['a vendor user who left the team', { vendorMembership: null }],
    ['a customer', { role: 'END_USER', vendorMembership: null }],
    ['an admin', { role: 'ADMIN', vendorMembership: null }],
  ])('`grantable` is false for %s even when the text is grantable (the grant route would refuse them)', async (_label, person) => {
    const { users } = controller('tr', { required: 1, latest: 1, enabled: true, grantable: true }, person);
    const me = await users.me({ id: 'user-a' } as AuthUser);
    expect(me.objectCaptureConsent).toEqual({ required: 1, latest: 1, enabled: true, grantable: false });
  });

  it('`consentRequirements` keeps exactly its five keys (no OBJECT_CAPTURE)', async () => {
    const { users } = controller('tr', { required: 1, latest: 1, enabled: true, grantable: false });
    const me = await users.me({ id: 'user-a' } as AuthUser);
    expect(me.consentRequirements).toEqual({ CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 });
  });
});

describe('OC-08 part 4 wiring: the new dependencies resolve by class (an import cycle would leave them undefined)', () => {
  it('ConsentsService takes CaptureEvidenceService and UsersController takes ConsentsService, both required', () => {
    const consents = Reflect.getMetadata(PARAMTYPES_METADATA, ConsentsService) as unknown[];
    expect(consents[9]).toBe(CaptureEvidenceService);
    // OC-12: the test submissions' purge, injected by token (a defined symbol, never optional).
    const tokens = (Reflect.getMetadata('self:paramtypes', ConsentsService) as { index: number; param: unknown }[] | undefined) ?? [];
    expect(CAPTURE_SUBMISSION_PURGE).toBeDefined();
    expect(tokens.find((t) => t.index === 10)?.param).toBe(CAPTURE_SUBMISSION_PURGE);
    const users = Reflect.getMetadata(PARAMTYPES_METADATA, UsersController) as unknown[];
    expect(users[5]).toBe(ConsentsService);
    for (const target of [ConsentsService, UsersController]) {
      expect((Reflect.getMetadata(OPTIONAL_DEPS_METADATA, target) as number[] | undefined) ?? []).toEqual([]);
    }
  });
});
