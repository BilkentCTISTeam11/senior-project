import { Redirect } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../auth/session';
import { colors, spacing } from '../theme';
import { AppBar, Button, Spinner } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from './unreadSentences';
import { useVendorModels } from './vendorModels.api';
import { VendorModelRow } from './VendorModelRow';

/** OC-37 §3: every model of the vendor, paged. */
export function VendorModelsScreen({ released = VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED }: { released?: boolean }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const vendor = useSession((state) => state.principal?.role === 'VENDOR_USER');
  const query = useVendorModels(released && vendor);
  // Only a pull shows the spinner, not the poll.
  const [pulling, setPulling] = useState(false);
  if (!released || !vendor) return <Redirect href="/" />;
  // A page that grew between two reads can repeat a product: the first one stands.
  const items = [...new Map((query.data?.pages ?? []).flatMap((page) => page.items).reverse().map((item) => [item.productId, item])).values()].reverse();
  return <View style={{ flex: 1, backgroundColor: colors.ink[50], paddingLeft: insets.left, paddingRight: insets.right }}>
    <AppBar title={t('objectCapture.models.title')} back />
    <FlatList testID="vendor-models-list" data={items} extraData={query.dataUpdatedAt} keyExtractor={(item) => item.productId} renderItem={({ item }) => <VendorModelRow item={item} now={query.dataUpdatedAt} />}
      refreshing={pulling} onRefresh={() => { setPulling(true); void query.refetch().finally(() => setPulling(false)); }}
      contentContainerStyle={{ paddingBottom: insets.bottom + spacing[6] }}
      ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: colors.ink[200] }} />}
      ListEmptyComponent={<View style={{ padding: spacing.gutter, gap: spacing[3] }}>
        {query.isPending ? <Spinner /> : query.isError ? <>
          <Text accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('common.error')}</Text>
          <Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button>
        </> : <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.models.empty')}</Text>}
      </View>}
      ListFooterComponent={query.hasNextPage ? <View style={{ padding: spacing.gutter }}>
        <Button testID="vendor-models-more" variant="secondary" loading={query.isFetchingNextPage} onPress={() => { void query.fetchNextPage(); }}>{t('objectCapture.models.more')}</Button>
      </View> : null} />
  </View>;
}
