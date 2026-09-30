import { ApiError } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { registerUser } from '../../../account/account.api';
import { validateRegistration } from '../../../account/model';
import { PrivacyConsent } from '../../../account/PrivacyConsent';
import { safeReturnTo } from '../../../auth/returnTo';
import { useSession } from '../../../auth/session';
import { colors, spacing } from '../../../theme';
import { AppBar, Button, Checkbox, Field, Screen, toast } from '../../../ui';

export default function RegisterUser() {
  const { t } = useTranslation();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const adoptTokens = useSession((s) => s.adoptTokens);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [privacy, setPrivacy] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = validateRegistration(name, email, password, privacy);
  async function submit() {
    setSubmitted(true);
    if (!Object.values(valid).every(Boolean) || busy) return;
    setBusy(true); setEmailError(''); setError('');
    try {
      const pair = await registerUser({ name: name.trim(), email: email.trim(), password, privacyConsent: true, marketingConsent: marketing });
      await adoptTokens(pair);
      toast.show(t('register.user.note'));
      router.replace(safeReturnTo(returnTo) as '/');
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'EMAIL_TAKEN') setEmailError(t('account.emailTaken'));
      else setError(t('common.error'));
    } finally { setBusy(false); }
  }
  return <Screen scroll padded={false}><AppBar title={t('auth.register')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4], paddingBottom: spacing[8] }}>
      <Field testID="register-name" label={t('fields.name')} value={name} onChangeText={setName} autoComplete="name" error={submitted && !valid.name ? t('account.nameInvalid') : undefined} />
      <Field testID="register-email" label={t('fields.email')} value={email} onChangeText={(value) => { setEmail(value); setEmailError(''); }} autoCapitalize="none" keyboardType="email-address" autoComplete="email" error={emailError || (submitted && !valid.email ? t('account.emailInvalid') : undefined)} />
      <Field testID="register-password" label={t('fields.password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" hint={t('fields.passwordHint')} error={submitted && !valid.password ? t('fields.passwordHint') : undefined} />
      <PrivacyConsent checked={privacy} onChange={setPrivacy} />
      {submitted && !privacy && <Text style={{ color: colors.danger }}>{t('account.consentRequired')}</Text>}
      <Checkbox label={t('register.marketing')} checked={marketing} onChange={setMarketing} />
      {!!error && <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>{error}</Text>}
      <Button testID="register-submit" block loading={busy} onPress={() => { void submit(); }}>{t('auth.register')}</Button>
    </View>
  </Screen>;
}
