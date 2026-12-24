import { useRef, useState } from 'react';
import { ApiError } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { Text, View, type TextInput } from 'react-native';
import { useTranslation } from 'react-i18next';
import { MfaCodeStep } from '../../auth/MfaCodeStep';
import { isMfaSetUpNeeded, mfaTicketOf } from '../../auth/mfa';
import { useSession } from '../../auth/session';
import { safeReturnTo } from '../../auth/returnTo';
import { isCustomer, loginDestination, shellHome } from '../../auth/roles';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, Field, Screen } from '../../ui';
import { ErrorText } from '../../ui/ErrorText';

export default function LoginScreen() {
  const { t } = useTranslation();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  // M2c (GENEL-18): the password was right and the account has a sign-in code. In memory only.
  const [ticket, setTicket] = useState<string | null>(null);
  const [setUpNeeded, setSetUpNeeded] = useState(false);
  const [loading, setLoading] = useState(false);
  const passwordRef = useRef<TextInput>(null);
  const submittingRef = useRef(false);
  const login = useSession((state) => state.login);

  function enter() {
    const role = useSession.getState().principal?.role;
    const destination = loginDestination(role, returnTo);
    if (isCustomer(role)) router.replace(destination);
    else {
      // Login is a root-stack screen: discard the gate/thread and rebuild with the role home below it.
      if (router.canDismiss()) router.dismissAll();
      router.replace(shellHome(role));
      if (destination !== shellHome(role)) router.push(destination);
    }
  }

  async function submit() {
    if (submittingRef.current || !email.trim() || !password) return;
    submittingRef.current = true;
    setLoading(true);
    setError('');
    setSetUpNeeded(false);
    try {
      await login(email.trim(), password);
      enter();
    } catch (reason) {
      const asked = mfaTicketOf(reason);
      if (asked) setTicket(asked);
      else if (isMfaSetUpNeeded(reason)) setSetUpNeeded(true);
      else setError(reason instanceof ApiError && reason.code === 'INVALID_CREDENTIALS'
        ? t('login.invalidCredentials') : reason instanceof ApiError && reason.statusCode === 403 && reason.code === 'ACCOUNT_SUSPENDED'
          ? t('roleShell.accountSuspended') : reason instanceof ApiError && (reason.code === 'RATE_LIMITED' || reason.code === 'LOGIN_DELAYED')
            ? t('mfa.errors.RATE_LIMITED') : t('common.error'));
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  }

  if (ticket) {
    const restart = () => { setTicket(null); setPassword(''); };
    return <MfaCodeStep key={ticket} ticket={ticket} onDone={enter} onRestart={restart} onOtherAccount={() => { setEmail(''); restart(); }} />;
  }

  return <Screen scroll padded={false}><AppBar title={t('login.title')} back safeArea={false} /><View style={{ gap: spacing[5], paddingHorizontal: spacing.gutter }}>
    <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t('login.subtitle')}</Text>
    <Field testID="login-email" label={t('fields.email')} value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} spellCheck={false} keyboardType="email-address" autoComplete="email" returnKeyType="next" onSubmitEditing={() => passwordRef.current?.focus()} />
    <Field testID="login-password" inputRef={passwordRef} label={t('fields.password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" returnKeyType="go" onSubmitEditing={() => { void submit(); }} />
    {!!error && <Text accessibilityLiveRegion="polite" style={{ color: colors.danger, fontSize: typography.sizes[14] }}>{error}</Text>}
    {/* Mounted while empty (Android reads the change), with no height and no gap of its own. */}
    <ErrorText style={setUpNeeded ? { color: colors.ink[950], fontSize: typography.sizes[15] } : { height: 0, marginBottom: -spacing[5] }}>{setUpNeeded ? t('mfa.setUpInBrowser') : null}</ErrorText>
    <Button block loading={loading} disabled={!email.trim() || !password} onPress={() => { void submit(); }}>{t('auth.signIn')}</Button>
    <Button block variant="secondary" onPress={() => router.push({ pathname: '/auth/register', params: { returnTo: safeReturnTo(returnTo) } })}>{t('auth.register')}</Button>
    <Button block variant="ghost" onPress={() => router.push('/auth/forgot-password')}>{t('login.forgot')}</Button>
  </View></Screen>;
}
