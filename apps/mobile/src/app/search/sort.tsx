import { router, useLocalSearchParams } from 'expo-router';
import { Check } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { filtersFromParams, paramsFromFilters } from '../../catalog/searchState';
import { colors, spacing } from '../../theme';
import { AppBar, Screen } from '../../ui';

export default function SearchSort() {
  const { t } = useTranslation();
  const filters = filtersFromParams(useLocalSearchParams());
  const sorts = (['relevance', 'price_asc', 'price_desc', 'newest'] as const).filter((sort) => sort !== 'relevance' || !!filters.q);
  return <Screen padded={false}><AppBar title={t('search.sort')} back safeArea={false} /><View style={{ paddingHorizontal: spacing.gutter }}>
    {sorts.map((sort) => <Pressable key={sort} testID={`sort-${sort}`} accessibilityRole="radio" accessibilityState={{ selected: (filters.sort ?? (filters.q ? 'relevance' : 'newest')) === sort }} onPress={() => router.replace({ pathname: '/search/results', params: paramsFromFilters({ ...filters, sort }) })} style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderColor: colors.ink[200] }}><Text style={{ color: colors.ink[950] }}>{t(`search.sorts.${sort}`)}</Text>{(filters.sort ?? (filters.q ? 'relevance' : 'newest')) === sort && <Check size={20} color={colors.emerald[500]} />}</Pressable>)}
  </View></Screen>;
}
