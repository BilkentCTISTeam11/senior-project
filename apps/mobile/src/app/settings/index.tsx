import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../api/client';
import { colors, spacing, typography } from '../../theme';
import { AppBar, ListGroup, ListRow, Screen } from '../../ui';

export default function Settings() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  return <Screen scroll padded={false}><AppBar title={t('settings.title')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      <Text style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('profile.account')}</Text>
      <ListGroup>
        <ListRow title={t('account.accountInfo')} onPress={() => router.push('/settings/account')} />
        {me.data?.role === 'END_USER' && <ListRow title={t('profile.plan')} onPress={() => router.push('/plans')} />}
        <ListRow title={t('settings.changePassword')} onPress={() => router.push('/settings/password')} />
      </ListGroup>
      <Text style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('account.appSection')}</Text>
      <ListGroup>
        <ListRow title={t('settings.language')} meta={t(`settings.languages.${i18n.language === 'en' ? 'en' : 'tr'}`)} onPress={() => router.push('/settings/language')} />
        <ListRow title={t('account.version')} meta={Constants.expoConfig?.version ?? '0.1.0'} plain />
      </ListGroup>
    </View>
  </Screen>;
}
