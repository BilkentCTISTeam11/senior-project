import { z } from 'zod';
import type { CategoryRoles } from './schema';

/** Leaves of the canonical tree; the role table must cover exactly these slugs. */
export function canonicalLeaves(categories: unknown, roles: CategoryRoles): string[] {
  const rows = z
    .object({
      categories: z.array(z.object({ slug: z.string(), parentSlug: z.string().nullable() })),
    })
    .parse(categories).categories;
  const parents = new Set(rows.flatMap((c) => (c.parentSlug ? [c.parentSlug] : [])));
  const leaves = rows.filter((c) => !parents.has(c.slug)).map((c) => c.slug);
  if (
    leaves.some((slug) => !Object.hasOwn(roles, slug)) ||
    Object.keys(roles).some((slug) => !leaves.includes(slug))
  )
    throw new Error('category_role_keys_mismatch');
  return leaves;
}
