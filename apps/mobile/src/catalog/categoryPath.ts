import type { Category } from '@keyif/api-client';

/** The categories from a root down to `slug` (inclusive); empty when it is not in the tree. */
export function categoryPath(categories: readonly Category[], slug: string | undefined): Category[] {
  for (const category of categories) {
    if (category.slug === slug) return [category];
    const below = categoryPath(category.children, slug);
    if (below.length) return [category, ...below];
  }
  return [];
}
