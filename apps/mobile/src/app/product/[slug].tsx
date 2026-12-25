import { router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import * as WebBrowser from 'expo-web-browser';
import { Heart, Share2 } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Share, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { requireAuth } from '../../auth/requireAuth';
import { formatPrice, offerPriceFormat, priceUnitSuffix } from '../../catalog/catalog';
import { AddToCartButton } from '../../catalog/AddToCartButton';
import { DisplayOnlyLabel } from '../../catalog/DisplayOnlyLabel';
import { IndicativeLabel } from '../../catalog/IndicativeLabel';
import { SetContents } from '../../catalog/SetContents';
import { SetSaving } from '../../catalog/SetSaving';
import { ProductCreditsSection } from '../../catalog/CreditLines';
import { canInquire, detailPriceUnit, dimensions, productShareUrl, rating, variantPrice } from '../../catalog/detail';
import { FamilyPicker } from '../../catalog/FamilyPicker';
import { familyIsEffective, familyPickerHidden } from '../../catalog/family';
import { RECESS_FLAT_CEILING_ALLOWANCE } from '@keyif/scene-engine';
import { useFavoriteIds, useToggleFavorite } from '../../catalog/favorites';
import { useProduct } from '../../catalog/queries';
import { cardFromDetail, recordRecentlyViewed } from '../../catalog/searchState';
import { productModular } from '../../product/configure';
import { hasProduct3d } from '../../product/viewer';
import { locationForCity } from '../../location/locationForCity';
import { useLocationStore } from '../../location/location.store';
import { ARButton } from '../../product/ARButton';
import { ProductCategoryLink } from '../../product/ProductCategoryLink';
import { ProductRating } from '../../product/ProductRating';
import { colors, radii, spacing, typography } from '../../theme';
import { AppBar, Button, Chip, IconButton, Screen } from '../../ui';

export default function ProductScreen() {
  const { slug, swap, name: swapName } = useLocalSearchParams<{ slug?: string; swap?: string; name?: string }>();
  const { t, i18n } = useTranslation();
  // LOC-03: the vendor card names the store in the user's chosen city when there is one.
  const chosenCity = useLocationStore((state) => state.city);
  const product = useProduct(slug);
  const favorites = useFavoriteIds();
  const toggleFavorite = useToggleFavorite();
  const signedIn = useSession((state) => state.status === 'authenticated');
  const [selectedVariant, setSelectedVariant] = useState<string | null>(null);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [photoWidth, setPhotoWidth] = useState(0);
  useEffect(() => { if (product.data) void recordRecentlyViewed(cardFromDetail(product.data)); }, [product.data]);
  const p = product.data;
  // CV2-05v-4: choosing a family option replaces this screen with the sibling's slug, so the per-product view state
  // (tint choice, gallery position) starts clean whenever the shown product changes.
  const shownSlug = p?.slug;
  const [seenSlug, setSeenSlug] = useState(shownSlug);
  if (shownSlug !== seenSlug) { setSeenSlug(shownSlug); setSelectedVariant(null); setPhotoIndex(0); }
  const family = p?.family && familyIsEffective(p.family) ? p.family : null;
  // CV2-04g S4: a spot family's size is chosen in the editor, so the screen shows the product it was opened for and no picker.
  const sizeInEditor = family !== null && familyPickerHidden(family);
  const needsDrop = !!p && p.categorySlug === 'spot' && p.currentValidatedAsset?.recessShape === 'CIRCLE' && p.resolvedRecessDepth > RECESS_FLAT_CEILING_ALLOWANCE + 1e-7;
  const variant = p?.variants.find((item) => item.id === selectedVariant);
  const price = p ? offerPriceFormat(p, i18n.language)(variantPrice(p.price, variant?.priceDelta)) + priceUnitSuffix(detailPriceUnit(p)) : '';
  const favorited = !!p && (favorites.data?.includes(p.id) ?? false);
  const onFavorite = () => {
    if (!p) return;
    if (!signedIn) { requireAuth('favorites', `/product/${p.slug}`); return; }
    toggleFavorite.mutate({ productId: p.id, favorited });
  };
  const onPage = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (photoWidth) setPhotoIndex(Math.round(event.nativeEvent.contentOffset.x / photoWidth));
  };
  const headerActions = p && <>
    <IconButton testID="share-product" accessibilityLabel={t('mobile.shareProduct')} icon={<Share2 size={21} color={colors.ink[950]} />} onPress={() => { void Share.share({ url: productShareUrl(p.slug), message: productShareUrl(p.slug) }); }} />
    <IconButton testID="product-favorite" accessibilityLabel={t(favorited ? 'catalog.removeFromFavorites' : 'catalog.addToFavorites')} accessibilityState={{ selected: favorited }} icon={<Heart size={21} color={colors.copper[600]} fill={favorited ? colors.copper[600] : colors.transparent} />} onPress={onFavorite} />
  </>;
  return <Screen padded={false}>
    <AppBar title={p?.name ?? (swap && swapName ? swapName.slice(0, 120) : t('nav.discover'))} back safeArea={false} actions={headerActions} />
    {product.isPending ? <View testID="product-skeleton" style={{ padding: spacing.gutter, gap: spacing[5] }}><View style={{ height: 260, backgroundColor: colors.ink[100] }} /><View style={{ width: '70%', height: 28, backgroundColor: colors.ink[100] }} /><View style={{ width: '35%', height: 20, backgroundColor: colors.ink[100] }} /></View>
      : product.isError || !p ? <View style={{ flex: 1, padding: spacing.gutter, gap: spacing[4] }}><Text>{t('mobile.productUnavailable')}</Text><Button onPress={() => router.back()}>{t('common.back')}</Button></View>
      : <>
        <ScrollView testID="product-detail" contentContainerStyle={{ paddingBottom: spacing[8] }}>
          <View testID="product-gallery-frame" onLayout={(event) => setPhotoWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: 4 / 3, backgroundColor: colors.ink[100] }}>
            {hasProduct3d(p) && <Pressable testID="product-3d-badge" accessibilityRole="button" accessibilityLabel={t('productPreview.open')} onPress={() => router.push({ pathname: '/product/[slug]/media', params: { slug: p.slug, mode: '3d', variant: selectedVariant ?? '' } })} style={{ position: 'absolute', zIndex: 2, top: spacing[3], right: spacing[3], minHeight: 44, minWidth: 44, paddingHorizontal: spacing[3], alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white, borderRadius: radii.pill }}><Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('productPreview.mode')}</Text></Pressable>}
            {p.images.length && photoWidth ? <ScrollView testID="product-gallery" key={p.slug} horizontal pagingEnabled style={{ width: photoWidth, height: photoWidth * 3 / 4 }} contentContainerStyle={{ height: photoWidth * 3 / 4 }} showsHorizontalScrollIndicator={false} onMomentumScrollEnd={onPage} onScroll={onPage} scrollEventThrottle={32}>{p.images.map((item, index) => <Pressable key={item.id} testID={`product-photo-${index}`} accessibilityRole="button" accessibilityLabel={t('mobile.productPhoto', { index: index + 1, count: p.images.length, name: p.name })} onPress={() => router.push({ pathname: '/product/[slug]/media', params: { slug: p.slug, index: String(index), variant: selectedVariant ?? '' } })} style={{ width: photoWidth, height: photoWidth * 3 / 4 }}><Image source={{ uri: item.url }} contentFit="cover" style={{ width: photoWidth, height: photoWidth * 3 / 4 }} /></Pressable>)}</ScrollView> : <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}><Text>{t('catalog.noPhoto')}</Text></View>}
            {p.images.length > 1 && <View pointerEvents="none" style={{ position: 'absolute', bottom: spacing[3], alignSelf: 'center', flexDirection: 'row', gap: spacing[2] }}>{p.images.map((image, index) => <View key={image.id} testID={`product-photo-dot-${index}`} accessibilityState={{ selected: index === photoIndex }} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: index === photoIndex ? colors.emerald[500] : colors.white }} />)}</View>}
          </View>
          <View style={{ padding: spacing.gutter, gap: spacing[5] }}>
            <View style={{ gap: spacing[2] }}>{p.category && <ProductCategoryLink slug={p.category.slug} name={p.category.name} />}<Text accessibilityRole="header" style={{ fontSize: typography.sizes[24], fontWeight: typography.weights.bold, color: colors.ink[950] }}>{p.name}</Text><ProductRating slug={p.slug} average={p.averageScore} count={p.reviewCount} /><View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: spacing[2] }}><Text testID="product-price" style={{ fontSize: typography.sizes[20], fontWeight: typography.weights.semibold, color: colors.ink[950] }}>{price}</Text>{p.displayOnly ? <DisplayOnlyLabel /> : p.priceIndicative && <IndicativeLabel />}</View><SetSaving product={p} /><Text style={{ color: colors.ink[500] }}>{dimensions(p, i18n.language)} · {t('catalog.anchor')}: {t(`catalog.anchors.${p.anchorType}`)}{needsDrop ? ` · ${t('catalog.family.needsDrop')}` : ''}</Text></View>
            <SetContents product={p} />
            {sizeInEditor && <Text testID="family-size-in-editor" style={{ color: colors.ink[700] }}>{t('catalog.family.sizeInEditor')}</Text>}
            {family && !sizeInEditor && <FamilyPicker family={family} selectedId={p.id} busy={product.isFetching} onSelect={(member) => {
              // `swap` makes the layout fade this replace instead of sliding a new screen in; `name` keeps the app bar title while the sibling loads.
              router.replace({ pathname: '/product/[slug]', params: { slug: member.slug, swap: '1', name: p.name } });
            }} />}
            {!!p.variants.length && <View style={{ gap: spacing[2] }}><Text style={{ fontWeight: typography.weights.semibold }}>{t('catalog.variants')}</Text><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}><Chip active={!selectedVariant} onPress={() => setSelectedVariant(null)}>{t('catalog.standard')}</Chip>{p.variants.map((item) => <Pressable key={item.id} testID={`variant-${item.id}`} accessibilityRole="button" accessibilityState={{ selected: selectedVariant === item.id }} onPress={() => setSelectedVariant(item.id)} style={{ minHeight: 44, paddingHorizontal: spacing[3], borderWidth: 1, borderColor: selectedVariant === item.id ? colors.emerald[500] : colors.ink[200], borderRadius: radii.pill, flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>{item.type === 'COLOUR' && /^#[0-9a-f]{6}$/i.test(item.value) && <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: item.value, borderWidth: 1, borderColor: colors.ink[200] }} />}<Text>{item.name}{item.priceDelta ? ` (${item.priceDelta > 0 ? '+' : ''}${formatPrice(item.priceDelta, p.currency, i18n.language)})` : ''}</Text></Pressable>)}</View><Text style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('catalog.variantsNote')}</Text></View>}
            <View style={{ borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.card, padding: spacing[3], gap: spacing[2] }}><Pressable testID="product-vendor" accessibilityRole="button" onPress={() => router.push({ pathname: '/vendor/[slug]', params: { slug: p.vendor.slug } })} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ fontWeight: typography.weights.semibold, color: colors.ink[950] }}>{p.vendor.companyName}</Text><Text style={{ color: colors.ink[500] }}>{[locationForCity(p.vendor.locations, chosenCity)?.city, rating(p.vendor.averageRating, p.vendor.ratingCount, i18n.language)].filter(Boolean).join(' · ')}</Text></Pressable><Button testID="product-show-map" variant="secondary" onPress={() => router.push({ pathname: '/map', params: { vendor: p.vendor.slug } })}>{t('map.showOnMap')}</Button></View>
            {!!p.description && <View style={{ gap: spacing[2] }}><Text style={{ fontWeight: typography.weights.semibold }}>{t('catalog.description')}</Text><Text style={{ color: colors.ink[700] }}>{p.description}</Text></View>}
            {([['colours', p.colours, 'catalog.colours'], ['materials', p.materials, 'catalog.materials'], ['styles', p.styleTags, 'mobile.styles']] as const).map(([key, values, label]) => values.length ? <View key={key} style={{ gap: spacing[1] }}><Text style={{ color: colors.ink[500] }}>{t(label)}</Text><Text style={{ color: colors.ink[950] }}>{values.join(', ')}</Text></View> : null)}
            {!!p.otherFromVendor.length && <View style={{ gap: spacing[3] }}><Text style={{ fontWeight: typography.weights.semibold }}>{t('catalog.otherFromVendor', { vendor: p.vendor.companyName })}</Text><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing[3] }}>{p.otherFromVendor.map((item) => <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={item.name} onPress={() => router.push({ pathname: '/product/[slug]', params: { slug: item.slug } })} style={{ width: 170, gap: spacing[1] }}><View style={{ height: 120, borderRadius: radii.card, backgroundColor: colors.ink[100], overflow: 'hidden' }}>{!!item.thumbnailUrl && <Image source={{ uri: item.thumbnailUrl }} contentFit="cover" style={{ width: 170, height: 120 }} />}</View><Text numberOfLines={2} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{item.name}</Text><Text style={{ color: colors.ink[700] }}>{formatPrice(item.price, item.currency, i18n.language)}</Text></Pressable>)}</ScrollView></View>}
            <ProductCreditsSection slug={p.slug} />
          </View>
        </ScrollView>
        <View style={{ padding: spacing.gutter, gap: spacing[2], borderTopWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }}>
          <ARButton product={p} />
          {!!p.asset?.glbUrl && <Button testID="place-in-saved-room" block onPress={() => { if (requireAuth('rooms', `/product/${p.slug}`)) router.push({ pathname: '/product/[slug]/place', params: { slug: p.slug } }); }}>{t('placement.savedRoom')}</Button>}
          {productModular(p) && <Button testID="configure-product" block variant="secondary" style={{ minHeight: 44 }} accessibilityLabel={t('modular.configureA11y', { name: p.name })} onPress={() => router.push({ pathname: '/product/[slug]/configure', params: { slug: p.slug } })}>{t('modular.configure')}</Button>}
          {p.commerceAvailable && !p.displayOnly && <AddToCartButton
            key={`${p.id}:${selectedVariant ?? ''}`}
            productId={p.id}
            slug={p.slug}
            variantId={selectedVariant}
            disabled={p.variants.length > 0 && !(selectedVariant && p.commerceVariantIds?.includes(selectedVariant))}
          />}
          {canInquire(p) && <Button testID="ask-vendor" variant="secondary" block onPress={() => router.push({ pathname: '/messages/new', params: { product: p.slug } })}>{t('messages.ask')}</Button>}
          {/* S5: no vendor-store link for a display product (not for sale anywhere). */}
          {!!p.externalUrl && !p.displayOnly && <Button testID="visit-vendor-store" variant={p.asset?.glbUrl ? 'secondary' : 'primary'} block onPress={() => { void WebBrowser.openBrowserAsync(p.externalUrl!); }}>{t('mobile.visitVendorStore')}</Button>}
        </View>
      </>}
  </Screen>;
}
