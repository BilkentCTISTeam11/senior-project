import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Search, X } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { ProductCard as Product } from '@keyif/api-client';
import { ProductCard } from '../../catalog/ProductCard';
import { addSearchHistory, clearSearchHistory, getRecentlyViewed, getSearchHistory, removeSearchHistory } from '../../catalog/searchState';
import { colors, radii, spacing, typography } from '../../theme';
import { AppBar, Button, Screen } from '../../ui';

export default function SearchEntry() {
  const { t } = useTranslation();
  const params = useLocalSearchParams<{ q?: string }>();
  const [query, setQuery] = useState(params.q ?? '');
  const [history, setHistory] = useState<string[]>([]);
  const [recent, setRecent] = useState<Product[]>([]);
  useFocusEffect(useCallback(() => { void getSearchHistory().then(setHistory); void getRecentlyViewed().then(setRecent); }, []));
  const submit = (value: string) => { const q = value.trim(); if (!q) return; void addSearchHistory(q).then(setHistory); router.push({ pathname: '/search/results', params: { q } }); };
  return <Screen padded={false}><AppBar title={t('nav.search')} back safeArea={false} /><View style={{ flex: 1, paddingHorizontal: spacing.gutter, gap: spacing[5] }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', borderRadius: radii.md, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }}>
      <Search size={20} color={colors.ink[500]} style={{ marginLeft: spacing[3] }} />
      <TextInput testID="search-input" autoFocus value={query} onChangeText={setQuery} onSubmitEditing={() => submit(query)} returnKeyType="search" placeholder={t('catalog.searchPlaceholder')} accessibilityLabel={t('catalog.searchPlaceholder')} style={{ flex: 1, minHeight: 48, paddingHorizontal: spacing[3], color: colors.ink[950] }} />
      {!!query && <Pressable onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel={t('mobile.clearQuery')} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><X size={20} color={colors.ink[500]} /></Pressable>}
    </View>
    {!!history.length && <View><View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}><Text accessibilityRole="header" style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('search.history')}</Text><Button variant="ghost" size="sm" onPress={() => { void clearSearchHistory().then(() => setHistory([])); }}>{t('search.clear')}</Button></View>
      {history.map((term) => <View key={term} style={{ flexDirection: 'row', alignItems: 'center' }}><Pressable onPress={() => submit(term)} accessibilityRole="button" style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.ink[950] }}>{term}</Text></Pressable><Pressable testID={`remove-history-${term}`} onPress={() => { void removeSearchHistory(term).then(setHistory); }} accessibilityRole="button" accessibilityLabel={t('mobile.removeRecentSearch', { term })} style={{ minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' }}><X size={18} color={colors.ink[500]} /></Pressable></View>)}
    </View>}
    {!!recent.length && <View style={{ flex: 1 }}><Text accessibilityRole="header" style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold, marginBottom: spacing[3] }}>{t('mobile.recentlyViewed')}</Text><FlatList horizontal data={recent} keyExtractor={(item) => item.id} renderItem={({ item }) => <View style={{ width: 170, marginRight: spacing[3] }}><ProductCard product={item} /></View>} /></View>}
  </View></Screen>;
}
