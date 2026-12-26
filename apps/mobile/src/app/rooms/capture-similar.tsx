import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { ChevronRight, Search, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { flattenProductPages, useCategories, useProductsInfinite } from '../../catalog/catalog';
import { categoryPath } from '../../catalog/categoryPath';
import { ProductCard } from '../../catalog/ProductCard';
import { setSurfacePick, useCaptureStore } from '../../capture/store';
import { surfaceRowSlug } from '../../capture/surfaceLane';
import { colors, radii, spacing, typography } from '../../theme';
import { announce } from '../../ui/announce';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { AppBar, Button, Chip, EmptyState, Screen, Spinner, toast } from '../../ui';

/**
 * One product per class: "Ekle" sets it and returns to the review, where the row shows the name and type. It opens in the row's
 * own category; any other category is allowed (the editor's hand-off places whatever product was picked).
 */
function SimilarList({ cls, slug }: { cls: string; slug: string }) {
  const { t } = useTranslation();
  const picked = useCaptureStore((state) => state.surfacePicks[cls]);
  // Undefined is the whole catalogue.
  const [category, setCategory] = useState<string | undefined>(slug);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const timer = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(timer); }, [text]);
  const categories = useCategories().data ?? [];
  const path = categoryPath(categories, category);
  const current = path.at(-1);
  const stocked = (list: typeof categories) => list.filter((item) => item.productCount > 0);
  const children = stocked(current ? current.children : category ? [] : categories);
  // A leaf offers its siblings, so switching the type (table lamp, desk lamp) is one tap.
  const chips = children.length ? children : current ? stocked(path.at(-2)?.children ?? []) : [];
  const query = useProductsInfinite({ category, has3d: true, ...(q ? { q } : {}) });
  // Only products with a current 3D model can be placed in the editor; the server filter is repeated here as the backstop. A bundle has no
  // glb of its own (the editor refuses a product without `asset.glbUrl`), so bundles are left out of this list.
  const items = flattenProductPages(query.data?.pages).filter((product) => product.has3d && !product.isBundle);
  // A page of only bundles leaves nothing to scroll, so the next one is asked for here.
  const more = !items.length && query.hasNextPage && !query.isFetchingNextPage && !query.isError;
  const { fetchNextPage } = query;
  useEffect(() => { if (more) void fetchNextPage(); }, [more, fetchNextPage]);
  const name = t(`capture.surface.cls.${cls}`);
  const crumb = (key: string, label: string, target: string | undefined, active: boolean) => <Pressable key={key} testID={`capture-similar-crumb-${key}`}
    accessibilityRole="button" accessibilityState={{ selected: active }} onPress={() => setCategory(target)}
    style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: active ? colors.ink[950] : colors.ink[700], fontWeight: active ? typography.weights.semibold : undefined,
      textDecorationLine: active ? 'none' : 'underline' }}>{label}</Text>
  </Pressable>;
  const header = <View style={{ gap: spacing[2], paddingBottom: spacing[4] }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', borderRadius: radii.md, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }}>
      <Search size={20} color={colors.ink[500]} style={{ marginLeft: spacing[3] }} />
      <TextInput testID="capture-similar-search" value={text} onChangeText={setText} onSubmitEditing={() => setQ(text.trim())} returnKeyType="search" autoCorrect={false}
        placeholder={t('catalog.searchPlaceholder')} accessibilityLabel={t('catalog.searchPlaceholder')} maxFontSizeMultiplier={MAX_FONT_SCALE}
        style={{ flex: 1, minHeight: 48, paddingHorizontal: spacing[3], color: colors.ink[950] }} />
      {!!text && <Pressable testID="capture-similar-clear" onPress={() => { setText(''); setQ(''); }} accessibilityRole="button" accessibilityLabel={t('mobile.clearQuery')}
        style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><X size={20} color={colors.ink[500]} /></Pressable>}
    </View>
    <View testID="capture-similar-breadcrumb" accessibilityLabel={t('capture.surface.breadcrumb')} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing[1] }}>
      {crumb('all', t('catalog.all'), undefined, !category)}
      {path.map((item) => <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[1] }}>
        <ChevronRight size={16} color={colors.ink[500]} />
        {crumb(item.slug, item.name, item.slug, item.slug === category)}
      </View>)}
    </View>
    {!!chips.length && <View testID="capture-similar-categories" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {chips.map((item) => <Chip key={item.id} testID={`capture-similar-category-${item.slug}`} active={item.slug === category} onPress={() => setCategory(item.slug)}>{item.name}</Chip>)}
    </View>}
  </View>;
  const empty = query.isPending || more || query.isFetchingNextPage ? (query.isFetchingNextPage ? null : <Spinner />)
    : query.isError ? <EmptyState title={t('common.error')} body={t('common.error')} action={<Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button>} />
      : q && category ? <EmptyState title={t('capture.surface.noneInCategory', { category: current?.name ?? name })} body={t('capture.surface.noneInCategoryBody')}
        action={<Button testID="capture-similar-everywhere" onPress={() => setCategory(undefined)}>{t('capture.surface.searchEverywhere')}</Button>} />
        : q ? <EmptyState title={t('catalog.empty')} body={t('capture.surface.similarEmptyBody')} />
          : <EmptyState title={t('capture.surface.similarEmpty')} body={t('capture.surface.similarEmptyBody')} />;
  return <Screen padded={false}><AppBar title={t('capture.surface.similarTitle', { name })} back safeArea={false} />
    <FlatList testID="capture-similar-list" data={items} numColumns={2} keyExtractor={(item) => item.id} columnWrapperStyle={{ gap: spacing[4] }}
      contentContainerStyle={{ padding: spacing.gutter, flexGrow: 1 }} ItemSeparatorComponent={() => <View style={{ height: spacing[5] }} />}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets
      onEndReached={() => { if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage(); }} onEndReachedThreshold={0.6}
      ListHeaderComponent={header} ListEmptyComponent={empty}
      ListFooterComponent={query.isFetchingNextPage ? <Spinner /> : null}
      renderItem={({ item }) => <View style={{ flex: 1, minWidth: 0, gap: spacing[2] }}>
        <ProductCard product={item} returnTo="/rooms/capture-review" />
        <Button testID={`capture-similar-add-${item.slug}`} size="sm" variant={picked?.productId === item.id ? 'primary' : 'secondary'} disabled={picked?.productId === item.id}
          accessibilityLabel={t('capture.surface.addLabel', { product: item.name })}
          onPress={() => {
            if (!setSurfacePick(cls, { productId: item.id, name: item.name, category: item.category?.name })) { toast.show(t('capture.surface.pickLimit')); return; }
            announce(t('capture.surface.pickedAnnounce', { product: item.name, name }));
            router.back();
          }}>
          {t(picked?.productId === item.id ? 'capture.surface.selected' : 'capture.surface.add')}
        </Button>
      </View>} />
  </Screen>;
}

export default function CaptureSimilar() {
  const { cls } = useLocalSearchParams<{ cls?: string }>();
  // The row is memory-only: after a discard, an unknown class or a removed row there is nothing to pick for.
  const row = useCaptureStore((state) => state.meta?.surfaceSuggestions?.find((r) => r.cls === cls && !state.surfaceDismissed.includes(r.cls)));
  // Every class keeps its own catalogue slug; cushions are `kirlent` on any host (beds and sofas), never `yastik`.
  const slug = row ? surfaceRowSlug(row) : undefined;
  if (!row || !slug) return <Redirect href="/rooms/capture-review" />;
  return <SimilarList cls={row.cls} slug={slug} />;
}
