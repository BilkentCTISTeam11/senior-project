import { useId } from 'react';
import { cn } from '../../lib/cn';

/**
 * Renoda wordmark: the uppercase name, drawn as geometric outlines so it renders identically everywhere and needs
 * no font. Stroked paths (constant weight, flat terminals) sit on a 24-unit cap height; the viewBox is cropped to
 * the letters, so the `size` height is the cap height.
 *
 * Distinctive detail: the "A" has no crossbar. A single dot sits where it would be, like a marker dropped into a
 * room to place a piece of furniture.
 *
 * Colour: the letters use `currentColor`, so the wordmark follows the surrounding text colour on light and dark
 * headers. The dot is the copper accent (`--color-copper-500`) unless `mono` is set, which makes it `currentColor`
 * too (single-colour print, disabled states).
 */
const HEIGHTS = { sm: 14, md: 18, lg: 24, xl: 32 } as const;

export type RenodaLogoSize = keyof typeof HEIGHTS;

type Props = {
  /** Cap height: sm 14 px, md 18 px, lg 24 px, xl 32 px. Default md. */
  size?: RenodaLogoSize;
  /** Draw the dot in `currentColor` instead of the copper accent. */
  mono?: boolean;
  className?: string;
  /** Accessible name; defaults to the brand name, which is not translated. */
  label?: string;
};

const VIEW_WIDTH = 156.5;
const VIEW_HEIGHT = 24;

export function RenodaLogo({ size = 'md', mono = false, className, label = 'Renoda' }: Props) {
  const clipId = useId();
  const height = HEIGHTS[size];
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 4 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      height={height}
      width={(height * VIEW_WIDTH) / VIEW_HEIGHT}
      className={cn('inline-block shrink-0 align-middle', className)}
    >
      <defs>
        {/* Flat tops and baselines: diagonals (R leg, N, A) are drawn long and trimmed to the cap height. */}
        <clipPath id={clipId}>
          <rect x="-2" y="4" width="162" height="24" />
        </clipPath>
      </defs>
      <g
        clipPath={`url(#${clipId})`}
        fill="none"
        stroke="currentColor"
        strokeWidth="3.6"
        strokeLinejoin="miter"
        strokeMiterlimit="6"
      >
        {/* R */}
        <path d="M1.8 4V28M1.8 5.8H11.4A5.6 5.6 0 0 1 11.4 17H1.8M9.6 17.2L18 30" />
        {/* E */}
        <path d="M26.8 4V28M26.8 5.8H40M26.8 16H38M26.8 26.2H40" />
        {/* N */}
        <path d="M47.8 28V4L64.2 28V4" />
        {/* O */}
        <circle cx="82" cy="16" r="10.2" />
        {/* D */}
        <path d="M99.8 4V28M99.8 5.8H108A10.2 10.2 0 0 1 108 26.2H99.8" />
        {/* A, without a crossbar */}
        <path d="M119.6 30L131 5L142.4 30" />
      </g>
      {/* The dot that stands in for the crossbar */}
      <circle
        cx="131"
        cy="20"
        r="2.3"
        fill={mono ? 'currentColor' : 'var(--color-copper-500, currentColor)'}
      />
    </svg>
  );
}
