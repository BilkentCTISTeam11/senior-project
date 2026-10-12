import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, Platform, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { forgotPassword } from '../../../account/account.api';
import { colors, spacing } from '../../../theme';
import { AppBar, Button, Screen, toast } from '../../../ui';

export default function ForgotSent() {
  const { t } = useTranslation();
  const { email = '' } = useLocalSearchParams<{ email?: string }>();
  const [cooldown, setCooldown] = useState(30);
  const [busy, setBusy] = useState(false);
  const [mailAvailable, setMailAvailable] = useState(Platform.OS === 'android');
  useEffect(() => {
    if (Platform.OS === 'web') return;
    if (Platform.OS === 'android') return;
    void Linking.canOpenURL('message://').then(setMailAvailable).catch(() => setMailAvailable(false));
  }, []);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  async function resend() {
    if (!email || cooldown || busy) return;
    setBusy(true);
    try { await forgotPassword(email); setCooldown(30); toast.show(t('account.linkResent')); }
    catch { toast.show(t('common.error')); }
    finally { setBusy(false); }
  }
  return <Screen padded={false}><AppBar title={t('forgot.sentTitle')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[5] }}>
      <Text style={{ color: colors.ink[700] }}>{t('forgot.sentBody', { email })}</Text>
      <Text style={{ color: colors.ink[700] }}>{t('account.resetInBrowser')}</Text>
      {mailAvailable && <Button block variant="secondary" onPress={() => { void Linking.openURL(Platform.OS === 'ios' ? 'message://' : 'mailto:'); }}>{t('forgot.openMail')}</Button>}
      <Button block variant="secondary" loading={busy} disabled={cooldown > 0 || !email} onPress={() => { void resend(); }}>{cooldown ? t('account.resendIn', { seconds: cooldown }) : t('forgot.resend')}</Button>
      <Button block onPress={() => router.replace('/auth/login')}>{t('account.backToSignIn')}</Button>
    </View>
  </Screen>;
}
