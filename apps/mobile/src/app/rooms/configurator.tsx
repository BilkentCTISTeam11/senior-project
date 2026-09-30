import { Redirect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';
import { useSession } from '../../auth/session';
import { AppBar, Screen } from '../../ui';

export default function ConfiguratorStub() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  if (!__DEV__ || status !== 'authenticated') return <Redirect href="/rooms" />;
  return <Screen><AppBar title={t('rooms.buildRoom')} back safeArea={false} /><Text>{t('rooms.nextBuild')}</Text></Screen>;
}
