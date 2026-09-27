import { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { AppBar, Screen } from '../ui';
import { colors, radii, spacing, typography } from '../theme';

export default function SearchScreen() {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  return <Screen padded={false}><AppBar title={t('nav.search')} back safeArea={false} /><View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
    <TextInput autoFocus value={query} onChangeText={setQuery} placeholder={t('catalog.searchPlaceholder')} accessibilityLabel={t('catalog.searchPlaceholder')} style={{ minHeight: 48, paddingHorizontal: spacing[4], borderRadius: radii.md, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white, color: colors.ink[950] }} />
    <Text style={{ color: colors.ink[500], fontSize: typography.sizes[14] }}>{t('mobile.searchComing')}</Text>
  </View></Screen>;
}
