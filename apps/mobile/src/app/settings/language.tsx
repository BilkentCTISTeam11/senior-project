import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { updateMe } from '../../account/account.api';
import { useSession } from '../../auth/session';
import { settingsDestination } from '../../auth/roles';
import { setLanguage, type Language } from '../../i18n';
import { colors, spacing } from '../../theme';
import { AppBar, ListGroup, ListRow, Screen, toast } from '../../ui';

export default function LanguageSettings() {
  const { t, i18n } = useTranslation();
  const authenticated = useSession((s) => s.status === 'authenticated');
  const [busy, setBusy] = useState(false);
  async function choose(language: Language) {
    if (busy) return;
    setBusy(true);
    try {
      await setLanguage(language);
      if (authenticated) await updateMe({ locale: language });
      router.dismissTo(settingsDestination(useSession.getState().principal?.role));
    } catch { toast.show(t('common.error')); }
    finally { setBusy(false); }
  }
  return <Screen padded={false}><AppBar title={t('settings.language')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      <Text style={{ color: colors.ink[700] }}>{t('account.languageHint')}</Text>
      <ListGroup>{(['tr', 'en'] as const).map((language) => <ListRow key={language}
        title={t(`settings.languages.${language}`)} meta={i18n.language === language ? '✓' : undefined}
        metaIsDecorative accessibilityState={{ selected: i18n.language === language }}
        onPress={() => { void choose(language); }} />)}</ListGroup>
    </View>
  </Screen>;
}
