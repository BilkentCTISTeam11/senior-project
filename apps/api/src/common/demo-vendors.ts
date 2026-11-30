import { Prisma } from '../generated/prisma/client';

/**
 * The development seed's demo vendors (`seed/catalog.json`: Lâl Ev, Mera Form, Odak Nesne). Owner decision 2026-11-30:
 * they must never be usable or visible in production. A database copied from development, or an accidental seed run,
 * could still hold them, so production refuses them in code: their accounts get no token, their vendor panel is closed
 * and their stores and products are left out of every public catalogue, search and discover answer. Development and
 * test (and CI, which runs NODE_ENV=test) are unchanged.
 *
 * A demo vendor is one with a seed slug, or whose owner account is on the seed's `vendor.keyif.local` domain. The admin
 * default `admin@keyif.local` is NOT on that domain and is never matched.
 */
export const DEMO_VENDOR_SLUGS: readonly string[] = Object.freeze(['lal-ev', 'mera-form', 'odak-nesne']);
export const DEMO_VENDOR_EMAIL_SUFFIX = '@vendor.keyif.local';

/** True in production (`NODE_ENV=production`, what the API image sets): demo vendors are refused. */
export const demoVendorsBlocked = (nodeEnv: string | undefined = process.env.NODE_ENV): boolean => nodeEnv === 'production';

export const isDemoVendorEmail = (email: string): boolean => email.trim().toLowerCase().endsWith(DEMO_VENDOR_EMAIL_SUFFIX);

export const isDemoVendorSlug = (slug: string): boolean => DEMO_VENDOR_SLUGS.includes(slug);

/** Prisma `VendorProfileWhereInput` arm that leaves demo vendors out (empty outside production). */
export function notDemoVendorInput(blocked = demoVendorsBlocked()): Prisma.VendorProfileWhereInput {
  if (!blocked) return {};
  return {
    NOT: [{ slug: { in: [...DEMO_VENDOR_SLUGS] } }, { user: { email: { endsWith: DEMO_VENDOR_EMAIL_SUFFIX } } }],
  };
}

/** The same rule as SQL over a `vendor_profiles` alias (`AND …`, or empty outside production). Aliases are fixed identifiers. */
export function notDemoVendorSql(vendorAlias: string, blocked = demoVendorsBlocked()): Prisma.Sql {
  if (!blocked) return Prisma.empty;
  const v = Prisma.raw(vendorAlias);
  return Prisma.sql` AND ${v}.slug <> ALL(${[...DEMO_VENDOR_SLUGS]}::text[]) AND NOT EXISTS (SELECT 1 FROM users du WHERE du.id = ${v}.user_id AND lower(du.email) LIKE ${'%' + DEMO_VENDOR_EMAIL_SUFFIX})`;
}

/** Whether the account or vendor team may hold a session (false only for demo vendors in production). */
export function mayUseDemoGatedAccount(
  account: { email: string; vendorSlug?: string | null; vendorOwnerEmail?: string | null },
  blocked = demoVendorsBlocked(),
): boolean {
  if (!blocked) return true;
  if (isDemoVendorEmail(account.email)) return false;
  if (account.vendorSlug && isDemoVendorSlug(account.vendorSlug)) return false;
  if (account.vendorOwnerEmail && isDemoVendorEmail(account.vendorOwnerEmail)) return false;
  return true;
}
