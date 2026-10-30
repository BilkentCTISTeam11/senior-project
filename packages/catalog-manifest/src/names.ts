import type { CatalogRecord } from './schema';
/** One Unicode whole-word matcher for both admission and stripping (e.g. "riveted" is not Rivet). */
const BRAND_TOKENS =
  /(?<![\p{L}\p{N}_])(?:(?:marque|marca|marchio|marke)\s+amazon|amazon(?:\s*basics|\s+brand|\s+marke)?|rivet|stone\s*&\s*beam|solimo|ravenna\s+home|movian)(?![\p{L}\p{N}_])/giu;
/** The value with every brand token replaced by a space (whitespace is not collapsed; callers tokenise). */
export function stripBrandTokens(value: string): string {
  return value.replace(BRAND_TOKENS, ' ');
}
export function hasBrandToken(value: string): boolean {
  return value.search(BRAND_TOKENS) !== -1;
}
function tidy(value: string): string {
  return value
    .replace(/(?:\s*[,;:|–—-]\s*){2,}/gu, ' - ')
    .replace(/\s+([,;:])/gu, '$1')
    .replace(/\s+/gu, ' ')
    .replace(/^[\s,;:|–—-]+|[\s,;:|–—-]+$/gu, '')
    .trim();
}
export function derivePublicName(
  record: Pick<CatalogRecord, 'nameTr' | 'source' | 'privateSourceName'> &
    Partial<Pick<CatalogRecord, 'publicNameOverride'>>,
): string {
  // Explicit Turkish copy is never debranded: the gate must block a branded provided name.
  if (record.nameTr !== undefined) return tidy(record.nameTr);
  // CV2-05f: a reviewed display name (pinned `public-name-overrides.json`) replaces the derived one; `privateSourceName` stays the true source title.
  if (record.publicNameOverride !== undefined) return tidy(record.publicNameOverride);
  const sourceName =
    record.source === 'abo'
      ? record.privateSourceName
      : record.privateSourceName.replace(/[-_]+/g, ' ');
  const debranded = tidy(sourceName.replace(BRAND_TOKENS, ' '));
  return record.source === 'abo'
    ? debranded
    : debranded.replace(
        /(^|\s)(\p{L})/gu,
        (_match, space: string, letter: string) => space + letter.toUpperCase(),
      );
}
