import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { Button, ListGroup } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from './unreadSentences';
import { useVendorModelsCard } from './vendorModels.api';
import { VendorModelRow } from './VendorModelRow';

/**
 * OC-37 §3: "Modellerim" on the vendor's home: running and recent models across all products. Nothing while the list is
 * empty, the feature is closed for this vendor, or the read failed before it ever answered: the home is never held up by it.
 */
export function VendorModelsCard({ approved, released = VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED }: { approved: boolean; released?: boolean }) {
  const { t } = useTranslation();
  const { data, dataUpdatedAt } = useVendorModelsCard(released && approved);
  if (!released || !approved || !data || data.items.length === 0) return null;
  return <View testID="vendor-models-card" style={{ gap: spacing[2] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('objectCapture.models.title')}</Text>
    <ListGroup>{data.items.map((item) => <VendorModelRow key={item.productId} item={item} now={dataUpdatedAt} />)}</ListGroup>
    {data.total > data.items.length && <Button testID="vendor-models-all" variant="secondary" onPress={() => router.push('/vendor-models')}>{t('objectCapture.models.seeAll')}</Button>}
  </View>;
}
