import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConflictException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AuthService } from '../auth/auth.service';
import { AdminRole, Role, UserTokenType } from '../generated/prisma/client';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { REVOKE_REMOTE } from '../auth/events/revoke-reasons';
import { adminMay } from './admin-access';
import { maskEmail } from './admin-users.controller';
import {
  AdminVendorBindOwnerService,
  BIND_OWNER_ACTION,
  BindOwnerDto,
  IMPORTER_PLACEHOLDER_EMAILS,
} from './admin-vendor-bind-owner.service';

const VENDOR = '0190a8e2-0000-7000-8000-000000000001';
const PLACEHOLDER = 'renoda-studyo@renoda.invalid';

interface World {
  importSlug?: string | null;
  ownerEmail?: string;
  emailVerified?: boolean;
  priorBinds?: number;
  taken?: boolean;
  claimed?: number;
  vendorMissing?: boolean;
  mailFails?: boolean;
  updateError?: unknown;
}

function world(w: World = {}) {
  const calls: string[] = [];
  const tx = {
    vendorProfile: {
      findUnique: vi.fn(async () =>
        w.vendorMissing
          ? null
          : {
              id: VENDOR,
              companyName: 'Renoda Stüdyo',
              catalogImportVendor:
                w.importSlug === null ? null : { slug: w.importSlug ?? 'renoda-studyo' },
              user: {
                id: 'owner',
                name: 'Owner',
                email: w.ownerEmail ?? PLACEHOLDER,
                emailVerified: w.emailVerified ?? false,
                role: Role.VENDOR_USER,
              },
            },
      ),
    },
    adminAuditLog: { count: vi.fn(async () => w.priorBinds ?? 0) },
    user: {
      findFirst: vi.fn(async () => (w.taken ? { id: 'other' } : null)),
      updateMany: vi.fn(async () => {
        if (w.updateError) throw w.updateError;
        calls.push('update');
        return { count: w.claimed ?? 1 };
      }),
    },
    userToken: { updateMany: vi.fn(async () => ({ count: 1 })) },
    refreshToken: { updateMany: vi.fn(async (_args: unknown) => ({ count: 0 })) },
    $executeRaw: vi.fn(async () => 1),
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => {
      const result = await fn(tx);
      calls.push('commit');
      return result;
    }),
  };
  const audit = { record: vi.fn(async () => calls.push('audit')) };
  const auth = {
    issuePasswordResetToken: vi.fn(async () => {
      calls.push('token');
      return 'raw-reset-token';
    }),
    sendPasswordResetMail: vi.fn(async () => {
      calls.push('mail');
      if (w.mailFails) throw new Error('mail down');
    }),
  };
  const service = new AdminVendorBindOwnerService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    auth as unknown as AuthService,
  );
  return { service, tx, audit, auth, calls };
}

/** The mail is detached after the commit; let it run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ConflictException);
    return ((error as ConflictException).getResponse() as { code: string }).code;
  }
  throw new Error('expected a conflict');
};

describe('placeholder e-mails (CV2-16b1a)', () => {
  it('equal the vendors of seed-import-defaults.json', () => {
    const file = JSON.parse(
      readFileSync(
        resolve(__dirname, '../../../../packages/catalog-manifest/data/seed-import-defaults.json'),
        'utf8',
      ),
    ) as { vendors: { slug: string; email: string }[] };
    expect(IMPORTER_PLACEHOLDER_EMAILS).toEqual(
      Object.fromEntries(file.vendors.map((v) => [v.slug, v.email])),
    );
  });
});

describe('BindOwnerDto', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const validate = (body: unknown) =>
    pipe.transform(body, { type: 'body', metatype: BindOwnerDto });
  it('trims and lower-cases the address', async () => {
    await expect(validate({ email: '  Owner@Example.COM ' })).resolves.toMatchObject({
      email: 'owner@example.com',
    });
  });
  it.each([{}, { email: 'not-an-email' }, { email: 5 }, { email: 'a@b.co', userId: 'x' }])(
    'refuses %j',
    async (body) => {
      await expect(validate(body)).rejects.toThrow();
    },
  );
});

describe('bind-owner access (superadmin only)', () => {
  it('lets only SUPER_ADMIN POST in the admins area', () => {
    expect(adminMay(AdminRole.SUPER_ADMIN, ['admins'], 'POST')).toBe(true);
    for (const role of [
      AdminRole.ANALYST,
      AdminRole.VENDOR_OPS,
      AdminRole.MODERATOR,
      AdminRole.CONTENT_EDITOR,
    ])
      expect(adminMay(role, ['admins'], 'POST'), role).toBe(false);
  });
});

describe('AdminVendorBindOwnerService.bindOwner', () => {
  it('binds the placeholder owner, audits in the transaction and sends the reset only after the commit', async () => {
    const w = world();
    const result = await w.service.bindOwner(VENDOR, ' Owner@Example.com ', 'admin');
    expect(result).toEqual({
      vendorId: VENDOR,
      email: 'owner@example.com',
      emailVerified: false,
      rebind: false,
    });
    expect(w.tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'owner', email: PLACEHOLDER, emailVerified: false },
      data: { email: 'owner@example.com', emailVerified: false },
    });
    expect(w.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin',
        action: BIND_OWNER_ACTION,
        targetType: 'vendor',
        targetId: VENDOR,
        metadata: {
          before: { email: maskEmail(PLACEHOLDER) },
          after: { email: maskEmail('owner@example.com') },
          rebind: false,
        },
      }),
      w.tx,
    );
    // The audit metadata never carries a full address.
    expect(JSON.stringify(w.audit.record.mock.calls)).not.toContain('owner@example.com');
    await settle();
    // The reset token is created on the transaction client (commits with the binding); the mail only after the commit.
    expect(w.calls).toEqual(['update', 'token', 'audit', 'commit', 'mail']);
    expect(w.auth.issuePasswordResetToken).toHaveBeenCalledWith(w.tx, 'owner');
    expect(w.auth.sendPasswordResetMail).toHaveBeenCalledWith(
      'owner@example.com',
      'Owner',
      'raw-reset-token',
      Role.VENDOR_USER,
    );
    // Outstanding reset and verification links to an earlier address die with the binding.
    expect(w.tx.userToken.updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'owner',
        usedAt: null,
        type: { in: [UserTokenType.PASSWORD_RESET, UserTokenType.EMAIL_VERIFY] },
      },
      data: { usedAt: expect.any(Date) },
    });
    // Every session is closed (as `remote`), under the account's lock, which is taken before the first write.
    expect(w.tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'owner', revokedAt: null },
      data: { revokedAt: expect.any(Date), revokeReason: REVOKE_REMOTE },
    });
    expect(w.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(w.tx.user.updateMany.mock.invocationCallOrder[0]!);
  });

  it('checks collisions case-insensitively against every other user, soft-deleted included', async () => {
    const w = world({ taken: true });
    expect(await code(w.service.bindOwner(VENDOR, 'Taken@Example.com', 'admin'))).toBe(
      'EMAIL_TAKEN',
    );
    expect(w.tx.user.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: 'taken@example.com', mode: 'insensitive' }, id: { not: 'owner' } },
      select: { id: true },
    });
    // No deletedAt filter: a soft-deleted account keeps its address.
    expect(JSON.stringify(w.tx.user.findFirst.mock.calls)).not.toContain('deletedAt');
    await settle();
    expect(w.auth.issuePasswordResetToken).not.toHaveBeenCalled();
    expect(w.auth.sendPasswordResetMail).not.toHaveBeenCalled();
  });

  it('maps a unique violation race to EMAIL_TAKEN', async () => {
    const race = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'x',
    });
    expect(
      await code(world({ updateError: race }).service.bindOwner(VENDOR, 'a@b.co', 'admin')),
    ).toBe('EMAIL_TAKEN');
  });

  it('refuses a vendor the importer did not create', async () => {
    const w = world({ importSlug: null });
    expect(await code(w.service.bindOwner(VENDOR, 'a@b.co', 'admin'))).toBe('VENDOR_NOT_IMPORTED');
    expect(w.tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('404s an unknown vendor', async () => {
    await expect(
      world({ vendorMissing: true }).service.bindOwner(VENDOR, 'a@b.co', 'admin'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a vendor whose owner is verified or was never bound here', async () => {
    for (const w of [
      world({ ownerEmail: 'real@example.com', emailVerified: true, priorBinds: 1 }),
      world({ ownerEmail: 'real@example.com', emailVerified: false, priorBinds: 0 }),
      world({ importSlug: 'unknown-importer', ownerEmail: 'x@renoda.invalid', priorBinds: 0 }),
    ]) {
      expect(await code(w.service.bindOwner(VENDOR, 'a@b.co', 'admin'))).toBe(
        'VENDOR_ALREADY_BOUND',
      );
      expect(w.tx.user.updateMany).not.toHaveBeenCalled();
      await settle();
      expect(w.auth.sendPasswordResetMail).not.toHaveBeenCalled();
    }
  });

  it('allows a re-bind while the previous binding is still unverified, with its own audit row', async () => {
    const w = world({ ownerEmail: 'wrong@example.com', emailVerified: false, priorBinds: 1 });
    const result = await w.service.bindOwner(VENDOR, 'right@example.com', 'admin');
    expect(result.rebind).toBe(true);
    expect(w.tx.adminAuditLog.count).toHaveBeenCalledWith({
      where: { action: BIND_OWNER_ACTION, targetType: 'vendor', targetId: VENDOR },
    });
    expect(w.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          before: { email: maskEmail('wrong@example.com') },
          after: { email: maskEmail('right@example.com') },
          rebind: true,
        },
      }),
      w.tx,
    );
  });

  it('refuses when the owner changed between read and claim', async () => {
    const w = world({ claimed: 0 });
    expect(await code(w.service.bindOwner(VENDOR, 'a@b.co', 'admin'))).toBe('VENDOR_ALREADY_BOUND');
    expect(w.audit.record).not.toHaveBeenCalled();
    await settle();
    expect(w.auth.issuePasswordResetToken).not.toHaveBeenCalled();
    expect(w.auth.sendPasswordResetMail).not.toHaveBeenCalled();
  });

  it('keeps the binding when the reset mail fails', async () => {
    const w = world({ mailFails: true });
    await expect(w.service.bindOwner(VENDOR, 'a@b.co', 'admin')).resolves.toMatchObject({
      email: 'a@b.co',
    });
    await settle();
    expect(w.calls).toEqual(['update', 'token', 'audit', 'commit', 'mail']);
  });
});
