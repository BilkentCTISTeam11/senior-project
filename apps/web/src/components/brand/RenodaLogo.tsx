import { cn } from '../../lib/cn';
import { ICON_PATH, ICON_VIEW_BOX, WORDMARK_PATH, WORDMARK_VIEW_BOX } from './brandPaths';

/**
 * Brand green (owner decisions 2026-12-08: `#2F5D46`, the icon's own colour, not a theme token). The icon always uses it;
 * the customer header also draws the wordmark in it so both greens match.
 */
export const ICON_COLOR = '#2F5D46';

/**
 * Renoda wordmark (S2, docs/tasks/branding/S2-brand-mark.md): the lowercase name as one filled outline, taken verbatim
 * from the owner's file `assets/brand/renoda-wordmark.svg`. No font needed; renders the same everywhere.
 *
 * Colour: the fill is `currentColor`, so the wordmark follows the surrounding text colour on light and dark headers
 * (the light brand file is the same outline in `#F7F4EF`).
 *
 * Size is the full height, from the top of the `d` to the baseline; the x-height is about 71 % of it.
 */
const HEIGHTS = { sm: 18, md: 24, lg: 30, xl: 40 } as const;

export type RenodaLogoSize = keyof typeof HEIGHTS;

const [, , VIEW_WIDTH, VIEW_HEIGHT] = WORDMARK_VIEW_BOX.split(' ').map(Number) as [number, number, number, number];

type Props = {
  /** Full height: sm 18 px, md 24 px, lg 30 px, xl 40 px. Default md. */
  size?: RenodaLogoSize;
  /** Kept for API compatibility. The wordmark has a single colour, so this changes nothing. */
  mono?: boolean;
  className?: string;
  /** Accessible name; defaults to the brand name, which is not translated. */
  label?: string;
};

export function RenodaLogo({ size = 'md', className, label = 'Renoda' }: Props) {
  const height = HEIGHTS[size];
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={WORDMARK_VIEW_BOX}
      height={height}
      width={Math.round((height * VIEW_WIDTH) / VIEW_HEIGHT)}
      className={cn('inline-block shrink-0 align-middle', className)}
    >
      <path fill="currentColor" fillRule="evenodd" d={WORDMARK_PATH} />
    </svg>
  );
}

const [, , ICON_WIDTH, ICON_HEIGHT] = ICON_VIEW_BOX.split(' ').map(Number) as [number, number, number, number];

/**
 * Renoda icon (`assets/brand/renoda-icon.svg`), shown before the wordmark in the headers. Decorative: hidden from
 * assistive technology, since the wordmark or the surrounding link names the app. `size` uses the wordmark's heights.
 * `tone="current"` draws it in the text colour (dark headers); the default is the brand green.
 */
export function RenodaIcon({
  size = 'md',
  tone = 'brand',
  className,
}: {
  size?: RenodaLogoSize;
  tone?: 'brand' | 'current';
  className?: string;
}) {
  const height = HEIGHTS[size];
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox={ICON_VIEW_BOX}
      height={height}
      width={Math.round((height * ICON_WIDTH) / ICON_HEIGHT)}
      className={cn('inline-block shrink-0 align-middle', className)}
    >
      <path fill={tone === 'current' ? 'currentColor' : ICON_COLOR} fillRule="evenodd" d={ICON_PATH} />
    </svg>
  );
}
