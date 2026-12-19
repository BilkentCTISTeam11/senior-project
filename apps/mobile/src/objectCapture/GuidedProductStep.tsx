import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { Button, Card, Field, Spinner } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { isScannableProduct, type ScanProduct } from './model';
import type { useScanProducts } from './products.api';

/** The panel page that creates a product (`panel/tools.ts` newProduct): no product is made in the app (§2.2). */
export const NEW_PRODUCT_PANEL_PATH = '/vendor/products/new';

type ProductsQuery = ReturnType<typeof useScanProducts>;

/** The vendor's products a guided capture can be for (OBJECT products, every loaded page, one entry per id). */
export function scannableProducts(products: ProductsQuery): ScanProduct[] {
  return [...new Map((products.data?.pages ?? []).flatMap((page) => page.items).map((product) => [product.id, product])).values()]
    .filter(isScannableProduct);
}

/**
 * OC-15 P2 §2.2: the guided capture's product step, first on the screen: the ScanScreen picker's layout (search, one card per
 * scannable product, "load more") and "Yeni ürün", which opens the panel's new-product page. A `requestedId` (the route's
 * `productId`) is picked once, as if tapped, when it is found among the loaded pages (the next pages are loaded to find
 * it); not found: the picker as usual.
 */
export function GuidedProductStep({ products, requestedId, onPick }: {
  products: ProductsQuery; requestedId?: string; onPick: (product: ScanProduct) => void;
}) {
  const { t, i18n } = useTranslation();
  const [search, setSearch] = useState('');
  const all = scannableProducts(products);
  const shown = all.filter((product) => product.name.toLocaleLowerCase(i18n.language).includes(search.trim().toLocaleLowerCase(i18n.language)));
  const requested = useRef(requestedId ?? null);
  useEffect(() => {
    if (!requested.current || products.isPending) return;
    if (products.isError) { requested.current = null; return; }
    const match = all.find((product) => product.id.toLowerCase() === requested.current);
    if (match) { requested.current = null; onPick(match); }
    else if (products.hasNextPage) { if (!products.isFetchingNextPage) void products.fetchNextPage(); }
    else requested.current = null;
  }, [products, all, onPick]);
  const copy = (value: string) => <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{value}</Text>;
  return <Card testID="guided-product-step" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.guided.pickProduct')}</Text>
    <Field testID="guided-product-search" maxFontSizeMultiplier={MAX_FONT_SCALE} label={t('objectCapture.flow.search')} value={search} onChangeText={setSearch} />
    {copy(t('objectCapture.flow.loadedSearch'))}
    {products.isPending && <Spinner />}
    {products.isError && <Button accessibilityLabel={t('common.retry')} onPress={() => { void products.refetch(); }}>{t('common.retry')}</Button>}
    {!products.isPending && !shown.length && copy(t('objectCapture.flow.noProducts'))}
    {shown.map((product) => <View key={product.id} style={{ gap: spacing[2] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
        {product.thumbnailUrl && <Image source={{ uri: product.thumbnailUrl }} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          style={{ width: 64, height: 64, borderRadius: 8 }} contentFit="cover" />}
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flex: 1, fontWeight: typography.weights.semibold }}>{product.name}</Text>
      </View>
      <Button testID={`guided-product-${product.id}`} size="sm" accessibilityLabel={t('objectCapture.flow.selectProduct', { name: product.name })}
        onPress={() => onPick(product)}>{t('objectCapture.flow.select')}</Button>
    </View>)}
    {products.hasNextPage && <Button accessibilityLabel={t('objectCapture.flow.loadMore')} variant="secondary" loading={products.isFetchingNextPage}
      onPress={() => { void products.fetchNextPage(); }}>{t('objectCapture.flow.loadMore')}</Button>}
    <Button testID="guided-new-product" variant="secondary" accessibilityLabel={t('panel.tools.newProduct')}
      onPress={() => router.push({ pathname: '/vendor-panel', params: { path: NEW_PRODUCT_PANEL_PATH } })}>{t('panel.tools.newProduct')}</Button>
  </Card>;
}
