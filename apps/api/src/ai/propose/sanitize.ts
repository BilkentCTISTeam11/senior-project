import { displayText } from '../candidate-query.service';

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
export const sanitizeStats = { notesDropped: 0 };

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
