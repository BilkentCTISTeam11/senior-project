import { useTranslation } from 'react-i18next';
import { Linking } from 'react-native';
import { SUPPORT_EMAIL, WEB_URL } from '../config';
import { ListRow, toast } from '../ui';

/**
 * TF-11 (App Review 1.2 and 5.1.1(i)): published contact and the privacy notice, reachable from the profile by everyone,
 * guests included. The address comes from EXPO_PUBLIC_SUPPORT_EMAIL (default info@renoda.app).
 */
/** The published legal pages (web, public), in reading order. */
const LEGAL_PAGES = [
  ['terms', '/terms'],
  ['community', '/community-rules'],
  ['ai', '/ai-notice'],
  ['licenses', '/licenses'],
  ['imprint', '/imprint'],
] as const;

export function SupportRows({ privacy = true }: { privacy?: boolean }) {
  const { t } = useTranslation();
  const open = (url: string) => { void Linking.openURL(url).catch(() => toast.show(t('common.error'))); };
  return <>
    <ListRow title={t('settings.support.row')} subtitle={SUPPORT_EMAIL} onPress={() => open(`mailto:${SUPPORT_EMAIL}`)} />
    {privacy && <ListRow title={t('settings.support.privacy')} onPress={() => open(`${WEB_URL.replace(/\/$/, '')}/privacy`)} />}
    {privacy && LEGAL_PAGES.map(([key, path]) =>
      <ListRow key={key} title={t(`settings.support.${key}`)} onPress={() => open(`${WEB_URL.replace(/\/$/, '')}${path}`)} />)}
  </>;
}
