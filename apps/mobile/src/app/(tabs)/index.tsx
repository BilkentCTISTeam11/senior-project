import type { ProductCard as Product } from '@keyif/api-client';
import { router } from 'expo-router';
import { Search } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { ProductCard } from '../../catalog/ProductCard';
import { flattenProductPages, useCategories, useProductsInfinite } from '../../catalog/catalog';
import { colors, spacing, typography } from '../../theme';
import { BrandMark, Button, Card, Chip, ChipRow, EmptyState, Screen, Spinner } from '../../ui';
import { LocationPicker } from '../../location/LocationPicker';
import { useLocationStore } from '../../location/location.store';
import { useAvailableCities } from '../../location/location.api';
import { cityWithStores } from '../../location/locationForCity';

export default function DiscoverScreen() {
  const { t } = useTranslation();
  const status = useSession((state) => state.status);
  const city = useLocationStore((state) => state.city);
  const clearLocation = useLocationStore((state) => state.clear);
  // LOC-05: filter only by a city that has a store. A detected city without one (or a failed cities request) shows
  // the whole catalogue with a note, never an empty Discover. While the city list loads, the chosen city is used.
  const citiesWithStores = useAvailableCities();
  const filterCity = citiesWithStores.isSuccess
    ? cityWithStores(city, citiesWithStores.data)
    : citiesWithStores.isError
      ? undefined
      : (city ?? undefined);
  const cityHasNoStores = Boolean(city) && citiesWithStores.isSuccess && !filterCity;
  const [category, setCategory] = useState<string | undefined>();
  const filters = useMemo(() => ({ category, city: filterCity }), [category, filterCity]);
  const categories = useCategories();
  const products = useProductsInfinite(filters);
  const items = useMemo(() => flattenProductPages(products.data?.pages), [products.data]);
  const renderItem = useCallback(({ item }: { item: Product }) => <ProductCard product={item} />, []);
  const refresh = () => { void Promise.all([categories.refetch(), products.refetch()]); };

  const header = <View style={{ gap: spacing[5], paddingBottom: spacing[5] }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing[3] }}><View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}><BrandMark /><Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{t('app.name')}</Text></View><LocationPicker /></View>
    <Pressable testID="discover-search" accessibilityRole="button" accessibilityLabel={t('catalog.searchPlaceholder')} onPress={() => router.push('/search')} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing[3], paddingHorizontal: spacing[4], borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }}><Search size={20} color={colors.ink[500]} /><Text style={{ color: colors.ink[500], fontSize: typography.sizes[14] }}>{t('catalog.searchPlaceholder')}</Text></Pressable>
    {status === 'guest' && <Card style={{ gap: spacing[3], backgroundColor: colors.emerald[100], borderWidth: 0 }}>
      <Text style={{ color: colors.emerald[600], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('discover.signInTitle')}</Text>
      <Text style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{t('discover.signInBody')}</Text>
      <Button onPress={() => router.push({ pathname: '/auth/login', params: { returnTo: '/' } })}>{t('auth.signIn')}</Button>
    </Card>}
    <ChipRow><Chip active={!category} onPress={() => setCategory(undefined)}>{t('catalog.all')}</Chip>{categories.data?.filter((item) => item.productCount > 0).map((item) => <Chip key={item.id} active={category === item.slug} onPress={() => setCategory(item.slug)}>{item.name}</Chip>)}<Chip testID="discover-map" onPress={() => router.push('/map')}>{t('mobile.mapChip')}</Chip></ChipRow>
    {cityHasNoStores && <Text testID="discover-no-stores-in-city" style={{ color: colors.ink[500], fontSize: typography.sizes[13] }}>{`📍 ${t('discover.noStoresInCity', { city })}`}</Text>}
    {filterCity && <View style={{ alignItems: 'flex-start' }}><Chip testID="discover-city-filter" accessibilityLabel={t('discover.clearCityFilter', { city: filterCity })} active onPress={clearLocation}>{`📍 ${t('discover.cityFilter', { city: filterCity })} ×`}</Chip></View>}
    {categories.isError && <Button variant="ghost" onPress={() => { void categories.refetch(); }}>{t('common.retry')}</Button>}
  </View>;

  const footer = <View style={{ gap: spacing[4], alignItems: 'center', paddingTop: spacing[6], paddingBottom: spacing[8] }}>
    {products.isFetchingNextPage && <Spinner />}
    {products.isFetchNextPageError && <Button variant="secondary" onPress={() => { void products.fetchNextPage(); }}>{t('common.retry')}</Button>}
  </View>;

  return <Screen padded={false}><FlatList
    testID="discover-products"
    data={items}
    keyExtractor={(item) => item.id}
    renderItem={renderItem}
    numColumns={2}
    columnWrapperStyle={{ gap: spacing[4] }}
    contentContainerStyle={{ paddingHorizontal: spacing.gutter, paddingTop: spacing[4], flexGrow: 1 }}
    ItemSeparatorComponent={() => <View style={{ height: spacing[5] }} />}
    ListHeaderComponent={header}
    ListEmptyComponent={products.isPending ? <Spinner /> : products.isError ? <EmptyState title={t('common.error')} body={t('common.error')} action={<Button onPress={() => { void products.refetch(); }}>{t('common.retry')}</Button>} /> : filterCity ? <EmptyState title={t('discover.emptyCity', { city: filterCity })} body={t('discover.emptyCityBody', { city: filterCity })} action={<Button variant="secondary" onPress={clearLocation}>{t('discover.showAll')}</Button>} /> : <EmptyState title={t('catalog.empty')} body={t('catalog.empty')} />}
    ListFooterComponent={footer}
    refreshing={products.isRefetching && !products.isFetchingNextPage}
    onRefresh={refresh}
    onEndReached={() => { if (products.hasNextPage && !products.isFetchingNextPage && !products.isError) void products.fetchNextPage(); }}
    onEndReachedThreshold={0.5}
    onScroll={({ nativeEvent }) => {
      const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
      if (items.length && products.hasNextPage && !products.isFetchingNextPage && !products.isError &&
        contentSize.height > layoutMeasurement.height &&
        contentSize.height - contentOffset.y - layoutMeasurement.height < layoutMeasurement.height / 2) {
        void products.fetchNextPage();
      }
    }}
    scrollEventThrottle={100}
    removeClippedSubviews={Platform.OS === 'android'}
    initialNumToRender={8}
    maxToRenderPerBatch={8}
    windowSize={7}
  /></Screen>;
}
