import { Linking, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { WEB_URL } from '../config';
import { colors } from '../theme';
import { Checkbox } from '../ui';

export function PrivacyConsent({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const { t } = useTranslation();
  const prefix = t('register.privacyPrefix');
  const link = t('register.privacyLink');
  const suffix = t('register.privacySuffix');
  return <Checkbox testID="register-privacy" label={`${prefix ? `${prefix} ` : ''}${link}${suffix}`} checked={checked} onChange={onChange}>
    {prefix ? `${prefix} ` : ''}<Text accessibilityRole="link" style={{ color: colors.emerald[600], textDecorationLine: 'underline' }}
      onPress={(event) => { event.stopPropagation(); void Linking.openURL(`${WEB_URL}/privacy`); }}>{link}</Text>{suffix}
  </Checkbox>;
}
