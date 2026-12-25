import { router } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, typography } from '../theme';

/** The category above the product name, opening that category's listing. */
export function ProductCategoryLink({ slug, name }: { slug: string; name: string }) {
  const { t } = useTranslation();
  return (
    <Pressable
      testID="product-category"
      accessibilityRole="link"
      accessibilityLabel={t('catalog.categoryLink', { name })}
      onPress={() => router.push({ pathname: '/search/results', params: { category: slug } })}
      style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}
    >
      <Text numberOfLines={1} style={{ color: colors.ink[500], fontSize: typography.sizes[14] }}>{name}</Text>
    </Pressable>
  );
}
