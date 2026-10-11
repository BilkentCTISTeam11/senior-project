import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react-native';
import { Pressable, Text, View, type AccessibilityState } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';

interface ListRowProps { title: string; meta?: string; metaIsDecorative?: boolean; accessibilityState?: AccessibilityState; icon?: ReactNode; onPress?: () => void; plain?: boolean }
export function ListRow({ title, meta, metaIsDecorative, accessibilityState, icon, onPress, plain }: ListRowProps) {
  const body = <>{icon && <View style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm, backgroundColor: colors.emerald[100] }}>{icon}</View>}<Text style={{ flex: 1, color: colors.ink[950], fontSize: typography.sizes[15], fontWeight: typography.weights.medium }}>{title}</Text>{meta && <Text accessibilityElementsHidden={metaIsDecorative} importantForAccessibility={metaIsDecorative ? 'no-hide-descendants' : 'auto'} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{meta}</Text>}{!plain && <ChevronRight size={16} color={colors.ink[300]} />}</>;
  const layout = { minHeight: 56, paddingHorizontal: spacing[4], flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing[3] };
  return onPress ? <Pressable accessibilityRole="button" accessibilityState={accessibilityState} accessibilityLabel={meta && !metaIsDecorative ? `${title}, ${meta}` : title} onPress={onPress} style={({ pressed }) => [layout, { backgroundColor: pressed ? colors.ink[100] : colors.transparent }]}>{body}</Pressable> : <View style={layout}>{body}</View>;
}
export function ListGroup({ children }: { children: ReactNode }) {
  return <View style={{ borderRadius: radii.card, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white, overflow: 'hidden' }}>{children}</View>;
}
