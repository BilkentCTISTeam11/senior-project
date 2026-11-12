import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';

export function Checkbox({ label, checked, onChange, testID, children, disabled = false, hint }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; testID?: string; children?: ReactNode; disabled?: boolean;
  /** Spoken after the label, e.g. why the box is disabled. */
  hint?: string;
}) {
  return <Pressable testID={testID} accessibilityRole="checkbox" aria-checked={checked} disabled={disabled} accessibilityState={{ checked, disabled }}
      accessibilityLabel={label} accessibilityHint={hint} onPress={() => { if (!disabled) onChange(!checked); }}
      style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
      <View accessible={false} style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ height: 24, width: 24, borderRadius: radii.sm, borderWidth: 2,
        borderColor: disabled ? colors.ink[500] : checked ? colors.emerald[600] : colors.ink[700],
        backgroundColor: checked ? (disabled ? colors.ink[500] : colors.emerald[600]) : colors.white, alignItems: 'center', justifyContent: 'center' }}>
        {checked && <Text style={{ color: colors.white }}>✓</Text>}
      </View>
      </View>
    <Text accessible={false} style={{ flex: 1, color: disabled ? colors.ink[500] : colors.ink[700], fontSize: typography.sizes[14] }}>{children ?? label}</Text>
  </Pressable>;
}
