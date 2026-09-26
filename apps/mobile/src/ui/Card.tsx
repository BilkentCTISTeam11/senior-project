import { View, type ViewProps } from 'react-native';
import { colors, radii, spacing } from '../theme';

export function Card({ style, ...props }: ViewProps) {
  return <View style={[{ padding: spacing[4], borderRadius: radii.card, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }, style]} {...props} />;
}
