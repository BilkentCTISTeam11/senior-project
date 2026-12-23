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
    .replace(/[™℠]/g, '') // before NFKC, which would write them out as the letters TM and SM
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

/**
 * An e-mail address (also written with spaces around the @), or 7 or more digits with no letter between them, whatever separates
 * them. "7/24" and one or two years ("1923-2023") are ordinary parts of a company name and do not count.
 */
export function looksPersonal(name: string): boolean {
  const text = name.normalize('NFKC');
  if (/[^\s@]@[^\s@]/.test(text) || /[^\s@]\s*@\s*[\p{L}\p{N}-]+\s*\.\s*\p{L}{2}/u.test(text)) return true;
  return text.split(/\p{L}+/u).some((part) => {
    const numbers = part.replace(/(?<!\d)(?:7\s*\/\s*24|24\s*\/\s*7)(?!\d)/, ' ').match(/\p{Nd}+/gu) ?? [];
    if (numbers.length <= 2 && numbers.every((n) => /^(?:19|20)\d\d$/.test(n))) return false;
    return numbers.join('').length >= 7;
  });
}
