import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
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
