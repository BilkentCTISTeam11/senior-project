import { ConflictException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { hashPassword } from '../auth/password';
import { VENDOR_PLATFORM_PLAN } from '../bootstrap/plans';
import { type Prisma } from '../generated/prisma/client';

/**
 * CV3-01b §3.3: the platform's own owner row for the Renoda line, fail-closed. The vendor is SUSPENDED, so every
 * existing public `APPROVED` check (in this code and in older code after a rollback) hides it and its products; the
 * few places that must see them are keyed on the `platform_vendors` binding row, never on the status. The ids are fixed
 * (uuid5 of `renoda:platform-vendor:CONFIG_LINE:{user,vendor}` in the RFC 4122 URL namespace), so a concurrent first
 * creation converges on one row. The address is under `.invalid` and the password is a random secret nobody holds; the
 * auth service additionally refuses sign-in, refresh and password reset for any account bound to a platform vendor.
 */
export const PLATFORM_LINE_OWNER = Object.freeze({
  userId: '599e2d9f-163e-58d7-9181-ca677bf2b403',
  vendorId: '186fb96a-720c-5213-bb10-b76255bbb527',
  email: 'platform-lines@renoda.invalid',
  name: 'Renoda Standart Seri',
  slug: 'renoda-standart-seri',
});

type Db = Prisma.TransactionClient;

/** True when the account owns or belongs to a platform vendor (it may never sign in or reset its password). */
export async function isPlatformAccount(db: Pick<Db, 'platformVendor'>, userId: string): Promise<boolean> {
  const bound = await db.platformVendor.count({
    where: { vendor: { OR: [{ userId }, { members: { some: { userId } } }] } },
  });
  return bound > 0;
}

/** True when the vendor is a platform vendor (its status and listings are managed through the config-line API only). */
export async function isPlatformVendor(db: Pick<Db, 'platformVendor'>, vendorId: string): Promise<boolean> {
  return (await db.platformVendor.count({ where: { vendorId } })) > 0;
}

export const PLATFORM_VENDOR_LOCKED = {
  code: 'PLATFORM_VENDOR_LOCKED',
  message: 'The platform line owner is managed by the system and cannot change status.',
} as const;

export const PLATFORM_PRODUCT_LOCKED = {
  code: 'PLATFORM_PRODUCT_LOCKED',
  message: 'Platform line products are authored through the configurable-line API.',
} as const;

/**
 * Lazily and idempotently ensures the CONFIG_LINE platform owner inside the caller's transaction. Two concurrent first
 * calls converge: the second waits on the advisory lock of the first and then reads its committed row. Refuses (409) when
 * the platform vendor plan (`vendor_free`) is missing (bootstrap not run) or when the fixed address or slug already belongs to someone
 * else. Returns the vendor id and whether this call created it.
 */
export async function ensurePlatformLineOwner(tx: Db): Promise<{ vendorId: string; created: boolean }> {
  const binding = () => tx.platformVendor.findUnique({ where: { purpose: 'CONFIG_LINE' }, select: { vendorId: true } });
  const existing = await binding();
  if (existing) return { vendorId: existing.vendorId, created: false };
  // First creation: serialise on a transaction-scoped advisory lock, then look again (READ COMMITTED: the statement sees
  // a concurrent creator's commit). Without it two first calls race on the users e-mail key, which ON CONFLICT (id)
  // does not arbitrate.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('keyif:platform-vendor:CONFIG_LINE'))`;
  const created = await binding();
  if (created) return { vendorId: created.vendorId, created: false };

  // P7 (D3): a platform vendor gets the platform plan, not the default one (that is the zero-listing application plan).
  const plan = await tx.planDefinition.findUnique({ where: { code: VENDOR_PLATFORM_PLAN }, select: { id: true } });
  if (!plan)
    throw new ConflictException({
      code: 'PLATFORM_OWNER_PLAN_MISSING',
      message: 'The platform vendor plan is missing; run the bootstrap before authoring platform lines.',
    });
  const o = PLATFORM_LINE_OWNER;
  const taken = await Promise.all([
    tx.user.findFirst({ where: { email: o.email, id: { not: o.userId } }, select: { id: true } }),
    tx.vendorProfile.findFirst({ where: { slug: o.slug, id: { not: o.vendorId } }, select: { id: true } }),
  ]);
  if (taken.some(Boolean))
    throw new ConflictException({
      code: 'PLATFORM_OWNER_CONFLICT',
      message: 'The platform owner address or store slug already belongs to another account.',
    });

  const passwordHash = await hashPassword(randomBytes(32).toString('hex'));
  await tx.$executeRaw`
    INSERT INTO users (id, email, password_hash, role, name, email_verified, status, status_reason, status_changed_at, updated_at)
    VALUES (${o.userId}, ${o.email}, ${passwordHash}, 'VENDOR_USER', ${o.name}, false, 'SUSPENDED', 'platform-owner', now(), now())
    ON CONFLICT (id) DO NOTHING`;
  await tx.$executeRaw`
    INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, status, contact_prefs, plan_id, decision_reason, decided_at, updated_at)
    VALUES (${o.vendorId}, ${o.userId}, ${o.name}, ${o.slug}, 'platform', 'SUSPENDED', '{"inquiry": false}'::jsonb, ${plan.id},
            'platform-owner', now(), now())
    ON CONFLICT (id) DO NOTHING`;
  const inserted = await tx.$executeRaw`
    INSERT INTO platform_vendors (vendor_id, purpose) VALUES (${o.vendorId}, 'CONFIG_LINE') ON CONFLICT DO NOTHING`;
  const row = await tx.platformVendor.findUnique({ where: { purpose: 'CONFIG_LINE' }, select: { vendorId: true } });
  if (!row) throw new Error('platform owner: the binding row is missing after creation');
  return { vendorId: row.vendorId, created: inserted === 1 };
}
