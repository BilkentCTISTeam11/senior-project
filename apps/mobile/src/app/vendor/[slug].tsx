import { router, useLocalSearchParams } from 'expo-router';
import { Linking, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { ProductCard } from '../../catalog/ProductCard';
import { rating } from '../../catalog/detail';
import { useVendor } from '../../catalog/queries';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, EmptyState, ListGroup, ListRow, Screen, Spinner } from '../../ui';

export default function VendorScreen() {
  const { slug } = useLocalSearchParams<{ slug?: string }>();
  const { t, i18n } = useTranslation();
  const vendor = useVendor(slug);
  const v = vendor.data;
  return <Screen padded={false}><AppBar title={v?.companyName ?? t('mobile.vendor')} back safeArea={false} />
    {vendor.isPending ? <Spinner /> : vendor.isError || !v ? <EmptyState title={t('mobile.vendorUnavailable')} body={t('common.error')} action={<Button onPress={() => router.back()}>{t('common.back')}</Button>} /> :
      <ScrollView testID="vendor-profile" contentContainerStyle={{ padding: spacing.gutter, gap: spacing[5] }}>
        <View style={{ gap: spacing[2] }}><Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{v.companyName}</Text><Text style={{ color: colors.ink[700] }}>{[rating(v.averageRating, v.ratingCount, i18n.language), t('vendorPublic.listings', { count: v.productCount })].filter(Boolean).join(' · ')}</Text>{!!v.websiteUrl && <Button variant="secondary" onPress={() => { void Linking.openURL(v.websiteUrl!); }}>{t('catalog.vendorSite')}</Button>}</View>
        {!!v.description && <Text style={{ color: colors.ink[700] }}>{v.description}</Text>}
        {!!v.locations.length && <View style={{ gap: spacing[2] }}><Text style={{ fontWeight: typography.weights.semibold }}>{t('mobile.locations')}</Text><ListGroup>{v.locations.map((location) => <ListRow key={location.id} title={location.name} meta={location.city} onPress={location.latitude !== null && location.longitude !== null ? () => router.push({ pathname: '/map', params: { vendor: v.slug, location: location.id } }) : undefined} />)}</ListGroup></View>}
        <Text style={{ fontWeight: typography.weights.semibold }}>{t('vendorPublic.products')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[4] }}>{v.products.map((item) => <View key={item.id} style={{ width: '47%' }}><ProductCard product={item} /></View>)}</View>
        {!v.products.length && <Text>{t('catalog.empty')}</Text>}
      </ScrollView>}
  </Screen>;
}
