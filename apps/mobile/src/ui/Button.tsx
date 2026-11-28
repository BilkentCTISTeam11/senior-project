import type { Ref } from 'react';
import { type View, ActivityIndicator, Pressable, Text, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { colors, radii, typography } from '../theme';

/** `dangerOutline`: a destructive action that is not the main one (white, danger border and text). */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerOutline';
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
  const outlined = variant === 'secondary' || variant === 'dangerOutline';
  const foreground = blocked ? colors.ink[700] : filled ? colors.white : variant === 'dangerOutline' ? colors.danger : colors.ink[950];
  // OC-12 §22.3 W1.4 (contrast follow-up): a disabled filled or outlined button gets the grey face (ink-100, ink-500
  // border, ink-700 text: 7.3:1), never an opacity (ink-700 on white at 0.5 was about 2.5:1). A disabled clear (ghost) one
  // stays clear and borderless with ink-700 text (a grey box breaks the rows it sits in). A loading outlined one keeps its
  // own face and border: its spinner says it is busy, not unavailable.
  const greyed = filled ? blocked : outlined && !!disabled && !loading;
  const backgroundColor = greyed ? colors.ink[100] : variant === 'primary' ? colors.emerald[500] : variant === 'danger' ? colors.danger : outlined ? colors.white : colors.transparent;
  const borderColor = greyed ? colors.ink[500] : variant === 'dangerOutline' ? colors.danger : colors.ink[200];
  const height = size === 'lg' ? 56 : size === 'sm' ? 44 : 48;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ ...accessibilityState, disabled: !!blocked, busy: loading }}
      disabled={blocked}
      style={({ pressed }) => [{ minHeight: height, minWidth: 44, alignSelf: block ? 'stretch' : 'flex-start', paddingHorizontal: size === 'lg' ? 24 : 16, borderRadius: radii.md, borderWidth: outlined || greyed ? 1 : 0, borderColor, backgroundColor, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: pressed ? 0.75 : 1 }, style]}
      {...props}
    >
      {loading && <ActivityIndicator size="small" color={foreground} />}
      <Text style={{ flexShrink: 1, textAlign: 'center', color: foreground, fontSize: size === 'sm' ? typography.sizes[14] : typography.sizes[15], fontWeight: typography.weights.semibold }}>{children}</Text>
    </Pressable>
  );
}
