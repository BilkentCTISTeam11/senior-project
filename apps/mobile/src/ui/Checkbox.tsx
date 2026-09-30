import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';

export function Checkbox({ label, checked, onChange, testID, children }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; testID?: string; children?: ReactNode;
}) {
  return <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[1] }}>
    <Pressable testID={testID} accessibilityRole="checkbox" accessibilityState={{ checked }}
      accessibilityLabel={label} onPress={() => onChange(!checked)}
      style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ height: 24, width: 24, borderRadius: radii.sm, borderWidth: 2,
        borderColor: checked ? colors.emerald[600] : colors.ink[300],
        backgroundColor: checked ? colors.emerald[600] : colors.white, alignItems: 'center', justifyContent: 'center' }}>
        {checked && <Text style={{ color: colors.white }}>✓</Text>}
      </View>
    </Pressable>
    <Text onPress={() => onChange(!checked)} style={{ flex: 1, color: colors.ink[700], fontSize: typography.sizes[14] }}>{children ?? label}</Text>
  </View>;
}
