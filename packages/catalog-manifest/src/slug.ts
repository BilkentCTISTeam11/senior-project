import { sha256 } from './identity';

/**
 * ASCII, lower case, at most 60 characters, then `-` and 8 hex of `sha256(productKey)` (seed spec §2.5). Lives here (not in
 * `seed-import.ts`) so the sibling slug of `variant-labels.ts` can use the very same function without pulling the embedded seed
 * data into the API/web bundle; `seed-import.ts` re-exports it.
 */
export function seedSlug(publicName: string, productKey: string): string {
  const base = publicName
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return `${base || 'product'}-${sha256(productKey).slice(0, 8)}`;
}
