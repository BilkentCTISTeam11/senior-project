import { View } from 'react-native';
import Svg, { G, Path, Rect } from 'react-native-svg';
import { colors } from '../theme';
import { ICON_PATH, ICON_VIEW_BOX, WORDMARK_PATH, WORDMARK_VIEW_BOX } from './brandPaths';

// S2 brand mark (docs/tasks/branding/S2-brand-mark.md): outlines copied from assets/brand/*.svg.
const ratio = (viewBox: string) => {
  const [, , width, height] = viewBox.split(' ').map(Number) as [number, number, number, number];
  return width / height;
};

/** Brand colour of the icon (owner decision 2026-12-08: `#2F5D46`, the icon's own colour, not a theme token). */
export const ICON_COLOR = '#2F5D46';

/** The Renoda icon in its brand green. Decorative: hidden from accessibility (the wordmark or a title names the app). */
export function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={Math.round(size * ratio(ICON_VIEW_BOX))} height={size} viewBox={ICON_VIEW_BOX}>
        <Path d={ICON_PATH} fill={ICON_COLOR} fillRule="evenodd" />
      </Svg>
    </View>
  );
}

/**
 * The lowercase Renoda wordmark. `height` is the full height (top of the `d` to the baseline). Names itself through a
 * wrapping View so screen readers read `accessibilityLabel` (default "Renoda"); pass `accessibilityRole="header"` when
 * it is a screen title.
 */
export function RenodaWordmark({
  height = 24,
  color = colors.ink[950],
  accessibilityLabel = 'Renoda',
  accessibilityRole,
}: {
  height?: number;
  color?: string;
  accessibilityLabel?: string;
  accessibilityRole?: 'header' | 'image';
}) {
  return (
    <View accessible accessibilityLabel={accessibilityLabel} accessibilityRole={accessibilityRole ?? 'image'}>
      <Svg
        width={Math.round(height * ratio(WORDMARK_VIEW_BOX))}
        height={height}
        viewBox={WORDMARK_VIEW_BOX}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Path d={WORDMARK_PATH} fill={color} fillRule="evenodd" />
      </Svg>
    </View>
  );
}

/** Wordmark ink on light backgrounds: the fill of `assets/brand/renoda-wordmark.svg`. */
export const WORDMARK_INK = '#1F1B16';
/** Cream of the light brand files. */
export const BRAND_CREAM = '#F7F4EF';

// Lockup geometry in wordmark units (owner-approved variant D): glyphs run from the top of the `d` (23.5) to the
// baseline (200); the tile is ~1.31x that height, centred on it; the gap is ~0.32x.
const [WM_W, WM_H] = [703, 200];
const TILE = 232;
const TILE_GAP = 56;
const TILE_Y = (23.5 + 200) / 2 - TILE / 2;
const TILE_PAD = TILE * 0.2; // icon is 60 % of the tile
// The icon's viewBox is `28 28 200 200`.
const [ICON_ORIGIN, ICON_SIZE] = [28, 200];
const LOCKUP_W = TILE + TILE_GAP + WM_W;

/**
 * The icon reversed in a rounded square tile next to the wordmark (the bare icon beside the wordmark read as
 * "nrenoda"). `height` is the wordmark's box height, as for `RenodaWordmark`; the tile is a little taller.
 * `tone="light"` (light backgrounds): green tile, cream icon, ink wordmark. `tone="dark"`: cream tile, green icon,
 * cream wordmark. One image named by `accessibilityLabel`; pass `accessibilityRole="header"` for a screen title.
 */
export function BrandLockup({
  height = 24,
  tone = 'light',
  accessibilityLabel = 'Renoda',
  accessibilityRole,
}: {
  height?: number;
  tone?: 'light' | 'dark';
  accessibilityLabel?: string;
  accessibilityRole?: 'header' | 'image';
}) {
  const k = height / WM_H;
  const light = tone === 'light';
  return (
    <View accessible accessibilityLabel={accessibilityLabel} accessibilityRole={accessibilityRole ?? 'image'}>
      <Svg
        width={LOCKUP_W * k}
        height={TILE * k}
        viewBox={`0 ${TILE_Y} ${LOCKUP_W} ${TILE}`}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Rect y={TILE_Y} width={TILE} height={TILE} rx={TILE * 0.22} fill={light ? ICON_COLOR : BRAND_CREAM} />
        <G transform={`translate(${TILE_PAD} ${TILE_Y + TILE_PAD}) scale(${(TILE - 2 * TILE_PAD) / ICON_SIZE}) translate(${-ICON_ORIGIN} ${-ICON_ORIGIN})`}>
          <Path d={ICON_PATH} fill={light ? BRAND_CREAM : ICON_COLOR} fillRule="evenodd" />
        </G>
        <G transform={`translate(${TILE + TILE_GAP} 0)`}>
          <Path d={WORDMARK_PATH} fill={light ? WORDMARK_INK : BRAND_CREAM} fillRule="evenodd" />
        </G>
      </Svg>
    </View>
  );
}
