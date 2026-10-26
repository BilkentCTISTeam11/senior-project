import { ApiError } from '@keyif/api-client';
import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { changePassword } from '../../account/account.api';
import { useSession } from '../../auth/session';
import { settingsDestination } from '../../auth/roles';
import { colors, spacing } from '../../theme';
import { AppBar, Button, Field, Screen, toast } from '../../ui';

export default function PasswordSettings() {
  const { t } = useTranslation();
  const adoptTokens = useSession((s) => s.adoptTokens);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [currentError, setCurrentError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!current || next.length < 8 || next !== repeat || busy) return;
    setBusy(true); setCurrentError(''); setError('');
    try {
      const pair = await changePassword(current, next);
      await adoptTokens(pair);
      toast.show(t('account.passwordChanged'));
      router.dismissTo(settingsDestination(useSession.getState().principal?.role));
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'PASSWORD_INCORRECT') setCurrentError(t('account.passwordIncorrect'));
      else if (reason instanceof ApiError && reason.code === 'PASSWORD_UNCHANGED') setError(t('account.passwordUnchanged'));
      else setError(t('common.error'));
    } finally { setBusy(false); }
  }
  return <Screen scroll padded={false}><AppBar title={t('settings.changePassword')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
      <Field testID="password-current" label={t('account.currentPassword')} value={current} onChangeText={(v) => { setCurrent(v); setCurrentError(''); }} secureTextEntry autoComplete="current-password" error={currentError} maxLength={128} />
      <Field testID="password-new" label={t('reset.password')} value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" hint={t('fields.passwordHint')} maxLength={128} />
      <Field testID="password-repeat" label={t('reset.repeat')} value={repeat} onChangeText={setRepeat} secureTextEntry autoComplete="new-password" error={repeat && next !== repeat ? t('reset.mismatch') : undefined} maxLength={128} />
      {!!error && <Text style={{ color: colors.danger }}>{error}</Text>}
      <Button testID="password-save" block loading={busy} disabled={!current || next.length < 8 || next !== repeat} onPress={() => { void save(); }}>{t('common.save')}</Button>
    </View>
  </Screen>;
}
