import { Text, View } from 'react-native';
import { colors, radii, typography } from '../theme';

export function BrandMark() {
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 40, height: 40, backgroundColor: colors.emerald[500], borderRadius: radii.md, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: colors.white, fontSize: typography.sizes[18], fontWeight: typography.weights.bold }}>K</Text></View>;
}
