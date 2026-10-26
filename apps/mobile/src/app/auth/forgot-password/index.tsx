import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { forgotPassword } from '../../../account/account.api';
import { colors, spacing } from '../../../theme';
import { AppBar, Button, Field, Screen } from '../../../ui';

export default function ForgotPassword() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || busy) return;
    setBusy(true); setError('');
    try {
      await forgotPassword(email.trim());
      router.replace({ pathname: '/auth/forgot-password/sent', params: { email: email.trim() } });
    } catch { setError(t('common.error')); }
    finally { setBusy(false); }
  }
  return <Screen scroll padded={false}><AppBar title={t('forgot.title')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[5] }}>
      <Text style={{ color: colors.ink[700] }}>{t('forgot.body')}</Text>
      <Field label={t('fields.email')} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
      {!!error && <Text style={{ color: colors.danger }}>{error}</Text>}
      <Button block loading={busy} disabled={!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())} onPress={() => { void submit(); }}>{t('forgot.send')}</Button>
      <Button block variant="ghost" onPress={() => router.replace('/auth/login')}>{t('account.backToSignIn')}</Button>
    </View>
  </Screen>;
}
