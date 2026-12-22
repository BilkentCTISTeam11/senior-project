import { Prisma } from '../generated/prisma/client';
import { demoVendorsBlocked, notDemoVendorInput, notDemoVendorSql } from '../common/demo-vendors';

/**
 * The public visibility predicate over `products` + `vendor_profiles` as SQL. A product an admin took down (A11) is hidden
 * everywhere public, whatever its own status is. `publicWhere` exists for sub-selects that need other aliases than `p`/`v`
 * (family visibility, CV2-05v-2); the aliases are fixed identifiers, never user input. In production the development
 * seed's demo vendors are never public either (common/demo-vendors.ts). S5: neither is a test listing (`products.is_test_listing`)
 * nor any product of a test vendor (`vendor_profiles.is_test`); both are data flags, the rows stay for admins and vendors.
 */
export function publicWhere(
  product: 'p' | 'p2' | 'p3',
  vendor: 'v' | 'v2' | 'v3',
  blockDemo = demoVendorsBlocked(),
): Prisma.Sql {
  const p = Prisma.raw(product);
  const v = Prisma.raw(vendor);
  return Prisma.sql`${p}.status = 'ACTIVE' AND ${p}.deleted_at IS NULL AND ${p}.taken_down_at IS NULL AND ${v}.status = 'APPROVED' AND ${p}.is_test_listing = false AND ${v}.is_test = false${notDemoVendorSql(vendor, blockDemo)}`;
}

export const PUBLIC_WHERE = publicWhere('p', 'v');

/** A vendor whose store is public: approved and, in production, not a demo vendor. */
export function publicVendorInput(blockDemo = demoVendorsBlocked()) {
  return { status: 'APPROVED', isTest: false, ...notDemoVendorInput(blockDemo) } as const satisfies Prisma.VendorProfileWhereInput;
}

export const PUBLIC_VENDOR_INPUT = publicVendorInput();

/** The same predicate as a Prisma where input (relation filters). */
export function publicProductInput(blockDemo = demoVendorsBlocked()) {
  return {
    status: 'ACTIVE',
    deletedAt: null,
    takenDownAt: null,
    isTestListing: false,
    vendor: publicVendorInput(blockDemo),
  } as const satisfies Prisma.ProductWhereInput;
}

export const PUBLIC_PRODUCT_INPUT = publicProductInput();
