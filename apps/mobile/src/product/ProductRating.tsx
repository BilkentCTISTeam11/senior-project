import * as WebBrowser from 'expo-web-browser';
import { Pressable, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { productShareUrl } from '../catalog/detail';
import { colors, typography } from '../theme';

/** The product's average and review count under its name. The app has no review list, so pressing opens the web page's. */
export function ProductRating({ slug, average, count }: { slug: string; average: number; count: number }) {
  const { t, i18n } = useTranslation();
  if (!count) return null;
  const score = new Intl.NumberFormat(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(average);
  return (
    <Pressable
      testID="product-rating"
      accessibilityRole="link"
      accessibilityLabel={t('reviews.ratingLabel', { score, count })}
      onPress={() => { void WebBrowser.openBrowserAsync(`${productShareUrl(slug)}#reviews-product`); }}
      style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}
    >
      <Text style={{ color: colors.ink[700] }}>
        <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>★ {score}</Text>
        {` · ${t('reviews.ratingCount', { count })}`}
      </Text>
    </Pressable>
  );
}
