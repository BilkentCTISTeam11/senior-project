import { router } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { type Ref, type ReactNode } from 'react';
import { Platform, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../theme';
import { IconButton } from './IconButton';

interface AppBarProps { title: string; titleRef?: Ref<Text>; back?: boolean; onBack?: () => void; backDisabled?: boolean; actions?: ReactNode; safeArea?: boolean }
export function AppBar({ title, titleRef, back, onBack, backDisabled = false, actions, safeArea = true }: AppBarProps) {
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  return <View style={{ paddingTop: safeArea ? insets.top : 0, backgroundColor: colors.ink[50] }}><View style={{ minHeight: 56, paddingHorizontal: spacing.gutter, flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
    {back && <IconButton accessibilityLabel={t('common.back')} icon={<ChevronLeft size={22} color={colors.ink[backDisabled ? 300 : 950]} />} disabled={backDisabled} accessibilityState={{ disabled: backDisabled }} onPress={onBack ?? (() => router.back())} />}
    <Text ref={titleRef} maxFontSizeMultiplier={1.3} {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})} accessible accessibilityRole="header" style={{ flex: 1, color: colors.ink[950], fontSize: typography.sizes[18], lineHeight: typography.lineHeights[18], fontWeight: typography.weights.semibold }}>{title}</Text>{actions}
  </View></View>;
}
