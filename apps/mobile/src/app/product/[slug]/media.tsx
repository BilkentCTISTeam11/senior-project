import { router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { FlatList, Pressable, Text, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { offerPriceFormat } from '../../../catalog/catalog';
import { variantPrice } from '../../../catalog/detail';
import { useProduct } from '../../../catalog/queries';
import { ProductViewer } from '../../../product/ProductViewer';
import { hasProduct3d } from '../../../product/viewer';
import { ARButton } from '../../../product/ARButton';
import { spacing, typography } from '../../../theme';

function ZoomPhoto({ uri, width, height }: { uri: string; width: number; height: number }) {
  const scale = useSharedValue(1);
  const start = useSharedValue(1);
  const pinch = Gesture.Pinch().onStart(() => { start.value = scale.value; }).onUpdate((event) => { scale.value = Math.min(4, Math.max(1, start.value * event.scale)); }).onEnd(() => { if (scale.value < 1.05) scale.value = 1; });
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return <GestureDetector gesture={pinch}><Animated.View style={[{ width, height, justifyContent: 'center' }, style]}><Image source={{ uri }} contentFit="contain" style={{ width, height }} /></Animated.View></GestureDetector>;
}

export default function MediaViewer() {
  const { slug, index, variant, mode } = useLocalSearchParams<{ slug?: string; index?: string; variant?: string; mode?: string }>();
  const { t, i18n } = useTranslation();
  const product = useProduct(slug);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const initial = Math.max(0, Number(index) || 0);
  const [current, setCurrent] = useState(initial);
  const [selectedMode, setSelectedMode] = useState(mode === '3d' ? '3d' : 'photos');
  const list = useRef<FlatList>(null);
  const onPage = (event: NativeSyntheticEvent<NativeScrollEvent>) => setCurrent(Math.round(event.nativeEvent.contentOffset.x / width));
  const p = product.data;
  const has3d = !!p && hasProduct3d(p);
  const show3d = has3d && selectedMode === '3d';
  return <View testID="media-viewer" style={{ flex: 1, backgroundColor: '#101010' }}>
    <StatusBar style="light" />
    <View style={{ position: 'absolute', zIndex: 2, top: insets.top + spacing[2], left: spacing[3] }}><Pressable testID="close-media" accessibilityRole="button" accessibilityLabel={t('common.close')} onPress={() => router.dismissTo({ pathname: '/product/[slug]', params: { slug: slug ?? '' } })} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><X size={26} color="#fff" /></Pressable></View>
    {has3d && <View style={{ position: 'absolute', zIndex: 2, top: insets.top + spacing[2], alignSelf: 'center', flexDirection: 'row', borderRadius: 24, backgroundColor: '#303030' }}>
      {(['photos', '3d'] as const).map((value) => <Pressable key={value} testID={`media-mode-${value}`} accessibilityRole="tab" aria-selected={(show3d ? '3d' : 'photos') === value} accessibilityState={{ selected: (show3d ? '3d' : 'photos') === value }} onPress={() => setSelectedMode(value)} style={{ minHeight: 44, minWidth: 64, paddingHorizontal: spacing[4], alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: (show3d ? '3d' : 'photos') === value ? '#505050' : 'transparent' }}><Text style={{ color: '#fff' }}>{t(value === '3d' ? 'productPreview.mode' : 'productPreview.photos')}</Text></Pressable>)}
    </View>}
    {show3d && p ? <View style={{ flex: 1, marginTop: insets.top + 64, marginBottom: insets.bottom }}><ProductViewer key={p.slug} slug={p.slug} /><ARButton product={p} inset /></View>
      : p && !!p.images.length && <FlatList testID="media-photos" ref={list} data={p.images} horizontal pagingEnabled showsHorizontalScrollIndicator={false} keyExtractor={(item) => item.id} initialScrollIndex={Math.min(current, p.images.length - 1)} getItemLayout={(_, itemIndex) => ({ length: width, offset: width * itemIndex, index: itemIndex })} onMomentumScrollEnd={onPage} renderItem={({ item }) => <ZoomPhoto uri={item.url} width={width} height={height} />} />}
    {p && !show3d && <View pointerEvents="none" style={{ position: 'absolute', bottom: spacing[6], left: spacing.gutter, right: spacing.gutter, gap: spacing[2] }}>{!!p.images.length && <Text style={{ color: '#fff', fontSize: typography.sizes[14] }}>{current + 1} / {p.images.length}</Text>}<Text style={{ color: '#fff', fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{p.name}</Text><Text testID="media-price" style={{ color: '#fff' }}>{offerPriceFormat(p, i18n.language)(variantPrice(p.price, p.variants.find((item) => item.id === variant)?.priceDelta))}</Text></View>}
  </View>;
}
