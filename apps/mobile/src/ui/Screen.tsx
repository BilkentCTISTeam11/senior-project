import type { ReactNode } from 'react';
import { ScrollView, View, type RefreshControlProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, spacing } from '../theme';

interface ScreenProps { children: ReactNode; scroll?: boolean; padded?: boolean; refreshControl?: React.ReactElement<RefreshControlProps> }
export function Screen({ children, scroll = false, padded = true, refreshControl }: ScreenProps) {
  const style = { flex: 1, backgroundColor: colors.ink[50] };
  const contentStyle = { flexGrow: 1, paddingHorizontal: padded ? spacing.gutter : 0, paddingVertical: spacing[4] };
  return <SafeAreaView edges={['top', 'left', 'right']} style={style}>{scroll ? <ScrollView refreshControl={refreshControl} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={contentStyle}>{children}</ScrollView> : <View style={[style, contentStyle]}>{children}</View>}</SafeAreaView>;
}
