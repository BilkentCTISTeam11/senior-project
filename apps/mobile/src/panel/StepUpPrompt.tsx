import { ApiError, unwrap } from '@keyif/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, ScrollView, Text, View } from 'react-native';
import { client } from '../api/client';
import { colors, spacing, typography } from '../theme';
import { Button, Card, Field } from '../ui';

export type StepUpMethod = 'totp' | 'password';

/** M4: POST /auth/step-up with the native session. Wrong input answers 403 STEP_UP_CODE_INVALID / STEP_UP_PASSWORD_INVALID. */
export async function submitStepUp(method: StepUpMethod, value: string): Promise<void> {
  await unwrap(client.POST('/api/v1/auth/step-up', { body: method === 'totp' ? { code: value.trim() } : { password: value } }));
}

/**
 * M4 (docs/architecture/mobile-admin-vendor-access.md O5): the native prompt for the fresh check a panel page asks for with
 * `auth/stepUp`. The code (or password) is typed here, never in the WebView. `ask` resolves true once the check passed and
 * false when the person cancels.
 */
export function useStepUpPrompt(): { ask: (method: StepUpMethod) => Promise<boolean>; prompt: React.ReactElement | null } {
  const [open, setOpen] = useState<StepUpMethod | null>(null);
  const settle = useRef<((ok: boolean) => void) | null>(null);
  const finish = useCallback((ok: boolean) => {
    settle.current?.(ok);
    settle.current = null;
    setOpen(null);
  }, []);
  // A prompt left open when the screen goes away counts as cancelled.
  useEffect(() => () => { settle.current?.(false); settle.current = null; }, []);
  const ask = useCallback((method: StepUpMethod) => new Promise<boolean>((resolve) => {
    settle.current?.(false);
    settle.current = resolve;
    setOpen(method);
  }), []);
  return { ask, prompt: open ? <StepUpPrompt method={open} onDone={finish} /> : null };
}

export function StepUpPrompt({ method, onDone }: { method: StepUpMethod; onDone: (ok: boolean) => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const confirm = async () => {
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await submitStepUp(method, value);
      onDone(true);
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : '';
      setError(t(`stepUp.errors.${code}`, { defaultValue: t('stepUp.errors.generic') }));
      setValue('');
      setBusy(false);
    }
  };
  return <Modal visible transparent animationType="fade" onRequestClose={() => { if (!busy) onDone(false); }}>
    <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0008' }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: spacing.gutter }}>
        <Card testID="step-up-prompt" style={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[17], fontWeight: typography.weights.semibold }}>{t('stepUp.title')}</Text>
          <Text style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{t(method === 'totp' ? 'stepUp.totpIntro' : 'stepUp.passwordIntro')}</Text>
          <Field
            testID="step-up-input"
            label={t(method === 'totp' ? 'stepUp.codeLabel' : 'stepUp.passwordLabel')}
            value={value}
            onChangeText={setValue}
            autoFocus
            secureTextEntry={method === 'password'}
            keyboardType={method === 'totp' ? 'number-pad' : 'default'}
            textContentType={method === 'totp' ? 'oneTimeCode' : 'password'}
            autoComplete={method === 'totp' ? 'one-time-code' : 'current-password'}
            maxLength={method === 'totp' ? 6 : 128}
            error={error}
            onSubmitEditing={() => { void confirm(); }}
          />
          <Text style={{ color: colors.ink[700], fontSize: typography.sizes[13] }}>{t('stepUp.window')}</Text>
          <Button testID="step-up-confirm" loading={busy} disabled={!value.trim()} onPress={() => { void confirm(); }}>{t('stepUp.confirm')}</Button>
          <Button testID="step-up-cancel" variant="secondary" disabled={busy} onPress={() => onDone(false)}>{t('common.cancel')}</Button>
        </Card>
      </ScrollView>
    </View>
  </Modal>;
}
