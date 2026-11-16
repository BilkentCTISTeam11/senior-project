import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react-native';
import { Pressable, Text, View, type AccessibilityState } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';

interface ListRowProps { accessibilityHint?: string; title: string; subtitle?: string; meta?: string; metaIsDecorative?: boolean; accessibilityState?: AccessibilityState; icon?: ReactNode; onPress?: () => void; plain?: boolean }
export function ListRow({ accessibilityHint, title, subtitle, meta, metaIsDecorative, accessibilityState, icon, onPress, plain }: ListRowProps) {
  const titleText = <Text style={{ color: colors.ink[950], fontSize: typography.sizes[15], fontWeight: typography.weights.medium }}>{title}</Text>;
  const body = <>{icon && <View style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm, backgroundColor: colors.emerald[100] }}>{icon}</View>}<View style={{ flex: 1, gap: spacing[2], paddingVertical: subtitle ? spacing[3] : 0 }}>{titleText}{subtitle?.split('\n').map((line, index) => <Text key={index} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{line}</Text>)}</View>{meta && <Text accessibilityElementsHidden={metaIsDecorative} importantForAccessibility={metaIsDecorative ? 'no-hide-descendants' : 'auto'} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{meta}</Text>}{!plain && <ChevronRight size={16} color={colors.ink[300]} />}</>;
  const layout = { minHeight: 56, paddingHorizontal: spacing[4], flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing[3] };
  const label = `${subtitle ? `${title}. ${subtitle}` : title}${meta && !metaIsDecorative ? `, ${meta}` : ''}`;
  return onPress ? <Pressable accessibilityRole="button" accessibilityState={accessibilityState} accessibilityLabel={label} accessibilityHint={accessibilityHint} onPress={onPress} style={({ pressed }) => [layout, { backgroundColor: pressed ? colors.ink[100] : colors.transparent }]}>{body}</Pressable> : <View style={layout}>{body}</View>;
}
export function ListGroup({ children }: { children: ReactNode }) {
  return <View style={{ borderRadius: radii.card, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white, overflow: 'hidden' }}>{children}</View>;
}
