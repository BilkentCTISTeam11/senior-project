import { Prisma } from '../generated/prisma/client';

/**
 * The public visibility predicate over `products` + `vendor_profiles` as SQL. A product an admin took down (A11) is hidden
 * everywhere public, whatever its own status is. `publicWhere` exists for sub-selects that need other aliases than `p`/`v`
 * (family visibility, CV2-05v-2); the aliases are fixed identifiers, never user input.
 */
export function publicWhere(product: 'p' | 'p2' | 'p3', vendor: 'v' | 'v2' | 'v3'): Prisma.Sql {
  const p = Prisma.raw(product);
  const v = Prisma.raw(vendor);
  return Prisma.sql`${p}.status = 'ACTIVE' AND ${p}.deleted_at IS NULL AND ${p}.taken_down_at IS NULL AND ${v}.status = 'APPROVED'`;
}

export const PUBLIC_WHERE = publicWhere('p', 'v');

/** The same predicate as a Prisma where input (relation filters). */
export const PUBLIC_PRODUCT_INPUT = { status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' } } as const satisfies Prisma.ProductWhereInput;
