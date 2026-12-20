import { Linking, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { WEB_URL } from '../config';
import { colors, spacing, typography } from '../theme';
import { Checkbox } from '../ui';

/**
 * The consent checkbox and the privacy-notice link are separate controls: a link nested in the checkbox label is not
 * reachable by VoiceOver/TalkBack, because the whole row is one accessible checkbox.
 */
export function PrivacyConsent({ checked, onChange, seller = false }: { checked: boolean; onChange: (checked: boolean) => void; seller?: boolean }) {
  const { t } = useTranslation();
  const prefix = t('register.privacyPrefix');
  const link = t('register.privacyLink');
  const suffix = seller ? t('register.privacySuffixSeller') : t('register.privacySuffix');
  const terms = t('register.termsLink');
  const docLink = (testID: string, label: string, path: string) =>
    <Pressable testID={testID} accessibilityRole="link" accessibilityLabel={label} hitSlop={8}
      onPress={() => { void Linking.openURL(`${WEB_URL}${path}`); }}
      style={{ minHeight: 44, justifyContent: 'center', paddingLeft: 44 + spacing[2] }}>
      <Text style={{ color: colors.emerald[600], textDecorationLine: 'underline', fontSize: typography.sizes[14] }}>{label}</Text>
    </Pressable>;
  return <View>
    <Checkbox testID="register-privacy" label={`${prefix ? `${prefix} ` : ''}${link}${suffix}`} checked={checked} onChange={onChange} />
    {docLink('register-privacy-link', link, '/privacy')}
    {/* App Store 1.2: the terms of use (zero tolerance for objectionable content) are accepted at sign-up. */}
    {docLink('register-terms-link', terms, '/terms')}
    {seller && docLink('register-seller-link', t('register.sellerLink'), '/seller-agreement')}
  </View>;
}
