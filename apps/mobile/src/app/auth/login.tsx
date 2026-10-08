import { useRef, useState } from 'react';
import { ApiError } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { Text, View, type TextInput } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { safeReturnTo } from '../../auth/returnTo';
import { isCustomer, loginDestination, shellHome } from '../../auth/roles';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, Field, Screen } from '../../ui';

export default function LoginScreen() {
  const { t } = useTranslation();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const passwordRef = useRef<TextInput>(null);
  const submittingRef = useRef(false);
  const login = useSession((state) => state.login);

  async function submit() {
    if (submittingRef.current || !email.trim() || !password) return;
    submittingRef.current = true;
    setLoading(true);
    setError('');
    try {
      await login(email.trim(), password);
      const role = useSession.getState().principal?.role;
      const destination = loginDestination(role, returnTo);
      if (isCustomer(role)) router.replace(destination);
      else {
        // Login is a root-stack screen: discard the gate/thread and rebuild with the role home below it.
        if (router.canDismiss()) router.dismissAll();
        router.replace(shellHome(role));
        if (destination !== shellHome(role)) router.push(destination);
      }
    } catch (reason) {
      setError(reason instanceof ApiError && reason.code === 'INVALID_CREDENTIALS'
        ? t('login.invalidCredentials') : reason instanceof ApiError && reason.statusCode === 403 && reason.code === 'ACCOUNT_SUSPENDED'
          ? t('roleShell.accountSuspended') : t('common.error'));
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  }

  return <Screen scroll padded={false}><AppBar title={t('login.title')} back safeArea={false} /><View style={{ gap: spacing[5], paddingHorizontal: spacing.gutter }}>
    <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('login.subtitle')}</Text>
    <Field testID="login-email" label={t('fields.email')} value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} spellCheck={false} keyboardType="email-address" autoComplete="email" returnKeyType="next" onSubmitEditing={() => passwordRef.current?.focus()} />
    <Field testID="login-password" inputRef={passwordRef} label={t('fields.password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" returnKeyType="go" onSubmitEditing={() => { void submit(); }} />
    {!!error && <Text accessibilityLiveRegion="polite" style={{ color: colors.danger, fontSize: typography.sizes[14] }}>{error}</Text>}
    <Button block loading={loading} disabled={!email.trim() || !password} onPress={() => { void submit(); }}>{t('auth.signIn')}</Button>
    <Button block variant="secondary" onPress={() => router.push({ pathname: '/auth/register', params: { returnTo: safeReturnTo(returnTo) } })}>{t('auth.register')}</Button>
    <Button block variant="ghost" onPress={() => router.push('/auth/forgot-password')}>{t('login.forgot')}</Button>
  </View></Screen>;
}
