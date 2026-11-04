/**
 * CV2-17 §3: the one Turkish-safe slug fold shared by the catalogue importer (`seedSlug`), the API (product, vendor-import, vendor
 * profile and category slugs) and the slug refold. Zero imports on purpose: the API loads this subpath without any catalogue data.
 */

/**
 * ASCII fold: ı→i and İ→I before NFKD (NFKD has no decomposition for ı, so it would survive and become a separator), strip the
 * combining marks NFKD splits off (ş ç ğ ü ö â î û, a decomposed i̇), then a locale-free lower case. The ı replace is repeated after
 * `normalize`: NFKD of a compatibility character can yield a fresh ı. Letters with no decomposition other than ı (ø æ ß ł đ œ þ) are
 * left alone here and become separators in `slugBase` — a documented limit (CV2-17 §3).
 */
export function trFold(input: string): string {
  return input
    .replace(/İ/g, 'I')
    .replace(/ı/g, 'i')
    .normalize('NFKD')
    .replace(/ı/g, 'i')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

/** `[a-z0-9-]` slug base: fold, every other run → `-`, trim, cut at `max`, trim again. `''` when nothing is left. */
export function slugBase(input: string, max: number): string {
  return trFold(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}
