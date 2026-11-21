import type { ReactNode, Ref } from 'react';
import { ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type RefreshControlProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, spacing } from '../theme';

interface ScreenProps { scrollRef?: Ref<ScrollView>; children: ReactNode; scroll?: boolean; padded?: boolean; refreshControl?: React.ReactElement<RefreshControlProps>;
  /** Optional scroll tracking (scroll screens only): content offset and the viewport's layout. Omitted, the ScrollView is unchanged. */
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void; onViewportLayout?: (event: LayoutChangeEvent) => void }
export function Screen({ children, scroll = false, padded = true, refreshControl, scrollRef, onScroll, onViewportLayout }: ScreenProps) {
  const style = { flex: 1, backgroundColor: colors.ink[50] };
  const contentStyle = { flexGrow: 1, paddingHorizontal: padded ? spacing.gutter : 0, paddingVertical: spacing[4] };
  return <SafeAreaView edges={['top', 'left', 'right']} style={style}>{scroll ? <ScrollView ref={scrollRef} refreshControl={refreshControl} {...(onScroll ? { onScroll, scrollEventThrottle: 100 } : {})} {...(onViewportLayout ? { onLayout: onViewportLayout } : {})} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={contentStyle}>{children}</ScrollView> : <View style={[style, contentStyle]}>{children}</View>}</SafeAreaView>;
}
