import type { CategoryNode } from '../catalog/categories.api';

/** Lower case without Turkish/diacritic marks, so "Kanepe", "KANEPE" and "kanepe" match, as do "ı" and "i". */
export function fold(text: string): string {
  return text
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

/** Levenshtein distance, stopping early once it exceeds `max` (returns max + 1 then). */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      rowMin = Math.min(rowMin, current[j]!);
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length]!;
}

export interface CategorySuggestion {
  slug: string;
  name: string;
  /** The top-level category a subcategory belongs to (shown as "Oturma › Kanepe"). */
  parent?: string;
  productCount: number;
}

/** Every category with products, subcategories carrying their parent's name. */
function flatten(tree: CategoryNode[]): CategorySuggestion[] {
  return tree
    .filter((c) => c.productCount > 0)
    .flatMap((top) => [
      { slug: top.slug, name: top.name, productCount: top.productCount },
      ...top.children
        .filter((c) => c.productCount > 0)
        .map((c) => ({
          slug: c.slug,
          name: c.name,
          parent: top.name,
          productCount: c.productCount,
        })),
    ]);
}

/**
 * Categories whose name contains what was typed (Turkish-insensitive). Names that start with it, or have a word
 * starting with it, come first; then the larger categories.
 */
export function matchCategories(
  query: string,
  tree: CategoryNode[],
  limit = 5,
): CategorySuggestion[] {
  const q = fold(query);
  if (q.length < 2) return [];
  const rank = (name: string) => {
    const n = fold(name);
    if (n.startsWith(q)) return 0;
    if (n.split(/[\s,&-]+/).some((word) => word.startsWith(q))) return 1;
    return n.includes(q) ? 2 : -1;
  };
  return flatten(tree)
    .map((c) => ({ c, r: rank(c.name) }))
    .filter(({ r }) => r >= 0)
    .sort((a, b) => a.r - b.r || b.c.productCount - a.c.productCount)
    .slice(0, limit)
    .map(({ c }) => c);
}

/**
 * "Bunu mu demek istediniz?": the category closest to a misspelt query ("kanape" → Kanepe, "avze" → Avize ve Sarkıt),
 * comparing each typed word with each word of the category names. Null when something already matches or nothing is
 * close enough (about one typo per four letters).
 */
export function didYouMean(query: string, tree: CategoryNode[]): CategorySuggestion | null {
  const words = fold(query)
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  if (words.length === 0 || matchCategories(query, tree, 1).length > 0) return null;
  let best: { c: CategorySuggestion; d: number } | null = null;
  for (const c of flatten(tree)) {
    const nameWords = fold(c.name)
      .split(/[\s,&-]+/)
      .filter(Boolean);
    for (const w of words) {
      const max = Math.max(1, Math.floor(w.length / 4));
      for (const nw of nameWords) {
        const d = editDistance(w, nw, max);
        if (
          d <= max &&
          (!best || d < best.d || (d === best.d && c.productCount > best.c.productCount))
        )
          best = { c, d };
      }
    }
  }
  return best?.c ?? null;
}
