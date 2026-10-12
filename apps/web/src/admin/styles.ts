/**
 * Figma admin button styles on top of <Button>: the console's primary action is copper (`color/bg/admin`),
 * secondary is the outlined white button, destructive is danger red. 40 px high, 10 px radius.
 */
export const adminButton = {
  primary: 'h-10 rounded-[10px] bg-copper-500 px-4 text-sm text-white hover:bg-copper-600 disabled:bg-ink-300',
  secondary: 'h-10 rounded-[10px] px-4 text-sm',
  danger: 'h-10 rounded-[10px] px-4 text-sm',
} as const;

/** A link that looks like the outlined admin button (navigation, not an action). */
export const adminLinkButton =
  'inline-flex h-10 items-center justify-center rounded-[10px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 transition-colors hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-copper-500';

/** Figma "Input": 42 px, 9 px radius, ink-200 hairline. */
export const adminControl =
  'h-[42px] w-full rounded-[9px] border border-ink-200 bg-white px-3 text-sm text-ink-950 placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-copper-500/40';
