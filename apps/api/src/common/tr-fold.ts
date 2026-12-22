import { Prisma } from '../generated/prisma/client';

/**
 * Case-insensitive search that is correct for Turkish. The databases use the `C.UTF-8` collation, where `lower('I')` is
 * `i` (not `ı`) and `ILIKE 'ÇINAR'` misses "Çınar". Both sides are folded the same way: the Turkish letters are mapped to
 * one lower-case form first (I, İ and ı all become i), then lower() / toLowerCase() handles the rest.
 */
const FROM = 'ÇĞİIÖŞÜı';
const TO = 'çğiiöşüi';
const MAP: Record<string, string> = Object.fromEntries([...FROM].map((c, i) => [c, TO[i]!]));

export function trFold(value: string): string {
  return value.replace(/[ÇĞİIÖŞÜı]/g, (c) => MAP[c]!).toLowerCase();
}

/** The SQL twin of `trFold` for a column or expression. */
export function trFoldSql(expr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`lower(translate(${expr}, ${FROM}, ${TO}))`;
}

/** A `LIKE` pattern matching `needle` anywhere, folded and with LIKE wildcards escaped (use with `ESCAPE '\\'`). */
export function trFoldContains(needle: string): string {
  return `%${trFold(needle).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
