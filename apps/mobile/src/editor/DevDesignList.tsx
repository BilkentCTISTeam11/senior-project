/**
 * DEV ONLY (M0-05 spike): lists the signed-in user's designs with a button to open each in the WebView
 * editor. Rendered on My Rooms only when __DEV__; the real My Rooms screen (M3) replaces it.
 */
import { unwrap } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { client } from '../api/client';
import { colors, radii, spacing, typography } from '../theme';
import { Button, Spinner } from '../ui';

interface DevDesign { id: string; name: string; version: number; itemCount?: number }

export function DevDesignList() {
  const { t } = useTranslation();
  const designs = useQuery({
    queryKey: ['designs', 'dev-list'],
    queryFn: () => unwrap<DevDesign[]>(client.GET('/api/v1/designs')),
  });
  return <View testID="dev-designs" style={{ gap: spacing[3], padding: spacing[4], borderRadius: radii.card, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.ink[300] }}>
    <Text style={{ color: colors.ink[950], fontSize: typography.sizes[15], fontWeight: typography.weights.semibold }}>{t('editor.dev.title')}</Text>
    <Text style={{ color: colors.ink[500], fontSize: typography.sizes[13] }}>{t('editor.dev.hint')}</Text>
    {designs.isPending && <Spinner />}
    {designs.isError && <Button variant="secondary" size="sm" onPress={() => { void designs.refetch(); }}>{t('common.retry')}</Button>}
    {designs.data?.length === 0 && <Text style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{t('editor.dev.empty')}</Text>}
    {designs.data?.map((design) => <View key={design.id} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.ink[950], fontSize: typography.sizes[14], fontWeight: typography.weights.medium }}>{design.name}</Text>
        <Text style={{ color: colors.ink[500], fontSize: typography.sizes[13] }}>{t('editor.dev.meta', { version: design.version, items: design.itemCount ?? 0 })}</Text>
      </View>
      <Button size="sm" accessibilityLabel={`${t('editor.dev.open')}: ${design.name}`} onPress={() => router.push(`/editor/${design.id}`)}>{t('editor.dev.open')}</Button>
    </View>)}
  </View>;
}
