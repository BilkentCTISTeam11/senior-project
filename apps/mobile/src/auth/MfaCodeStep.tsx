import { ApiError } from '@keyif/api-client';
import { useFocusEffect, useNavigation } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Platform, Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Field, Screen } from '../ui';
import { focusAccessibility } from '../ui/announce';
import { ErrorText } from '../ui/ErrorText';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { cleanCode, ticketLifetimeMs } from './mfa';
import { useSession } from './session';

interface MfaCodeStepProps {
  ticket: string;
  onDone: () => void;
  /** The same person signs in again (the step ended, or the back arrow). */
  onRestart: () => void;
  onOtherAccount: () => void;
}

/** After this long without an answer the ways out come back. */
const SLOW_ANSWER_MS = 20_000;
/** Answers after which this ticket can never succeed. */
const ENDS_STEP = ['MFA_TICKET_INVALID', 'MFA_TOO_MANY_ATTEMPTS'];

/** True once `ms` have passed since it was set; null: not counting. Compared with the clock, so an app that slept is right at once. */
function useTimeUp(ms: number | null): boolean {
  const [timeUp, setTimeUp] = useState(false);
  useEffect(() => {
    if (ms === null) return;
    const until = Date.now() + ms;
    const timer = setInterval(() => {
      if (Date.now() < until) return;
      setTimeUp(true);
      clearInterval(timer);
    }, 1000);
    return () => { clearInterval(timer); setTimeUp(false); };
  }, [ms]);
  return timeUp;
}

/** The text for a refused code. `lost`: no answer, or one from a server that failed: the code may have been used up. */
function errorKey(error: unknown, recovery: boolean): string {
  if (!(error instanceof ApiError)) return 'common.error';
  if (error.code === 'NETWORK_ERROR' || error.statusCode >= 500) return recovery ? 'mfa.lostRecovery' : 'mfa.lost';
  if (error.code === 'MFA_CODE_INVALID') return recovery ? 'mfa.errors.recoveryInvalid' : 'mfa.errors.MFA_CODE_INVALID';
  if (error.code === 'ACCOUNT_SUSPENDED') return 'roleShell.accountSuspended';
  return error.code === 'RATE_LIMITED' ? 'mfa.errors.RATE_LIMITED' : 'common.error';
}

/**
 * GENEL-18 (M2c): the code step after the password, by the rules of the web's `MfaCodeStep` (GENEL-01). A recovery code can be used
 * instead. Give it the ticket as `key`: a new ticket is a new step.
 */
export function MfaCodeStep({ ticket, onDone, onRestart, onOtherAccount }: MfaCodeStepProps) {
  const { t } = useTranslation();
  const verify = useSession((state) => state.verifyMfa);
  const [recovery, setRecovery] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const timeUp = useTimeUp(useMemo(() => ticketLifetimeMs(ticket), [ticket]));
  const slow = useTimeUp(busy ? SLOW_ANSWER_MS : null);
  /** The check that runs; set at once, so a second submit before the next drawing finds it. */
  const request = useRef<AbortController | null>(null);
  // Leaving aborts the check: a late answer would sign the first account in after the person left for another one.
  useEffect(() => () => request.current?.abort(), []);

  const mayLeave = !busy || slow;
  // Android's back leads where the arrow leads; not while another screen lies over this one.
  useFocusEffect(useCallback(() => {
    if (Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { if (mayLeave) onRestart(); return true; });
    return () => subscription.remove();
  }, [mayLeave, onRestart]));
  // iOS's back swipe would leave the sign-in as a whole, also during a check that may already have used the code: only the arrow.
  const navigation = useNavigation();
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: false, fullScreenGestureEnabled: false });
    return () => navigation.setOptions({ gestureEnabled: true, fullScreenGestureEnabled: undefined });
  }, [navigation]);

  const answer = recovery ? value.trim() : cleanCode(value);
  const ready = recovery ? !!answer : /^\d{6}$/.test(answer);
  async function submit() {
    if (request.current || !ready) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await verify(ticket, recovery ? { recoveryCode: answer } : { code: answer }, controller.signal);
      if (!controller.signal.aborted) onDone();
    } catch (reason) {
      if (controller.signal.aborted) return;
      request.current = null;
      if (reason instanceof ApiError && ENDS_STEP.includes(reason.code)) setEnded(reason.code);
      else setError(t(errorKey(reason, recovery)));
      if (!recovery) setValue(''); // the next try needs the next code
      setBusy(false);
    }
  }

  const other = <Button testID="mfa-other-account" block variant="ghost" disabled={!mayLeave} onPress={onOtherAccount}>{t('mfa.otherAccount')}</Button>;
  // A code on its way when the time ends may still be accepted: wait for the answer.
  const over = !busy && (ended ?? (timeUp ? 'MFA_TICKET_INVALID' : null));

  return <Screen scroll padded={false} keyboardInsets>
    <AppBar title={t('mfa.code.title')} back onBack={onRestart} backDisabled={!mayLeave} safeArea={false} />
    <View style={{ gap: spacing[5], paddingHorizontal: spacing.gutter }}>
      {over ? <>
        <OverReason text={t(`mfa.errors.${over}`)} calm={over === 'MFA_TICKET_INVALID'} />
        <Button testID="mfa-restart" block onPress={onRestart}>{t('mfa.restart')}</Button>
      </> : <>
        <Text style={{ color: colors.ink[700], fontSize: typography.sizes[15] }}>{t(recovery ? 'mfa.code.recoveryBody' : 'mfa.code.body')}</Text>
        {/* A field of its own for each kind, so that it takes the focus and its label is read when the kind changes. */}
        <Field
          key={recovery ? 'recovery' : 'code'}
          testID="mfa-code"
          label={t(recovery ? 'mfa.code.recoveryLabel' : 'mfa.code.label')}
          accessibilityHint={t(recovery ? 'mfa.code.recoveryBody' : 'mfa.code.body')}
          value={value}
          onChangeText={setValue}
          autoFocus
          keyboardType={recovery ? 'default' : 'number-pad'}
          autoComplete={recovery ? 'off' : 'one-time-code'}
          textContentType={recovery ? 'none' : 'oneTimeCode'}
          autoCapitalize={recovery ? 'characters' : 'none'}
          autoCorrect={false}
          spellCheck={false}
          maxLength={recovery ? 32 : 7}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          returnKeyType="go"
          onSubmitEditing={() => { void submit(); }}
        />
        <ErrorText style={{ color: error ? colors.danger : colors.ink[700], fontSize: typography.sizes[15] }}>{error ?? (slow ? t('mfa.slow') : null)}</ErrorText>
        <Button testID="mfa-submit" block loading={busy} disabled={!ready} onPress={() => { void submit(); }}>{t('mfa.code.submit')}</Button>
        {slow && <Button testID="mfa-restart" block variant="secondary" onPress={onRestart}>{t('mfa.restart')}</Button>}
        <Button testID="mfa-switch" block variant="ghost" disabled={busy} onPress={() => { setRecovery(!recovery); setValue(''); setError(null); }}>
          {t(recovery ? 'mfa.code.useApp' : 'mfa.code.useRecovery')}
        </Button>
      </>}
      {other}
    </View>
  </Screen>;
}

/** Why the step is over. It takes the reader's focus, which went with the field. Time running out is nobody's mistake: no red. */
function OverReason({ text, calm }: { text: string; calm: boolean }) {
  const ref = useRef<Text>(null);
  useEffect(() => focusAccessibility(ref.current), []);
  return <Text ref={ref} accessibilityRole="alert" style={{ color: calm ? colors.ink[950] : colors.danger, fontSize: typography.sizes[15] }}>{text}</Text>;
}
