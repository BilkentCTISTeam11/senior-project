import type { ProductCard as Product } from '@keyif/api-client';
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useRef } from 'react';
import { FlatList, Platform, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { ProductCard } from '../../catalog/ProductCard';
import { flattenProductPages, useProductsInfinite } from '../../catalog/catalog';
import { activeFilterCount, filtersFromParams, paramsFromFilters } from '../../catalog/searchState';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, EmptyState, Screen, Spinner } from '../../ui';
import { useAnnouncement } from '../../ui/announce';

const scrollOffsets = new Map<string, number>();

export default function SearchResults() {
  const { t } = useTranslation();
  const isFocused = useIsFocused();
  const params = useLocalSearchParams();
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const routeKey = JSON.stringify(paramsFromFilters(filters));
  const products = useProductsInfinite(filters);
  const items = useMemo(() => flattenProductPages(products.data?.pages), [products.data]);
  const listRef = useRef<FlatList<Product>>(null);
  const restoring = useRef(!!scrollOffsets.get(routeKey));
  const restoreOffset = useCallback(() => {
    const offset = scrollOffsets.get(routeKey);
    if (!offset || !items.length) return;
    listRef.current?.scrollToOffset({ offset, animated: false });
    requestAnimationFrame(() => { listRef.current?.scrollToOffset({ offset, animated: false }); restoring.current = false; });
  }, [routeKey, items.length]);
  useFocusEffect(useCallback(() => {
    restoring.current = !!scrollOffsets.get(routeKey);
    const timer = setTimeout(restoreOffset, 100);
    return () => clearTimeout(timer);
  }, [routeKey, restoreOffset]));
  const total = products.data?.pages[0]?.total ?? 0;
  const corrected = products.data?.pages[0]?.correctedQuery;
  const noResults = corrected ? t('search.noResultsFor', { q: filters.q }) : null;
  const didYouMean = corrected ? t('search.didYouMean', { q: corrected }) : null;
  useAnnouncement(noResults && `${noResults} ${didYouMean}`);
  const renderItem = useCallback(({ item }: { item: Product }) => <ProductCard product={item} />, []);
  const clear = () => router.replace({ pathname: '/search/results', params: paramsFromFilters({ q: filters.q, sort: filters.sort }) });
  return <Screen padded={false}><AppBar title={t('nav.search')} back safeArea={false} /><FlatList
    ref={listRef} testID="search-results" data={items} keyExtractor={(item) => item.id} renderItem={renderItem} numColumns={2}
    columnWrapperStyle={{ gap: spacing[4] }} contentContainerStyle={{ paddingHorizontal: spacing.gutter, flexGrow: 1 }}
    ItemSeparatorComponent={() => <View style={{ height: spacing[5] }} />}
    ListHeaderComponent={<View style={{ gap: spacing[3], paddingBottom: spacing[4] }}>
      <Pressable testID="results-query" onPress={() => router.push({ pathname: '/search', params: { q: filters.q ?? '' } })} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing[4], borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }}><Text>{filters.q || t('catalog.searchPlaceholder')}</Text></Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}><Button testID="open-filters" variant="secondary" size="sm" onPress={() => router.push({ pathname: '/search/filters', params: paramsFromFilters(filters) })}>{`${t('search.filters')} (${activeFilterCount(filters)})`}</Button><Button testID="open-sort" variant="secondary" size="sm" onPress={() => router.push({ pathname: '/search/sort', params: paramsFromFilters(filters) })}>{t('search.sort')}</Button><Text style={{ flex: 1, textAlign: 'right', color: colors.ink[500] }}>{t('search.results', { count: total })}</Text></View>
      {corrected && <View accessibilityLiveRegion="polite">
        <Text style={{ color: colors.ink[700] }}>{noResults}</Text>
        <Pressable testID="corrected-query" onPress={() => router.replace({ pathname: '/search/results', params: paramsFromFilters({ ...filters, q: corrected }) })} accessibilityRole="link" style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold, textDecorationLine: 'underline' }}>{didYouMean}</Text></Pressable>
      </View>}
    </View>}
    ListEmptyComponent={products.isPending ? <Spinner /> : products.isError ? <EmptyState title={t('common.error')} body={t('common.error')} action={<Button onPress={() => { void products.refetch(); }}>{t('common.retry')}</Button>} /> : <EmptyState title={t('catalog.empty')} body={t('catalog.empty')} action={<Button onPress={clear}>{t('mobile.clearFilters')}</Button>} />}
    ListFooterComponent={products.isFetchingNextPage ? <Spinner /> : null}
    onEndReached={() => { if (products.hasNextPage && !products.isFetchingNextPage) void products.fetchNextPage(); }} onEndReachedThreshold={0.5}
    onContentSizeChange={restoreOffset}
    onScroll={({ nativeEvent }) => { if (isFocused && !restoring.current) scrollOffsets.set(routeKey, nativeEvent.contentOffset.y); }} scrollEventThrottle={16}
    removeClippedSubviews={Platform.OS === 'android'} initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7}
  /></Screen>;
}
