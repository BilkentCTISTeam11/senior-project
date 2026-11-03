import { displayText } from '../candidate-query.service';
import { categoryNameTr } from './vocabulary';

/**
 * Contact-like text a vendor (or a model) could use to smuggle a promotion or a way around the marketplace into a prompt or
 * onto a user's screen: e-mails, URLs, bare domains, @handles and phone-like digit runs.
 */
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
const URL_SCHEME = /\b(?:https?|ftp):\/\/\S+/gi;
const WWW = /\bwww\.\S+/gi;
const DOMAIN = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|tr|io|co|info|biz|app|shop|store|me|xyz|online|site|dev|link)\b(?:\/\S*)?/gi;
const HANDLE = /(^|[\s(])@[\p{L}\p{N}_.]{2,}/gu;
const PHONE_RUN = /\+?\d[\d\s().-]*\d/g;

const digits = (run: string): number => run.replace(/\D/g, '').length;
const phoneRuns = (text: string): string[] => (text.match(PHONE_RUN) ?? []).filter((run) => digits(run) >= 7);

/** True when `text` contains anything contact-like. `phoneText` (default `text`) is the text the phone-run check reads. */
function contactLike(text: string, phoneText: string): boolean {
  return [EMAIL, URL_SCHEME, WWW, DOMAIN, HANDLE].some((re) => { re.lastIndex = 0; return re.test(text); }) || phoneRuns(phoneText).length > 0;
}

/** True when `text` contains anything contact-like. */
export function hasContactLike(text: string): boolean {
  return contactLike(text, text);
}

/** Removes contact-like substrings (vendor product names that go into a prompt). Never throws, never returns undefined. */
export function stripContactLike(text: string): string {
  let out = text.replace(EMAIL, ' ').replace(URL_SCHEME, ' ').replace(WWW, ' ').replace(DOMAIN, ' ').replace(HANDLE, '$1 ');
  out = out.replace(PHONE_RUN, (run) => (digits(run) >= 7 ? ' ' : run));
  return out.replace(/\s+/g, ' ').trim();
}

/** Counter only (never the text), read by tests and by an operator log line. */
export const sanitizeStats = { notesDropped: 0, unmetDropped: 0, designerNotesDropped: 0 };

/**
 * AI-15 designer notes may carry lengths (cm, m) and percentages, but never money, ids or the prompt's aliases: a currency word or
 * sign next to a number (or a thousands-grouped number, how prices are written), a UUID or long hex run, the item/opening/slot
 * aliases (a1, o2, s3, c1, v2, e4, p1), zone ids, numbered walls and enum codes (COOL_WHITE).
 */
// AI-16 F1: a currency word may carry a Turkish suffix (liralık, dolarlık, euro'luk, türk lirası); a code (tl, ytl, try, usd, eur)
// must not run on into a letter (`\b` is ASCII-only, so "TLlik"/"tl'ık" needed `(?!\p{L})`); a code may also come first ("TL 500").
// `try` is not taken as a prefix: "Try 2 lamps" is plain English.
const CURRENCY = new RegExp(
  [
    '(?:[₺$€£]\\s*\\d)',
    '(?:\\d[\\d.,\\s]*\\s*(?:₺|\\$|€|£|(?:y?tl|try|usd|eur)(?!\\p{L})|(?:lira|dolar|euro|avro)\\p{L}*|türk\\s+liras\\p{L}*))',
    '(?:(?<!\\p{L})(?:y?tl|usd|eur)\\s*\\d)',
  ].join('|'),
  'iu',
);
const GROUPED_NUMBER = /\b\d{1,3}(?:[.,]\d{3})+\b/u;
const UUID_OR_HEX = /\b[0-9a-f]{8}-[0-9a-f]{4}-|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/iu;
const ALIAS = /(?<![\p{L}\p{N}])[aocsvep]\d{1,2}(?![\p{L}\p{N}])/iu;
const ZONE_ID = /\bz-(?:left|right|top|bottom|nw|ne|sw|se|centre)\b/iu;
const WALL_NUMBER = /\b(?:wall|duvar)\s*(?:#|no\.?\s*)?\d+(?![\d.,]*\s*(?:cm|mm|m)\b)/iu;
/** A prompt enum leaking into the text (`COOL_WHITE`, `FULL_ROOM`): capitals joined by underscores. Case-sensitive on purpose. */
const ENUM_CODE = /\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/u;
const NOTE_FORBIDDEN = [GROUPED_NUMBER, UUID_OR_HEX, ALIAS, ZONE_ID, WALL_NUMBER, ENUM_CODE];
/**
 * A number or a number range followed by a unit (AI-16 F2). Case-insensitive, so "2700k" and "60 w" count too. Review fix 2: it
 * never starts after a digit, letter, separator or dash, and each side holds at most five digits, so the tail of a dashed phone
 * number ("0532-123-4567 m", "0532-1234567 K") is never removed and the phone check still sees it.
 */
const MEASURE_NUMBER = String.raw`\d(?:[.,]?\d){0,4}`;
const MEASURE = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,\-–])${MEASURE_NUMBER}(?:\s*[-–]\s*${MEASURE_NUMBER})?\s*(?:K|cm|mm|m²|m2|m|%|lm|lux|W)(?![\p{L}\p{N}])`,
  'giu',
);
/** An E14/E27 lamp base, only when a socket word follows (review item 16): "E27 duylu", "E14 ampul". */
const LAMP_BASE = /(?<![\p{L}\p{N}])e(?:14|27)\s+(?:duy|duylu|ampul|soket|lamba)\p{L}*/giu;

/** Cuts `text` to `max` code points at the last word boundary and marks the cut with an ellipsis. */
export function clampAtWord(text: string, max: number): string {
  const points = Array.from(text);
  if (points.length <= max) return text;
  const head = points.slice(0, max - 1).join('');
  const cut = head.lastIndexOf(' ');
  return `${(cut >= max / 2 ? head.slice(0, cut) : head).replace(/[\s,;:.-]+$/u, '')}…`;
}

/**
 * A model-written designer note for the user's screen: normalised; contact-like text, currency amounts, ids and aliases drop it (null,
 * counted in `designerNotesDropped`, never logged); an over-long note is cut at a word (truncate, never reject).
 */
export function designerNoteText(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = displayText(value, max * 4);
  if (clean === '') return null;
  // AI-16 F2: measures ("2700-3000 K", "2.700 K", "60 W") and lamp bases ("E27 duylu") are removed before the phone, grouped-
  // number and alias checks read the text, so a colour temperature is not mistaken for a phone number, a price or an alias. The
  // currency check still reads the whole note.
  const probe = clean.replace(MEASURE, ' ').replace(LAMP_BASE, ' ');
  // Review fix 2: the currency check reads the Turkish lower case ("500 LİRA": `İ` has no simple case fold under the `i` flag).
  if (contactLike(clean, probe) || CURRENCY.test(clean.toLocaleLowerCase('tr-TR')) || NOTE_FORBIDDEN.some((re) => re.test(probe))) {
    sanitizeStats.designerNotesDropped += 1;
    return null;
  }
  return clampAtWord(clean, max);
}

/**
 * A short model-written note the user may see: normalised, clamped and refused (null) when it holds anything contact-like or
 * ends up empty. The closed `reason` enum is shown regardless.
 */
export function safeNote(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = displayText(value, max);
  if (text === '' || hasContactLike(text)) {
    if (text !== '') sanitizeStats.notesDropped += 1;
    return null;
  }
  return text;
}

/** A vendor-authored name for a prompt: control/format characters gone, clamped, contact-like text removed. */
export const promptText = (value: string, max: number): string => displayText(stripContactLike(displayText(value, max * 2)), max);

/** AI-07 E6e: at most this many `unmet` wishes are shown (server clamp; the brief schema has no array bound, review M4). */
export const MAX_UNMET = 5;
export const UNMET_MAX_CHARS = 60;
/** Letters, digits, spaces and a few punctuation marks; starts with a letter or digit. No `<`, `>`, quotes, `:` or `@`. */
const UNMET_TEXT = /^[\p{L}\p{N}][\p{L}\p{N} ,.'()&/-]{0,59}$/u;
const fold = (text: string): string => text.normalize('NFKC').toLocaleLowerCase('tr-TR');

/**
 * The brief's `unmet` wishes as display text: each entry normalised and clamped (`displayText`, contact-like text refused), then kept
 * only when it passes a plain-text allowlist, is not a case-insensitive duplicate and does not name a category the brief planned
 * after all (the model contradicting itself); the first five remain. Drops are counted, never logged. The result is shown to
 * the user and stored in the receipt; it never enters a later prompt.
 */
export function unmetOf(brief: { unmet?: readonly string[] } | null, plannedCategories: Iterable<string>): string[] {
  const planned = new Set([...plannedCategories].flatMap((slug) => [fold(slug), fold(categoryNameTr(slug))]));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of brief?.unmet ?? []) {
    // `displayText` + the contact check directly (not `safeNote`), so a dropped entry is counted once, in `unmetDropped` only.
    const clean = typeof raw === 'string' ? displayText(raw, UNMET_MAX_CHARS) : '';
    const text = clean === '' || hasContactLike(clean) ? null : clean;
    const key = text === null ? '' : fold(text);
    if (text === null || !UNMET_TEXT.test(text) || seen.has(key) || planned.has(key)) {
      if (typeof raw === 'string' && raw.trim() !== '') sanitizeStats.unmetDropped += 1;
      continue;
    }
    seen.add(key);
    out.push(text);
  }
  return out.slice(0, MAX_UNMET);
}
