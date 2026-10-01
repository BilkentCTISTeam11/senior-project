export interface ParsedCsv {
  headers: string[];
  rows: string[][];
  delimiter: string;
}

const DELIMITERS = [',', ';', '\t'];
const QUOTE = '"';

/** Picks the delimiter that splits the header line into the most columns (Turkish Excel exports use `;`). */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  let best = ',';
  let bestCount = 0;
  for (const d of DELIMITERS) {
    let count = 0;
    let quoted = false;
    for (const ch of firstLine) {
      if (ch === QUOTE) quoted = !quoted;
      else if (ch === d && !quoted) count++;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Minimal RFC 4180 reader: quoted fields, doubled quotes, CRLF/LF, BOM, blank lines skipped.
 * Throws when a quoted field is never closed.
 */
export function parseCsv(input: string): ParsedCsv {
  const text = input.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(text);
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  let i = 0;
  const endField = () => {
    record.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    if (record.some((f) => f.trim() !== '')) records.push(record);
    record = [];
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === QUOTE) {
        if (text[i + 1] === QUOTE) {
          field += QUOTE;
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === QUOTE && field === '') {
      quoted = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === '\n') {
      endRecord();
    } else if (ch === '\r') {
      if (text[i + 1] !== '\n') endRecord();
    } else {
      field += ch;
    }
    i++;
  }
  if (quoted) throw new Error('UNTERMINATED_QUOTE');
  if (field !== '' || record.length > 0) endRecord();

  const [headers = [], ...rows] = records;
  return { headers: headers.map((h) => h.trim()), rows, delimiter };
}

/** Lower-cases with Turkish rules and strips accents and punctuation, for header and category matching. */
export function normalizeKey(value: string): string {
  return value
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ç/g, 'c')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Accepts `1.234,50`, `1234.5`, `42.900` (dots grouping thousands, Turkish style) and `₺1.234,50`.
 * A dotted number whose groups all have three digits is read as thousands, so `1.250` is 1250; returns NaN otherwise.
 */
export function parseNumber(value: string): number {
  const cleaned = value.replace(/[₺\s]|TL|TRY/gi, '');
  if (cleaned === '') return NaN;
  let normalised = cleaned;
  if (cleaned.includes(',')) normalised = cleaned.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) normalised = cleaned.replace(/\./g, '');
  return /^-?\d+(\.\d+)?$/.test(normalised) ? Number(normalised) : NaN;
}
