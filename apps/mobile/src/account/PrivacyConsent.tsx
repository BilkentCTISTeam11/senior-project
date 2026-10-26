import { Linking, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { WEB_URL } from '../config';
import { colors, spacing, typography } from '../theme';
import { Checkbox } from '../ui';

/**
 * The consent checkbox and the privacy-notice link are separate controls: a link nested in the checkbox label is not
 * reachable by VoiceOver/TalkBack, because the whole row is one accessible checkbox.
 */
export function PrivacyConsent({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const { t } = useTranslation();
  const prefix = t('register.privacyPrefix');
  const link = t('register.privacyLink');
  const suffix = t('register.privacySuffix');
  return <View>
    <Checkbox testID="register-privacy" label={`${prefix ? `${prefix} ` : ''}${link}${suffix}`} checked={checked} onChange={onChange} />
    <Pressable testID="register-privacy-link" accessibilityRole="link" accessibilityLabel={link} hitSlop={8}
      onPress={() => { void Linking.openURL(`${WEB_URL}/privacy`); }}
      style={{ minHeight: 44, justifyContent: 'center', paddingLeft: 44 + spacing[2] }}>
      <Text style={{ color: colors.emerald[600], textDecorationLine: 'underline', fontSize: typography.sizes[14] }}>{link}</Text>
    </Pressable>
  </View>;
}
