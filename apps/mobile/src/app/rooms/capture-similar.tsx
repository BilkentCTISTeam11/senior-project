import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { flattenProductPages, useProductsInfinite } from '../../catalog/catalog';
import { ProductCard } from '../../catalog/ProductCard';
import { setSurfacePick, useCaptureStore } from '../../capture/store';
import { surfaceRowSlugFor } from '../../capture/surfaceLane';
import { spacing } from '../../theme';
import { announce } from '../../ui/announce';
import { AppBar, Button, EmptyState, Screen, Spinner, toast } from '../../ui';

/** One product per class: "Ekle" sets it and returns to the review, where the row shows the name. */
function SimilarList({ cls, slug }: { cls: string; slug: string }) {
  const { t } = useTranslation();
  const picked = useCaptureStore((state) => state.surfacePicks[cls]);
  const query = useProductsInfinite({ category: slug, has3d: true });
  // Only products with a current 3D model can be placed in the editor; the server filter is repeated here as the backstop. A bundle has no
  // glb of its own (the editor refuses a product without `asset.glbUrl`), so bundles are left out of this list.
  const items = flattenProductPages(query.data?.pages).filter((product) => product.has3d && !product.isBundle);
  const name = t(`capture.surface.cls.${cls}`);
  return <Screen padded={false}><AppBar title={t('capture.surface.similarTitle', { name })} back safeArea={false} />
    {query.isPending ? <Spinner /> : query.isError
      ? <EmptyState title={t('common.error')} body={t('common.error')} action={<Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button>} />
      : <FlatList testID="capture-similar-list" data={items} numColumns={2} keyExtractor={(item) => item.id} columnWrapperStyle={{ gap: spacing[4] }}
        contentContainerStyle={{ padding: spacing.gutter, flexGrow: 1 }} ItemSeparatorComponent={() => <View style={{ height: spacing[5] }} />}
        onEndReached={() => { if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage(); }} onEndReachedThreshold={0.6}
        ListEmptyComponent={<EmptyState title={t('capture.surface.similarEmpty')} body={t('capture.surface.similarEmptyBody')} />}
        ListFooterComponent={query.isFetchingNextPage ? <Spinner /> : null}
        renderItem={({ item }) => <View style={{ flex: 1, minWidth: 0, gap: spacing[2] }}>
          <ProductCard product={item} returnTo="/rooms/capture-review" />
          <Button testID={`capture-similar-add-${item.slug}`} size="sm" variant={picked?.productId === item.id ? 'primary' : 'secondary'} disabled={picked?.productId === item.id}
            accessibilityLabel={t('capture.surface.addLabel', { product: item.name })}
            onPress={() => {
              if (!setSurfacePick(cls, { productId: item.id, name: item.name })) { toast.show(t('capture.surface.pickLimit')); return; }
              announce(t('capture.surface.pickedAnnounce', { product: item.name, name }));
              router.back();
            }}>
            {t(picked?.productId === item.id ? 'capture.surface.selected' : 'capture.surface.add')}
          </Button>
        </View>} />}
  </Screen>;
}

export default function CaptureSimilar() {
  const { cls } = useLocalSearchParams<{ cls?: string }>();
  // The row is memory-only: after a discard, an unknown class or a removed row there is nothing to pick for.
  const row = useCaptureStore((state) => state.meta?.surfaceSuggestions?.find((r) => r.cls === cls && !state.surfaceDismissed.includes(r.cls)));
  const objects = useCaptureStore((state) => state.input?.capturedObjects);
  // Cushions that all stood on a bed list pillows (once that catalogue slug exists); everything else keeps the class's own slug.
  const slug = row ? surfaceRowSlugFor(row, objects ?? []) : undefined;
  if (!row || !slug) return <Redirect href="/rooms/capture-review" />;
  return <SimilarList cls={row.cls} slug={slug} />;
}
