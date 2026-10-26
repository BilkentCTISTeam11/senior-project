import type { Ref } from 'react';
import { type View, ActivityIndicator, Pressable, Text, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { colors, radii, typography } from '../theme';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';
export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  children: string;
  ref?: Ref<View>;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  block?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function Button({ children, variant = 'primary', size = 'md', loading = false, block = false, disabled, style, accessibilityState, ...props }: ButtonProps) {
  const blocked = disabled || loading;
  const filled = variant === 'primary' || variant === 'danger';
  const foreground = blocked ? colors.ink[700] : filled ? colors.white : colors.ink[950];
  const backgroundColor = blocked && filled ? colors.ink[100] : variant === 'primary' ? colors.emerald[500] : variant === 'danger' ? colors.danger : variant === 'secondary' ? colors.white : colors.transparent;
  const height = size === 'lg' ? 56 : size === 'sm' ? 44 : 48;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ ...accessibilityState, disabled: !!blocked, busy: loading }}
      disabled={blocked}
      style={({ pressed }) => [{ minHeight: height, minWidth: 44, alignSelf: block ? 'stretch' : 'flex-start', paddingHorizontal: size === 'lg' ? 24 : 16, borderRadius: radii.md, borderWidth: variant === 'secondary' || (blocked && filled) ? 1 : 0, borderColor: blocked ? colors.ink[500] : colors.ink[200], backgroundColor, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: pressed ? 0.75 : 1 }, style]}
      {...props}
    >
      {loading && <ActivityIndicator size="small" color={foreground} />}
      <Text style={{ flexShrink: 1, textAlign: 'center', color: foreground, fontSize: size === 'sm' ? typography.sizes[14] : typography.sizes[15], fontWeight: typography.weights.semibold }}>{children}</Text>
    </Pressable>
  );
}
