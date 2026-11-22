/** Shared class strings for the assistant cards; palette tokens only (see AI-25 section 11). */
const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';
export const ctaPrimary = `inline-flex h-11 items-center justify-center gap-2 rounded-full bg-emerald-500 px-4 text-sm font-semibold text-white transition-[background-color,color,scale] duration-100 active:scale-[.97] motion-reduce:active:scale-100 hover:bg-emerald-600 ${focusRing}`;
export const ctaSecondary = `inline-flex h-11 items-center justify-center gap-2 rounded-full border border-ink-300 bg-white px-4 text-sm font-semibold text-ink-900 transition-[background-color,color,scale] duration-100 active:scale-[.97] motion-reduce:active:scale-100 hover:bg-ink-100 ${focusRing}`;
/** Text button for a card's secondary action (Undo, continue): the filled ctaPrimary stays the single committing action. */
export const ctaText = `inline-flex h-11 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-semibold text-emerald-700 transition-[background-color,scale] duration-100 hover:bg-emerald-100 active:scale-[.97] motion-reduce:active:scale-100 ${focusRing}`;
export const cardShell = 'rounded-xl border border-ink-200 bg-ink-50 p-4 text-sm';
export const cardChip = 'flex size-9 shrink-0 items-center justify-center rounded-lg';
/** Same check as the product carousel: only same-origin paths and http(s) URLs become images. */
export const safeImage = (value: string | null | undefined): value is string =>
  typeof value === 'string' && /^(https?:\/\/|\/[^/])/.test(value);
