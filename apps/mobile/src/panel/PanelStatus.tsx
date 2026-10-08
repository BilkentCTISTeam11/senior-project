import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, Spinner } from '../ui';
import { colors, spacing } from '../theme';

export function PanelStatus({ error, retry }: { error: string | null; retry: () => void }) {
  const { t } = useTranslation();
  return <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', gap: spacing[4], padding: spacing.gutter, backgroundColor: colors.ink[50] }}>
    {error ? <><Text accessibilityRole="alert" style={{ color: colors.ink[950], textAlign: 'center' }}>{error}</Text><Button onPress={retry}>{t('common.retry')}</Button></> : <><Spinner /><Text>{t('common.loading')}</Text></>}
  </View>;
}
