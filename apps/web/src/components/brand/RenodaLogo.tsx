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

/** Wordmark ink on light backgrounds: the fill of `assets/brand/renoda-wordmark.svg`. */
export const WORDMARK_INK = '#1F1B16';
/** Cream of the light brand files (icon on the green tile, wordmark on dark headers). */
export const BRAND_CREAM = '#F7F4EF';

// Lockup geometry in wordmark units (owner-approved variant D, logo-exploration/lockup-fix/build.py). The wordmark
// glyphs run from the top of the `d` (23.5) to the baseline (200); the tile is 1.31x that height and centred on it.
const GLYPH_TOP = 23.5;
const GLYPH_BOTTOM = 200;
const TILE = 232; // ~1.31 x the glyph height (176.5)
const TILE_GAP = 56; // ~0.32 x the glyph height, from the wordmark's box edge
const TILE_Y = (GLYPH_TOP + GLYPH_BOTTOM) / 2 - TILE / 2;
const TILE_PAD = TILE * 0.2; // icon is 60 % of the tile
const LOCKUP_WIDTH = TILE + TILE_GAP + VIEW_WIDTH;

/**
 * Icon in a rounded square tile, next to the wordmark; one image named Renoda. Replaces the bare icon + wordmark pair,
 * which read as "nrenoda" at header size. `tone="light"` (light headers): green tile, cream icon, ink wordmark.
 * `tone="dark"` (dark headers): cream tile, green icon, wordmark in the text colour. `size` is the wordmark's size.
 */
export function RenodaLockup({
  size = 'md',
  tone = 'light',
  className,
  label = 'Renoda',
}: {
  size?: RenodaLogoSize;
  tone?: 'light' | 'dark';
  className?: string;
  label?: string;
}) {
  const scale = HEIGHTS[size] / VIEW_HEIGHT;
  const light = tone === 'light';
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 ${TILE_Y} ${LOCKUP_WIDTH} ${TILE}`}
      height={Math.round(TILE * scale * 10) / 10}
      width={Math.round(LOCKUP_WIDTH * scale * 10) / 10}
      className={cn('inline-block shrink-0 align-middle', className)}
    >
      <rect y={TILE_Y} width={TILE} height={TILE} rx={TILE * 0.22} fill={light ? ICON_COLOR : BRAND_CREAM} />
      <svg x={TILE_PAD} y={TILE_Y + TILE_PAD} width={TILE - 2 * TILE_PAD} height={TILE - 2 * TILE_PAD} viewBox={ICON_VIEW_BOX}>
        <path fill={light ? BRAND_CREAM : ICON_COLOR} fillRule="evenodd" d={ICON_PATH} />
      </svg>
      <svg x={TILE + TILE_GAP} y={0} width={VIEW_WIDTH} height={VIEW_HEIGHT} viewBox={WORDMARK_VIEW_BOX}>
        <path fill={light ? WORDMARK_INK : 'currentColor'} fillRule="evenodd" d={WORDMARK_PATH} />
      </svg>
    </svg>
  );
}
