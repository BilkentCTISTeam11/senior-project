import type { ReactNode, Ref } from 'react';
import { Pressable, ScrollView, Text, View, type PressableProps } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';

interface ChipProps extends Omit<PressableProps, 'children' | 'style'> { children: string; active?: boolean }
export function Chip({ children, active = false, disabled, ...props }: ChipProps) {
  // P3-2f6b: a disabled chip looks disabled (ink 100 / ink 500, no press feedback); a disabled selected chip keeps
  // the emerald border and bold ink 700 text, so the read-only choice is still visible.
  const off = !!disabled;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active, ...(off ? { disabled: true } : {}) }} disabled={disabled}
    style={({ pressed }) => ({ minHeight: 44, minWidth: 44, paddingHorizontal: spacing[4], borderRadius: radii.pill,
      borderColor: active ? colors.emerald[500] : off ? colors.ink[100] : colors.ink[200], borderWidth: off && active ? 2 : 1,
      backgroundColor: off ? colors.ink[100] : active ? colors.emerald[500] : colors.ink[50],
      alignItems: 'center', justifyContent: 'center', opacity: pressed && !off ? 0.7 : 1 })} {...props}>
    <Text style={{ color: off ? active ? colors.ink[700] : colors.ink[500] : active ? colors.white : colors.ink[700], fontSize: typography.sizes[13],
      fontWeight: off && active ? typography.weights.bold : typography.weights.medium }}>{children}</Text>
  </Pressable>;
}
export function ChipRow({ children, ref }: { children: ReactNode; ref?: Ref<ScrollView> }) {
  return <ScrollView ref={ref} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing[2] }}><View style={{ flexDirection: 'row', gap: spacing[2] }}>{children}</View></ScrollView>;
}
