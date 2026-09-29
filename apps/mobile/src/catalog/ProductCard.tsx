import type { ProductCard as Product } from '@keyif/api-client';
import { router, usePathname } from 'expo-router';
import { Image } from 'expo-image';
import { Box, Heart, ImageIcon } from 'lucide-react-native';
import { memo, useRef, useState } from 'react';
import { FlatList, Pressable, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import { requireAuth } from '../auth/requireAuth';
import { colors, radii, spacing, typography } from '../theme';
import { useFavoriteIds, useToggleFavorite } from './favorites';
import { formatPrice } from './catalog';

export const ProductCard = memo(function ProductCard({ product, returnTo }: { product: Product; returnTo?: string }) {
  const { t, i18n } = useTranslation();
  const [width, setWidth] = useState(0);
  const [photoIndex, setPhotoIndex] = useState(0);
  const lastSwipe = useRef(0);
  const images = product.images.length ? product.images.map((image) => image.url) : product.thumbnailUrl ? [product.thumbnailUrl] : [];
  const favoriteIds = useFavoriteIds();
  const toggle = useToggleFavorite();
  const pathname = usePathname();
  const signedIn = useSession((state) => state.status === 'authenticated');
  const favorited = favoriteIds.data?.includes(product.id) ?? false;
  const price = formatPrice(product.price, product.currency, i18n.language);
  const cardLabel = `${product.name}, ${product.vendor.companyName}, ${price}`;

  const open = () => {
    if (Date.now() - lastSwipe.current < 300) return;
    router.push({ pathname: '/product/[slug]', params: { slug: product.slug } });
  };
  const finishSwipe = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    lastSwipe.current = Date.now();
    if (width) setPhotoIndex(Math.round(event.nativeEvent.contentOffset.x / width));
  };
  const onFavorite = () => {
    if (!signedIn) { requireAuth('favorites', returnTo ?? pathname); return; }
    toggle.mutate({ productId: product.id, favorited });
  };

  return <View testID={`product-card-${product.slug}`} style={{ flex: 1, minWidth: 0 }}>
    <View testID={`product-image-frame-${product.slug}`} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: radii.card, backgroundColor: colors.ink[100], overflow: 'hidden' }}>
      {images.length && width ? <FlatList
        testID={`product-photos-${product.slug}`}
        data={images}
        horizontal
        pagingEnabled
        directionalLockEnabled
        nestedScrollEnabled
        showsHorizontalScrollIndicator={false}
        keyExtractor={(_, index) => String(index)}
        getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
        onScroll={(event) => { if (width) setPhotoIndex(Math.round(event.nativeEvent.contentOffset.x / width)); }}
        scrollEventThrottle={32}
        onScrollBeginDrag={() => { lastSwipe.current = Date.now(); }}
        onScrollEndDrag={finishSwipe}
        onMomentumScrollEnd={finishSwipe}
        renderItem={({ item, index }) => <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={cardLabel} style={{ width, height: '100%' }}>
          <Image source={{ uri: item }} cachePolicy="memory-disk" contentFit="cover" transition={120} style={{ width: '100%', height: '100%' }} accessibilityLabel={t('mobile.productPhoto', { index: index + 1, count: images.length, name: product.name })} />
        </Pressable>}
      /> : <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={cardLabel} style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ImageIcon size={25} color={colors.ink[500]} /><Text style={{ color: colors.ink[500], fontSize: typography.sizes[13] }}>{t('catalog.noPhoto')}</Text></Pressable>}
      {product.has3d && <View style={{ position: 'absolute', top: spacing[2], right: spacing[2], flexDirection: 'row', alignItems: 'center', gap: 3, padding: 4, borderRadius: radii.sm, backgroundColor: colors.ink[950] }}><Box size={12} color={colors.white} /><Text style={{ color: colors.white, fontSize: typography.sizes[11] }}>3D</Text></View>}
      <Pressable testID={`favorite-${product.slug}`} onPress={onFavorite} accessibilityRole="button" accessibilityLabel={t(favorited ? 'catalog.removeFromFavorites' : 'catalog.addToFavorites')} accessibilityState={{ selected: favorited }} style={{ position: 'absolute', top: spacing[1], left: spacing[1], minWidth: 44, minHeight: 44, borderRadius: radii.pill, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' }}><Heart size={20} color={favorited ? colors.copper[600] : colors.ink[700]} fill={favorited ? colors.copper[600] : colors.transparent} /></Pressable>
      {images.length > 1 && <View style={{ pointerEvents: 'none', position: 'absolute', bottom: spacing[2], alignSelf: 'center', flexDirection: 'row', gap: spacing[1] }}>{images.slice(0, 5).map((_, index) => <View key={index} testID={`photo-dot-${product.slug}-${index}`} accessibilityState={{ selected: index === photoIndex }} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: index === photoIndex ? colors.ink[950] : colors.white }} />)}</View>}
    </View>
    <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={cardLabel} style={{ paddingTop: spacing[2], minHeight: 68 }}>
      <Text numberOfLines={2} style={{ color: colors.ink[950], fontSize: typography.sizes[15], fontWeight: typography.weights.semibold }}>{product.name}</Text>
      <Text numberOfLines={1} style={{ color: colors.ink[500], fontSize: typography.sizes[12], marginTop: 2 }}>{product.vendor.companyName}</Text>
      <Text style={{ color: colors.ink[950], fontSize: typography.sizes[14], fontWeight: typography.weights.semibold, marginTop: spacing[1] }}>{price}</Text>
    </Pressable>
  </View>;
});
