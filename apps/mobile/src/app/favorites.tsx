import { router } from 'expo-router';
import { Heart } from 'lucide-react-native';
import { useEffect } from 'react';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import { requireAuth } from '../auth/requireAuth';
import { ProductCard } from '../catalog/ProductCard';
import { useFavoriteIds } from '../catalog/favorites';
import { useFavorites } from '../catalog/queries';
import { colors, spacing } from '../theme';
import { AppBar, Button, EmptyState, Screen, Spinner } from '../ui';

export default function FavoritesScreen() {
  const { t } = useTranslation();
  const status = useSession((state) => state.status);
  const authenticated = status === 'authenticated';
  const favorites = useFavorites();
  const ids = useFavoriteIds();
  useEffect(() => { if (status === 'guest') requireAuth('favorites', '/favorites'); }, [status]);
  const items = favorites.data?.filter((item) => ids.data?.includes(item.id) ?? true) ?? [];
  return <Screen padded={false}><AppBar title={t('favorites.title')} back safeArea={false} />
    {authenticated && (favorites.isPending ? <Spinner /> : favorites.isError ? <EmptyState title={t('common.error')} body={t('common.error')} action={<Button onPress={() => { void favorites.refetch(); }}>{t('common.retry')}</Button>} /> : <FlatList testID="favorites-list" data={items} numColumns={2} keyExtractor={(item) => item.id} columnWrapperStyle={{ gap: spacing[4] }} contentContainerStyle={{ padding: spacing.gutter, flexGrow: 1 }} ItemSeparatorComponent={() => <View style={{ height: spacing[5] }} />} renderItem={({ item }) => <ProductCard product={item} returnTo="/favorites" />} ListEmptyComponent={<EmptyState icon={<Heart size={32} color={colors.ink[300]} />} title={t('favorites.empty')} body={t('mobile.favoritesHint')} action={<Button onPress={() => router.push('/')}>{t('favorites.browse')}</Button>} />} />)}
  </Screen>;
}
