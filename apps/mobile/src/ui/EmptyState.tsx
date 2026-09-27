import { type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';

interface EmptyStateProps { icon?: ReactNode; title: string; body: string; action?: ReactNode }
export function EmptyState({ icon, title, body, action }: EmptyStateProps) {
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing[3], padding: spacing[6] }}>
    {icon}<Text style={{ color: colors.ink[950], fontSize: typography.sizes[20], lineHeight: typography.lineHeights[20], fontWeight: typography.weights.semibold, textAlign: 'center' }}>{title}</Text>
    <Text style={{ color: colors.ink[500], fontSize: typography.sizes[15], lineHeight: typography.lineHeights[15], textAlign: 'center' }}>{body}</Text>{action}
  </View>;
}
