import { unwrap, type ProductDetail } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { client } from '../../api/client';
import { cardFromDetail, recordRecentlyViewed } from '../../catalog/searchState';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, Screen, Spinner } from '../../ui';

export default function ProductPlaceholder() {
  const { slug } = useLocalSearchParams<{ slug?: string }>();
  const { t } = useTranslation();
  const product = useQuery({ queryKey: ['product', slug], enabled: !!slug, queryFn: () => unwrap<ProductDetail>(client.GET('/api/v1/products/{slug}', { params: { path: { slug: slug ?? '' } } })) });
  useEffect(() => { if (product.data) void recordRecentlyViewed(cardFromDetail(product.data)); }, [product.data]);
  return <Screen padded={false}><AppBar title={product.data?.name ?? t('nav.discover')} back safeArea={false} /><View style={{ flex: 1, padding: spacing.gutter, gap: spacing[4] }}>
    {product.isPending ? <Spinner /> : product.isError ? <><Text style={{ color: colors.danger }}>{t('common.error')}</Text><Button onPress={() => { void product.refetch(); }}>{t('common.retry')}</Button></> : <>
      <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[24], fontWeight: typography.weights.bold }}>{product.data.name}</Text>
      <Text style={{ color: colors.ink[700] }}>{t('mobile.productComing')}</Text>
    </>}
  </View></Screen>;
}
