import { Prisma } from '../generated/prisma/client';
import type { Surface } from './surface';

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

/**
 * S4-01 (docs/tasks/S4-01-demo-vendor.md): Renoda's own demo store for the landing shots. Hidden in production like a seed
 * demo vendor, but its team may sign in on the `partner` surface (and only there).
 */
export const PANEL_DEMO_VENDOR_SLUGS: readonly string[] = Object.freeze(['renoda-ornek-magaza']);
/** The invented customers of the panel demo store's sample inquiries; in production they never get a token. */
export const PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX = '@ornek.renoda.invalid';

export const isPanelDemoVendorSlug = (slug: string): boolean => PANEL_DEMO_VENDOR_SLUGS.includes(slug);

export const isPanelDemoCustomerEmail = (email: string): boolean =>
  email.trim().toLowerCase().endsWith(PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX);

/** True in production (`NODE_ENV=production`, what the API image sets): demo vendors are refused. */
export const demoVendorsBlocked = (nodeEnv: string | undefined = process.env.NODE_ENV): boolean => nodeEnv === 'production';

export const isDemoVendorEmail = (email: string): boolean => email.trim().toLowerCase().endsWith(DEMO_VENDOR_EMAIL_SUFFIX);

export const isDemoVendorSlug = (slug: string): boolean => DEMO_VENDOR_SLUGS.includes(slug);

/** Every store slug the production catalogue hides: the seed demo vendors and the panel demo store (S4-01 §1a). */
const HIDDEN_DEMO_VENDOR_SLUGS: readonly string[] = Object.freeze([...DEMO_VENDOR_SLUGS, ...PANEL_DEMO_VENDOR_SLUGS]);

/** A seed demo slug or a panel demo slug: the store is left out of every public answer in production. */
export const isHiddenDemoVendorSlug = (slug: string): boolean => HIDDEN_DEMO_VENDOR_SLUGS.includes(slug);

/** Prisma `VendorProfileWhereInput` arm that leaves demo vendors (seed and panel) out (empty outside production). */
export function notDemoVendorInput(blocked = demoVendorsBlocked()): Prisma.VendorProfileWhereInput {
  if (!blocked) return {};
  return {
    NOT: [{ slug: { in: [...HIDDEN_DEMO_VENDOR_SLUGS] } }, { user: { email: { endsWith: DEMO_VENDOR_EMAIL_SUFFIX } } }],
  };
}

/** The same rule as SQL over a `vendor_profiles` alias (`AND …`, or empty outside production). Aliases are fixed identifiers. */
export function notDemoVendorSql(vendorAlias: string, blocked = demoVendorsBlocked()): Prisma.Sql {
  if (!blocked) return Prisma.empty;
  const v = Prisma.raw(vendorAlias);
  return Prisma.sql` AND ${v}.slug <> ALL(${[...HIDDEN_DEMO_VENDOR_SLUGS]}::text[]) AND NOT EXISTS (SELECT 1 FROM users du WHERE du.id = ${v}.user_id AND lower(du.email) LIKE ${'%' + DEMO_VENDOR_EMAIL_SUFFIX})`;
}

/**
 * Whether the account or vendor team may hold a session. Outside production always true. In production (S4-01 §1b):
 *
 * | account                                                                   | result                         |
 * | ------------------------------------------------------------------------- | ------------------------------ |
 * | e-mail on the seed demo domain or {@link PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX} | false                          |
 * | vendor slug or owner e-mail of a seed demo vendor                          | false                          |
 * | vendor slug is a panel demo slug                                           | `strictSurface === 'partner'`  |
 * | anything else                                                              | true                           |
 *
 * `strictSurface` is the strict reading of `X-Renoda-Surface` (`strictSurfaceFromHeader`, common/surface.ts); a missing or unknown header
 * (`null`), `all`, `consumer`, `app` and `admin` all refuse the panel demo store. Only Caddy's host map produces `partner`.
 */
export function mayUseDemoGatedAccount(
  account: { email: string; vendorSlug?: string | null; vendorOwnerEmail?: string | null },
  blocked = demoVendorsBlocked(),
  strictSurface: Surface | null = null,
): boolean {
  if (!blocked) return true;
  if (isDemoVendorEmail(account.email) || isPanelDemoCustomerEmail(account.email)) return false;
  if (account.vendorSlug && isDemoVendorSlug(account.vendorSlug)) return false;
  if (account.vendorOwnerEmail && isDemoVendorEmail(account.vendorOwnerEmail)) return false;
  if (account.vendorSlug && isPanelDemoVendorSlug(account.vendorSlug)) return strictSurface === 'partner';
  return true;
}
