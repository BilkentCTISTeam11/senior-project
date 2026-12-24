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
import { formatPrice, offerPriceFormat, priceUnitSuffix } from './catalog';
import { DisplayOnlyLabel } from './DisplayOnlyLabel';
import { IndicativeLabel } from './IndicativeLabel';
import { SetSaving, setSavingLabel } from './SetSaving';
import { familyPickerHidden, familyPriceFrom, isPickerMember, SWATCH_LIMIT, swatchesThatFit, type FamilySwatch } from './family';

/** CV2-05v-4: visible swatch face is 24 pt, the touch target around it 44 pt. */
const SWATCH_FACE = 24;
const SWATCH_SLOT = 44;

/**
 * The family swatches of a card (colour dots, text chips, photo thumbnails by the API's `chip`). A swatch opens that
 * member's own product screen; the card itself keeps opening the card's product. A swatch that does not match the
 * current listing filter is dimmed and not actionable. Rendered outside the card's tap targets (no nested buttons).
 *
 * One row only, so family cards keep the height of their neighbours: as many 44 pt slots as the card is wide (at most
 * `SWATCH_LIMIT` swatches); when the family has more options than fit, the last slot is a "+N" button that opens the card's
 * product, where the whole picker is.
 */
function FamilySwatches({ product }: { product: Product }) {
  const { t } = useTranslation();
  const [width, setWidth] = useState(0);
  const family = product.family;
  // CV2-04g S4: a spot family's size is chosen in the editor; the card keeps the "from" price and shows no swatches.
  if (!family || familyPickerHidden(family)) return null;
  const all = family.swatches.filter((swatch) => isPickerMember(swatch.axis)).slice(0, SWATCH_LIMIT);
  if (!all.length) return null;
  const swatches = width === 0 ? [] : swatchesThatFit(all, family.memberCount, Math.max(1, Math.floor(width / SWATCH_SLOT)));
  const more = Math.max(0, family.memberCount - swatches.length);
  return <View testID={`card-swatches-${product.slug}`} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ minHeight: SWATCH_SLOT, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' }}>
    {swatches.map((swatch) => <SwatchButton key={swatch.productId} swatch={swatch} current={swatch.productId === product.id} name={product.name} />)}
    {width > 0 && more > 0 && <Pressable testID={`card-swatch-more-${product.slug}`} accessibilityRole="button" accessibilityLabel={`${t('catalog.family.moreOptions', { count: more })}, ${product.name}`} onPress={() => { router.push({ pathname: '/product/[slug]', params: { slug: product.slug } }); }} style={{ minHeight: SWATCH_SLOT, minWidth: SWATCH_SLOT, paddingHorizontal: spacing[1], alignItems: 'center', justifyContent: 'center' }}>
      <Text accessible={false} style={{ color: colors.ink[700], fontSize: typography.sizes[12], fontWeight: typography.weights.medium }}>{t('catalog.family.more', { count: more })}</Text>
    </Pressable>}
  </View>;
}

function SwatchButton({ swatch, current, name }: { swatch: FamilySwatch; current: boolean; name: string }) {
  const { t } = useTranslation();
  const label = t('catalog.family.openOption', { name, label: swatch.label });
  const disabled = !swatch.matches;
  const text = swatch.chip === 'text';
  return <Pressable
    testID={`card-swatch-${swatch.slug}`}
    accessibilityRole="button"
    accessibilityLabel={disabled ? `${label} · ${t('catalog.family.notMatching')}` : label}
    accessibilityState={{ selected: current, disabled }}
    disabled={disabled}
    onPress={() => { router.push({ pathname: '/product/[slug]', params: { slug: swatch.slug } }); }}
    style={{ minHeight: 44, minWidth: 44, paddingHorizontal: text ? 2 : 0, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.35 : 1 }}
  >
    <View accessible={false} style={{
      minHeight: SWATCH_FACE, minWidth: SWATCH_FACE, maxWidth: 84, paddingHorizontal: text ? spacing[2] : 0, borderRadius: radii.pill, overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
      borderWidth: current ? 2 : 1, borderColor: current ? colors.emerald[500] : colors.ink[500],
      backgroundColor: swatch.chip === 'colour' && swatch.colourHex ? swatch.colourHex : text ? colors.white : colors.ink[100],
    }}>
      {swatch.chip === 'photo' && !!swatch.thumbnailUrl && <Image source={{ uri: swatch.thumbnailUrl }} cachePolicy="memory-disk" recyclingKey={swatch.productId} contentFit="cover" accessible={false} style={{ width: SWATCH_FACE, height: SWATCH_FACE }} />}
      {text && <Text accessible={false} numberOfLines={1} style={{ color: colors.ink[700], fontSize: typography.sizes[11], fontWeight: typography.weights.medium }}>{swatch.label}</Text>}
    </View>
  </Pressable>;
}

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
  // CV2-05v-4: "₺min'den" when the family's options differ in price, else the card's own price.
  const price = ((product.family && familyPriceFrom(product.family, product.currency, i18n.language, t, formatPrice)) ?? offerPriceFormat(product, i18n.language)(product.price)) + priceUnitSuffix(product.priceUnit);
  // S5: a display product reads "not for sale" instead of "Tahmini" (never both).
  const priceNote = product.displayOnly ? t('catalog.displayOnly') : product.priceIndicative ? t('catalog.indicative') : '';
  const cardLabel = `${product.name}, ${product.vendor.companyName}, ${price}${priceNote ? `, ${priceNote}` : ''}${setSavingLabel(product, i18n.language, t)}`;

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
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: spacing[2], marginTop: spacing[1] }}>
        <Text testID={`card-price-${product.slug}`} style={{ color: colors.ink[950], fontSize: typography.sizes[14], fontWeight: typography.weights.semibold }}>{price}</Text>
        {product.displayOnly ? <DisplayOnlyLabel testID={`display-only-${product.slug}`} /> : product.priceIndicative && <IndicativeLabel testID={`price-indicative-${product.slug}`} />}
      </View>
      <SetSaving product={product} />
    </Pressable>
    <FamilySwatches product={product} />
  </View>;
});
