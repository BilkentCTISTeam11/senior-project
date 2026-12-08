import { cn } from '../../lib/cn';
import { WORDMARK_PATH, WORDMARK_VIEW_BOX } from './brandPaths';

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
