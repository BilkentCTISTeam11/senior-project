import type { ReactElement } from 'react';
import { Pressable, type PressableProps } from 'react-native';
import { colors, radii } from '../theme';

interface IconButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  icon: ReactElement;
  accessibilityLabel: string;
}

export function IconButton({ icon, accessibilityLabel, ...props }: IconButtonProps) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} style={({ pressed }) => ({ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: pressed ? colors.ink[100] : colors.transparent })} {...props}>{icon}</Pressable>;
}
