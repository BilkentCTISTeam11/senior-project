import { sha256 } from './identity';
import { slugBase } from './tr-fold';

/**
 * ASCII, lower case, at most 60 characters, then `-` and 8 hex of `sha256(productKey)` (seed spec §2.5). Lives here (not in
 * `seed-import.ts`) so the sibling slug of `variant-labels.ts` can use the very same function without pulling the embedded seed
 * data into the API/web bundle; `seed-import.ts` re-exports it.
 *
 * CV2-17: the base is the shared Turkish fold (`slugBase`), so the dotless ı becomes i (before, NFKD left it alone and it became a
 * separator: "Altıgen" → `alt-gen`). For every name without ı the bytes are unchanged, so the 267 pinned seed slugs, the object slugs
 * and the family sibling slugs are byte-identical (asserted in `tr-fold.test.ts`).
 */
export function seedSlug(publicName: string, productKey: string): string {
  return `${slugBase(publicName, 60) || 'product'}-${sha256(productKey).slice(0, 8)}`;
}
