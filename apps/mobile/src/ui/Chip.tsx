import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View, type PressableProps } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';

interface ChipProps extends Omit<PressableProps, 'children' | 'style'> { children: string; active?: boolean }
export function Chip({ children, active = false, ...props }: ChipProps) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} style={({ pressed }) => ({ minHeight: 44, minWidth: 44, paddingHorizontal: spacing[4], borderRadius: radii.pill, borderWidth: 1, borderColor: active ? colors.emerald[500] : colors.ink[200], backgroundColor: active ? colors.emerald[500] : colors.ink[50], alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })} {...props}><Text style={{ color: active ? colors.white : colors.ink[700], fontSize: typography.sizes[13], fontWeight: typography.weights.medium }}>{children}</Text></Pressable>;
}
export function ChipRow({ children }: { children: ReactNode }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing[2], paddingHorizontal: spacing.gutter }}><View style={{ flexDirection: 'row', gap: spacing[2] }}>{children}</View></ScrollView>;
}
