import { Prisma } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { PUBLIC_WHERE } from './public-where';

/**
 * Typo tolerance for a search that found nothing: each word the catalogue does not know is replaced by the closest word of a
 * visible product name or category name. Measured on the seeded catalogue: trigram similarity alone ranks "kanat" (0.444) over
 * "kanepe" (0.400) for "kanape", so it is only the indexed prefilter and the edit distance decides.
 */
const MIN_SIMILARITY = 0.25;
const MIN_LENGTH = 4;
const MAX_WORDS = 5;
/** Quotes, `-word` and `or` are websearch operators; such a query is never rewritten. */
const OPERATORS = /"|(^|\s)-|(^|\s)or(\s|$)/i;

export const maxEdits = (length: number): number => (length < MIN_LENGTH ? 0 : length < 6 ? 1 : 2);

/** Edit distance where swapping two neighbouring letters counts once. */
export function editDistance(a: string, b: string): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, beforeLast[j - 2]! + 1);
      row.push(d);
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length]!;
}

export interface WordCandidate {
  /** As written in the catalogue. */
  word: string;
  /** `tr_fold(word)`. */
  folded: string;
  similarity: number;
  uses: number;
}

export function closestWord(folded: string, candidates: readonly WordCandidate[]): string | null {
  const [best] = candidates
    .map((c) => ({ ...c, edits: editDistance(folded, c.folded) }))
    .filter((c) => c.edits <= maxEdits(folded.length))
    .sort((a, b) => a.edits - b.edits || b.similarity - a.similarity || b.uses - a.uses || (a.folded < b.folded ? -1 : 1));
  return best ? best.word.toLocaleLowerCase('tr') : null;
}

/** Words of visible product and category names near `word`, among the products that match `where` (the request's filters). */
export function candidateWordsSql(word: string, where: Prisma.Sql): Prisma.Sql {
  const words = (name: Prisma.Sql) => Prisma.sql`regexp_split_to_table(${name}, '[^[:alnum:]]+') AS w`;
  return Prisma.sql`
    SELECT min(w) AS word, tr_fold(w) AS folded, similarity(tr_fold(w), tr_fold(${word}))::float8 AS similarity, count(*)::int AS uses
      FROM (
        SELECT ${words(Prisma.sql`p.name`)}
          FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
         WHERE ${where} AND tr_fold(p.name) %> tr_fold(${word})
        UNION ALL
        SELECT ${words(Prisma.sql`cat.name`)}
          FROM categories cat
         WHERE EXISTS (SELECT 1 FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id WHERE p.category_id = cat.id AND ${where})
      ) names
     WHERE similarity(tr_fold(w), tr_fold(${word})) >= ${MIN_SIMILARITY}
     GROUP BY tr_fold(w)`;
}

/**
 * The query with its unknown words corrected, or null when there is nothing safe to offer. `where` holds the request's filters
 * without the text condition. A word that any visible product matches is kept, so a correct word emptied by a filter stays.
 */
export async function correctQuery(prisma: PrismaService, query: string, where: Prisma.Sql): Promise<string | null> {
  if (OPERATORS.test(query)) return null;
  const words = query.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  if (words.length > MAX_WORDS) return null;
  let changed = false;
  for (const [i, word] of words.entries()) {
    if (word.length < MIN_LENGTH || /\p{N}/u.test(word)) continue;
    const [known] = await prisma.$queryRaw<{ known: boolean; folded: string }[]>(Prisma.sql`
      SELECT EXISTS (SELECT 1 FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
                      WHERE ${PUBLIC_WHERE} AND p."searchVector" @@ keyif_search_query(${word})) AS known,
             tr_fold(${word}) AS folded`);
    if (!known || known.known) continue;
    // `%>` is the operator the trigram index serves; its threshold is a setting, local to this transaction.
    const [, candidates] = await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('pg_trgm.word_similarity_threshold', ${String(MIN_SIMILARITY)}, true)`,
      prisma.$queryRaw<WordCandidate[]>(candidateWordsSql(word, where)),
    ]);
    const closest = closestWord(known.folded, candidates);
    if (!closest) return null;
    words[i] = closest;
    changed = true;
  }
  return changed ? words.join(' ') : null;
}
