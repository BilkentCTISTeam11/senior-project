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

/** True when `text` contains anything contact-like. */
export function hasContactLike(text: string): boolean {
  return [EMAIL, URL_SCHEME, WWW, DOMAIN, HANDLE].some((re) => { re.lastIndex = 0; return re.test(text); }) || phoneRuns(text).length > 0;
}

/** Removes contact-like substrings (vendor product names that go into a prompt). Never throws, never returns undefined. */
export function stripContactLike(text: string): string {
  let out = text.replace(EMAIL, ' ').replace(URL_SCHEME, ' ').replace(WWW, ' ').replace(DOMAIN, ' ').replace(HANDLE, '$1 ');
  out = out.replace(PHONE_RUN, (run) => (digits(run) >= 7 ? ' ' : run));
  return out.replace(/\s+/g, ' ').trim();
}

/** Counter only (never the text), read by tests and by an operator log line. */
export const sanitizeStats = { notesDropped: 0, unmetDropped: 0 };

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
