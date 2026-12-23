/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md section 4): the grouping key of an off-platform supplier's name for the
 * admin report, and the names the server refuses because they read as personal contact data.
 */

/** The column's limit in characters. */
export const SUPPLIER_KEY_MAX = 200;

/** Words of a company form, as they look after folding. Dropped from the end of a name only. */
const COMPANY_FORM = new Set(['as', 'ltd', 'sti', 'limited', 'sirketi', 'anonim', 'san', 'tic', 'sanayi', 'ticaret']);

/** The fixed order of the spec: the same name always gives the same key. Null when no letter or digit is left. */
export function supplierKey(name: string): string | null {
  const folded = name
    .normalize('NFKC')
    .replace(/[İI]/g, 'i')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .normalize('NFC')
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!folded) return null;
  const words = folded.split(' ');
  let end = words.length;
  while (end > 0) {
    const last = words[end - 1]!;
    if (COMPANY_FORM.has(last) || (last === 've' && end < words.length)) end -= 1;
    else if (last === 's' && words[end - 2] === 'a') end -= 2; // "a.ş."
    else break;
  }
  const key = end > 0 ? words.slice(0, end).join(' ') : folded;
  return [...key].slice(0, SUPPLIER_KEY_MAX).join('').trim();
}

/** An e-mail address, or 7 or more digits with only phone separators between them. */
export function looksPersonal(name: string): boolean {
  const text = name.normalize('NFKC');
  return /[^\s@]@[^\s@]/.test(text) || /(?:\d[\s().\-/]*){7}/.test(text);
}
