import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { maskEmail } from '../src/admin/admin-users.controller';
import { IMPORTER_PLACEHOLDER_EMAILS } from '../src/admin/admin-vendor-bind-owner.service';
import { AdminRole } from '../src/generated/prisma/client';
import {
  adminToken,
  bearer,
  createTestApp,
  loginAs,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/**
 * CV2-16b1a §9.4: `POST /admin/vendors/:id/bind-owner` on this run's own fixtures. The importer-bound vendor uses one of
 * the pinned importer slugs (its placeholder e-mail is what the endpoint checks); the suite refuses to start when both
 * pinned slugs are already taken in the target database instead of touching those rows.
 */
describe('admin vendor bind-owner (CV2-16b1a)', () => {
  let t: TestApp;
  let admin = '';
  const stamp = unique('bind');
  const batchId = randomUUID();
  const importIds: string[] = [];
  const userIds: string[] = [];
  const emails: string[] = [];
  let importedVendorId = '';
  let ownerId = '';
  let placeholder = '';
  let unboundImporterVendorId = '';
  let plainVendorId = '';
  const ownerEmail = `owner-${stamp}@test.local`;
  const secondEmail = `owner2-${stamp}@test.local`;
  const takenEmail = `taken-${stamp}@test.local`;
  const deletedEmail = `deleted-${stamp}@test.local`;
  const sha = 'a'.repeat(64);

  const bind = (vendorId: string, email: unknown, token = admin) =>
    t
      .http()
      .post(`/api/v1/admin/vendors/${vendorId}/bind-owner`)
      .set(bearer(token))
      .send({ email });
  const owner = () => t.prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
  const bindAudits = () =>
    t.prisma.adminAuditLog.findMany({
      where: { action: 'vendor.bind_owner', targetId: importedVendorId },
      orderBy: { createdAt: 'asc' },
    });

  /** The reset token commits with the binding, so it is readable as soon as the response arrives. */
  const resetTokens = () =>
    t.prisma.userToken.findMany({
      where: { userId: ownerId, type: 'PASSWORD_RESET' },
      select: { id: true, usedAt: true, tokenHash: true },
    });
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
  const resetPassword = (token: string) =>
    t.http().post('/api/v1/auth/reset-password').send({ token, password: 'new-password123' });

  async function vendor(label: string) {
    const v = await registerVendor(t, `Bind ${label} ${stamp}`);
    emails.push(v.email);
    const profile = await t.prisma.vendorProfile.findFirstOrThrow({
      where: { user: { email: v.email } },
    });
    userIds.push(profile.userId);
    return profile;
  }

  async function importBinding(slug: string, profile: { id: string; userId: string }) {
    const id = randomUUID();
    importIds.push(id);
    await t.prisma
      .$executeRaw`INSERT INTO catalog_import_vendors (id, batch_id, slug, user_id, vendor_profile_id)
      VALUES (${id}, ${batchId}, ${slug}, ${profile.userId}, ${profile.id})`;
  }

  async function staff(role: AdminRole) {
    const email = `${unique(`bind-${role.toLowerCase()}`)}@test.local`;
    const user = await t.prisma.user.create({
      data: {
        email,
        name: `Bind ${role}`,
        role: 'ADMIN',
        emailVerified: true,
        passwordHash: await hashPassword('password123'),
      },
    });
    userIds.push(user.id);
    await t.prisma.adminMember.create({ data: { userId: user.id, role } });
    return loginAs(t, email, 'password123');
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    // A pinned importer slug that is free in this database (never a real import row or placeholder user).
    let slug: string | undefined;
    for (const [candidate, email] of Object.entries(IMPORTER_PLACEHOLDER_EMAILS)) {
      const rows = await t.prisma.$queryRaw<{ n: bigint }[]>`SELECT
          (SELECT count(*) FROM catalog_import_vendors WHERE slug = ${candidate}) +
          (SELECT count(*) FROM users WHERE lower(email) = ${email}) AS n`;
      if (Number(rows[0]!.n) === 0) {
        slug = candidate;
        placeholder = email;
        break;
      }
    }
    if (!slug)
      throw new Error(
        'both pinned importer slugs exist in this database; run the bind-owner e2e on a database without them',
      );

    await t.prisma
      .$executeRaw`INSERT INTO catalog_import_batches (id, kind, status, profile, tool_commit, plan_sha256, upload_plan_sha256,
        manifests_sha256, registry_sha256, report_sha256, selection_sha256, counts)
      VALUES (${batchId}, 'SEED', 'APPLIED', 'e2e-bind-owner', 'e2e', ${sha}, ${sha}, ${sha}, ${sha}, ${sha}, ${sha}, '{}'::jsonb)`;

    const imported = await vendor('Imported');
    importedVendorId = imported.id;
    ownerId = imported.userId;
    await t.prisma.user.update({
      where: { id: ownerId },
      data: { email: placeholder, emailVerified: false },
    });
    await importBinding(slug, imported);

    // An importer-bound vendor whose owner is not a placeholder and was never bound here (a real owner).
    const unbound = await vendor('Unbound');
    unboundImporterVendorId = unbound.id;
    await importBinding(`e2e-${stamp}`, unbound);

    plainVendorId = (await vendor('Plain')).id;

    const taken = await t.prisma.user.create({
      data: { email: takenEmail, name: 'Taken', passwordHash: await hashPassword('password123') },
    });
    const deleted = await t.prisma.user.create({
      data: {
        email: deletedEmail,
        name: 'Deleted',
        passwordHash: await hashPassword('password123'),
        deletedAt: new Date(),
      },
    });
    userIds.push(taken.id, deleted.id);
  });

  afterAll(async () => {
    try {
      if (importIds.length)
        await t.prisma
          .$executeRaw`DELETE FROM catalog_import_vendors WHERE id = ANY(${importIds}::text[])`;
      await t.prisma.$executeRaw`DELETE FROM catalog_import_batches WHERE id = ${batchId}`;
      // Owners cascade their vendor profiles, tokens and admin memberships; the e2e admin's audit rows go in global teardown.
      await t.prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  it('refuses every admin role but SUPER_ADMIN', async () => {
    for (const role of [AdminRole.ANALYST, AdminRole.VENDOR_OPS, AdminRole.MODERATOR]) {
      const res = await bind(importedVendorId, ownerEmail, await staff(role));
      expect(res.status, role).toBe(403);
    }
    expect((await owner()).email).toBe(placeholder);
    expect(await bindAudits()).toEqual([]);
  });

  it('validates the address and the vendor id', async () => {
    await bind(importedVendorId, 'not-an-email').expect(400);
    await bind(importedVendorId, undefined).expect(400);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${importedVendorId}/bind-owner`)
      .set(bearer(admin))
      .send({ email: ownerEmail, userId: 'x' })
      .expect(400);
    await bind('not-a-uuid', ownerEmail).expect(400);
    await bind(randomUUID(), ownerEmail).expect(404);
  });

  it('refuses a vendor the importer did not create', async () => {
    const res = await bind(plainVendorId, ownerEmail).expect(409);
    expect(res.body.code).toBe('VENDOR_NOT_IMPORTED');
  });

  it('refuses an address of another account, case-insensitively and including soft-deleted accounts', async () => {
    for (const email of [
      takenEmail.toUpperCase(),
      `  ${deletedEmail.replace('deleted', 'DELETED')}  `,
    ]) {
      const res = await bind(importedVendorId, email).expect(409);
      expect(res.body.code).toBe('EMAIL_TAKEN');
    }
    expect((await owner()).email).toBe(placeholder);
    expect(await bindAudits()).toEqual([]);
  });

  it('refuses an importer-bound vendor that already has a real owner', async () => {
    const res = await bind(unboundImporterVendorId, ownerEmail).expect(409);
    expect(res.body.code).toBe('VENDOR_ALREADY_BOUND');
  });

  it('binds the placeholder owner: normalised e-mail, unverified, audited (masked), reset token committed with it', async () => {
    const res = await bind(importedVendorId, `  ${ownerEmail.toUpperCase()} `).expect(200);
    expect(res.body).toEqual({
      vendorId: importedVendorId,
      email: ownerEmail,
      emailVerified: false,
      rebind: false,
    });
    const user = await owner();
    expect(user.id).toBe(ownerId);
    expect(user).toMatchObject({ email: ownerEmail, emailVerified: false });
    const audits = await bindAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      targetType: 'vendor',
      metadata: {
        before: { email: maskEmail(placeholder) },
        after: { email: maskEmail(ownerEmail) },
        rebind: false,
      },
    });
    expect(JSON.stringify(audits[0]!.metadata)).not.toContain(ownerEmail);
    const tokens = await resetTokens();
    expect(tokens.filter((r) => r.usedAt === null)).toHaveLength(1);
  });

  it('allows a re-bind while the owner never completed the reset; the earlier link stops working', async () => {
    const before = (await resetTokens()).find((r) => r.usedAt === null)!;
    // A reset link mailed to the earlier address, created before the re-bind (its raw value is known here).
    const oldLink = randomBytes(32).toString('base64url');
    await t.prisma.userToken.create({
      data: {
        userId: ownerId,
        type: 'PASSWORD_RESET',
        tokenHash: sha256(oldLink),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });
    // Hold the outgoing mail until the old link has been tried, so no mail-side work can be what kills it.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const send = t.mail.send.bind(t.mail);
    t.mail.send = async (message) => {
      await gate;
      return send(message);
    };
    const mailed = t.mail.sent.length;
    let res!: Awaited<ReturnType<typeof bind>>;
    try {
      res = await bind(importedVendorId, secondEmail).expect(200);
      const dead = await resetPassword(oldLink).expect(400);
      expect(dead.body.code).toBe('TOKEN_INVALID');
      // The new link is already committed while its mail is still held.
      expect(t.mail.sent.length).toBe(mailed);
      expect((await resetTokens()).filter((r) => r.usedAt === null)).toHaveLength(1);
    } finally {
      release();
      t.mail.send = send;
    }
    for (let i = 0; i < 100 && t.mail.sent.length === mailed; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    const mail = t.mail.sent.slice(mailed).find((m) => m.to === secondEmail);
    expect(mail).toBeDefined();
    const link = decodeURIComponent(/reset-password\?token=([^\s&]+)/.exec(mail!.text)![1]!);
    const live = (await resetTokens()).filter((r) => r.usedAt === null);
    expect(live.map((r) => r.tokenHash)).toEqual([sha256(link)]);
    expect(res.body).toMatchObject({ email: secondEmail, emailVerified: false, rebind: true });
    expect((await owner()).email).toBe(secondEmail);
    const audits = await bindAudits();
    expect(audits).toHaveLength(2);
    expect(audits[1]!.metadata).toEqual({
      before: { email: maskEmail(ownerEmail) },
      after: { email: maskEmail(secondEmail) },
      rebind: true,
    });
    const tokens = await resetTokens();
    expect(tokens.find((r) => r.id === before.id)?.usedAt).not.toBeNull();
    expect(tokens.filter((r) => r.usedAt === null)).toHaveLength(1);
  });

  it('refuses once the owner verified the address (the reset sets emailVerified)', async () => {
    await t.prisma.user.update({ where: { id: ownerId }, data: { emailVerified: true } });
    const res = await bind(importedVendorId, `third-${stamp}@test.local`).expect(409);
    expect(res.body.code).toBe('VENDOR_ALREADY_BOUND');
    expect((await owner()).email).toBe(secondEmail);
    expect(await bindAudits()).toHaveLength(2);
  });
});
